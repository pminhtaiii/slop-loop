import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';

type Result = Record<string, unknown> & { verification?: Record<string, unknown> };
interface Fixture {
  url: string;
  state(): unknown[];
  run(instruction?: string): Promise<Result>;
  restart(): Promise<void>;
  ledger(): unknown[];
  close(): Promise<void>;
  events: string[];
  prompts: string[];
}
export async function liveFixture(mode: 'pass' | 'failed' | 'malformed' | 'blocked' | 'limited' | 'uncertain' | 'refused' = 'pass'): Promise<Fixture> {
  const f = await captureFixture();
  f.save('main.py', 'broken\n');
  f.save('test_main.py', 'assert True\n');
  f.save('b.py', 'excluded');
  f.git('add', '.');
  f.commit();
  const events: string[] = [],
    prompts: string[] = [];
  const config = join(f.base, 'owner.json');
  const instruction = 'Repair the captured line';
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
      calls: mode === 'limited' ? 2 : mode === 'pass' ? 3 : 12,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  const env = { STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'CONTROL_KEY' };
  const owners = () =>
    liveOwners(f.directory, env, {
      async check(phase, files) {
        events.push(phase);
        assert.equal(files['main.py'], phase === 'candidate' ? 'fixed\n' : 'broken\n');
        assert.equal(files['b.py'], undefined);
        return phase === 'candidate' && mode !== 'failed';
      },
      async fetch(url, init) {
        assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions');
        const body = JSON.parse(String(init?.body));
        prompts.push(body.messages[1].content);
        const role = JSON.parse(body.messages[1].content).role;
        events.push(role);
        if (mode === 'uncertain') throw Error('lost response');
        if (mode === 'refused') return new Response(null, { status: 429 });
        const finding = { file: 'main.py', line: 1, side: 'new', severity: 'error', evidenceRef: 'criteria', message: 'Removed API. Impact: breaks callers.' };
        const answer =
          role === 'coder'
            ? { replacement: 'fixed\n' }
            : mode === 'malformed'
              ? { status: 'forged' }
              : mode === 'blocked' && role === 'spec'
                ? { status: 'findings', findings: [finding] }
                : { status: 'accepted', findings: [] };
        return Response.json({
          model: body.model,
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }],
          usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 },
        });
      },
    });
  async function start() {
    const repairOwners = owners();
    assert.ok(repairOwners);
    return startWorkspaceUiServer({
      port: 0,
      standalone: true,
      token,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners } },
    });
  }
  let server = await start();
  async function post(suffix: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result), suffix + ' ' + JSON.stringify(data));
    return data.result as Result;
  }
  return {
    get url() {
      return server.url;
    },
    async restart() {
      await server.close();
      server = await start();
    },
    state: f.state,
    events,
    prompts,
    ledger() {
      const db = new DatabaseSync(config + '.sqlite', { readOnly: true });
      try {
        return db
          .prepare('SELECT role,status,input,output FROM calls ORDER BY rowid')
          .all()
          .map(row => ({ ...row }));
      } finally {
        db.close();
      }
    },
    async run(goal = instruction) {
      const { selection } = await post('', {});
      const { taskId, receipt } = await post('/task', { selection, requestId: crypto.randomUUID() });
      return post('/progress', { selection, taskId, receipt, instruction: goal });
    },
    async close() {
      await server.close();
      await f.close();
    },
  };
}
