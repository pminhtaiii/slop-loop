import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { digest } from '../../../src/runtime/task-state.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { approved } from '../../../src/runtime/task-live-plan.ts';
import { admitProvider } from '../../../src/runtime/task-live-admission.ts';
import { provider } from '../../../src/runtime/task-live-provider.ts';
import { coderPlan } from '../../../src/runtime/task-live-coder.ts';
import { scope } from './task-live-validation.fixture.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './project-library.fixture.ts';
import { continuationFixture } from './task-live-continuation.fixture.ts';

test('reject an unreadable explicit grant at startup without disclosing the key or path', () => {
  const env = { STUDIO_LIVE_REVIEW: join(tmpdir(), crypto.randomUUID()), GROQ_API_KEY: 'controlled' };
  assert.throws(() => liveOwners(tmpdir(), env), { message: 'Invalid STUDIO_LIVE_REVIEW configuration' });
});

test('an offline Studio picker ignores ambient live credentials and only a live launch validates the key', async () => {
  const options = {
    port: 0,
    token,
    standalone: true,
    studio: { projects: { directory: join(tmpdir(), crypto.randomUUID()), pick: async () => undefined } },
    uc02TargetUrl: 'http://127.0.0.1:1',
    env: { STUDIO_LIVE_REVIEW: join(tmpdir(), crypto.randomUUID()), GROQ_API_KEY: 'controlled' },
  };
  const offline = await startWorkspaceUiServer({ ...options, live: false });
  await offline.close();
  await assert.rejects(async () => {
    const server = await startWorkspaceUiServer({ ...options, live: true, env: { STUDIO_LIVE_REVIEW: options.env.STUDIO_LIVE_REVIEW } });
    await server.close();
  }, /GROQ_API_KEY/);
});

test('a new task cannot reset an exhausted grant by losing the provider ledger across restart', async t => {
  const f = await continuationFixture('limited');
  t.after(f.close);
  const initial = await f.run();
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards'], JSON.stringify(initial));
  f.loseHistory();
  await f.restart();
  const result = await f.run();
  assert.equal(result.status, 'held');
  assert.equal(f.prompts.length, 2);
});

function sample(t: test.TestContext, calls: number) {
  const base = mkdtempSync(join(tmpdir(), 'live-provider-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const grant = { ...scope, calls, root: base };
  const id = { taskId: digest(base), tree: grant.tree, projectId: digest(base), owner: digest('owner'), binding: digest('input') };
  return { id, scope: grant, config: join(base, 'grant.json'), approval: digest(grant), current: () => true };
}
function reply(answer: unknown) {
  return JSON.stringify({
    model: scope.model,
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}
const files = { 'main.py': 'broken\n', 'test_main.py': 'assert True\n' };

test('a reviewer must fit the entire restored conversation within the reserved input before dispatch', async t => {
  const host = sample(t, 2);
  const coder = coderPlan(host, 'controlled', async () => new Response(reply({ replacement: 'fixed\n' })));
  const turn = await coder.turn(files);
  assert.ok(turn?.generation.agent);
  await turn.generation.agent.turn(turn.input);
  const revision = computeCanonicalSha256('checked');
  const plan = approved(host, revision, 'Review');
  const evidence = [
    { path: 'review/history.json', boundedExcerpt: JSON.stringify({ taskId: host.id.taskId, revision }) },
    { path: 'review/diff.patch', boundedExcerpt: '+fixed\n' },
  ].map(file => ({ ...file, revisionDigest: revision, resultCount: 1, truncated: false }));
  const admission = admitProvider(host, plan, 'spec', digest('operation'), computeContextDigest(plan.state, evidence));
  assert.ok(admission);
  let calls = 0;
  const session = { history: [{ revision: digest('before'), diff: '😀'.repeat(5200), findings: [] }], fullDiff: '+fixed\n' };
  const model = provider(
    host,
    'controlled',
    async () => {
      calls++;
      return new Response(reply({ status: 'accepted', findings: [], dispositions: [] }));
    },
    session,
  );
  const result = await model.propose(plan.state, evidence, admission.request, admission.context);
  assert.equal(calls, 0);
  assert.equal(result.outcome, 'denied');
});

test('oversized reply cancels its stream and still consumes the only approved request', async t => {
  const host = sample(t, 1);
  let sends = 0;
  let cancelled = false;
  const plan = coderPlan(host, 'controlled', async () => {
    sends++;
    let chunks = 0;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (++chunks < 8) controller.enqueue(Buffer.alloc(32768, 32));
          else {
            controller.enqueue(Buffer.from(reply({ replacement: 'fixed\n' })));
            controller.close();
          }
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  });
  const turn = await plan.turn(files);
  assert.ok(turn?.generation.agent);
  await turn.generation.agent.turn(turn.input);
  assert.equal(cancelled, true);
  const other = coderPlan({ ...host, id: { ...host.id, taskId: digest('other') } }, 'controlled', async () => {
    sends++;
    return new Response();
  });
  assert.equal(await other.turn(files), undefined);
  assert.equal(sends, 1);
});
