import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import type { RepairOwners } from '../../../src/runtime/task-pipeline.ts';

for (const dispatched of [false, true])
  test('review interruption ' + (dispatched ? 'after' : 'before') + ' dispatch and offline discard', async t => {
    const f = await captureFixture();
    t.after(() => f.close());
    f.save('main.py', 'broken\n');
    f.save('test_main.py', 'assert True\n');
    f.git('add', '.');
    f.commit();
    const config = join(f.base, 'grant.json');
    const instruction = 'Repair the captured line';
    const model = 'openai/gpt-oss-120b';
    writeFileSync(
      config,
      JSON.stringify({
        root: f.root,
        tree: f.git('rev-parse', 'HEAD^{tree}'),
        source: 'main.py',
        test: 'test_main.py',
        reads: ['notes.md'],
        instruction,
        approved: true,
        freeOnly: true,
        calls: 3,
        image: 'sha256:' + 'a'.repeat(64),
        model,
      }),
    );
    const calls: string[] = [];
    const owners = liveOwners(
      f.directory,
      { STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'controlled' },
      {
        async check(phase) {
          return phase === 'candidate';
        },
        async fetch(_, init) {
          const role = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).role;
          calls.push(role);
          if (dispatched && role === 'spec') throw Error('lost response');
          const answer = role === 'coder' ? { replacement: 'fixed\n' } : { status: 'accepted', findings: [] };
          return Response.json({ model, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 } });
        },
      },
    );
    assert.ok(owners);
    const interrupt: RepairOwners = {
      resolve(id) {
        const owner = owners.resolve(id);
        assert.ok(owner?.review);
        const review = owner.review;
        return {
          ...owner,
          review: {
            ...review,
            async admit(input) {
              const result = await review.admit(input);
              if (!dispatched && input.role === 'spec') throw Error('stopped after reservation');
              return result;
            },
          },
        };
      },
    };
    const start = (repairOwners?: RepairOwners) =>
      startWorkspaceUiServer({
        port: 0,
        standalone: true,
        token,
        uc02TargetUrl: 'http://127.0.0.1:1',
        studio: { projects: { directory: f.directory, pick: async () => f.root, ...(repairOwners ? { repairOwners } : {}) } },
      });
    let server = await start(interrupt);
    t.after(() => server.close());
    async function post(route: string, body: unknown) {
      const r = await fetch(server.url + '/api/conversations/projects' + route, {
        method: 'POST',
        headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: unknown = await r.json();
      assert.ok(isObj(data) && isObj(data.result), route);
      return data.result;
    }
    const { selection } = await post('', {});
    const { taskId, receipt } = await post('/task', { selection, requestId: crypto.randomUUID() });
    await post('/progress', { selection, taskId, receipt, instruction });
    const rows = () => {
      const db = new DatabaseSync(config + '.sqlite', { readOnly: true });
      try {
        return db.prepare('SELECT request,status FROM calls ORDER BY rowid').all();
      } finally {
        db.close();
      }
    };
    const before = rows();
    assert.equal(before.length, 3);
    assert.equal(before[2]?.status, dispatched ? 'uncertain' : 'reserved');
    await server.close();
    server = await start(owners);
    const key = { selection: (await post('', {})).selection, taskId };
    const saved = await post('/verify', key);
    assert.deepEqual(rows(), before);
    if (dispatched) {
      assert.equal(saved.status, 'held');
    } else {
      assert.equal(saved.status, 'review-paused');
      assert.deepEqual(saved.completed, ['standards']);
      const result = await post('/verify', { ...key, decision: 'resume-review', binding: saved.binding });
      assert.equal(result.status, 'approval');
      assert.deepEqual(
        rows().map(row => row.request),
        before.map(row => row.request),
      );
      assert.equal(rows()[2]?.status, 'observed');
    }
    await server.close();
    server = await start();
    const offline = { selection: (await post('', {})).selection, taskId };
    const plan = await post('/retire', offline);
    assert.equal(plan.status, 'active');
    assert.equal((await post('/retire', { ...offline, discard: plan.revision })).status, 'retired');
    assert.deepEqual(calls, ['coder', 'standards', 'spec']);
  });
