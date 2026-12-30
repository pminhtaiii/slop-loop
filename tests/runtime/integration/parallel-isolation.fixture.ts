import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { instruction, proposal } from './investigator.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { RepairOwner } from '../../../src/runtime/task-pipeline.ts';

interface Fixture {
  readonly url: string;
  readonly tree: string;
  readonly events: string[];
  readonly env: { STUDIO_ASSIGNMENT_WORKTREES: string };
  readonly observed: { writer?: string; dirty?: string; base?: string; runnerWrite?: boolean };
  state(): unknown[];
  git(...args: string[]): string;
  worktrees(): string[];
  start(): Promise<{ taskId: string; branch: string; approve(): Promise<Record<string, unknown>>; retire(discard?: string): Promise<Record<string, unknown>> }>;
  close(): Promise<void>;
}
export async function isolationFixture(visible = true, permitted = true, customize?: (owner: RepairOwner) => RepairOwner): Promise<Fixture> {
  const f = await captureFixture();
  const { git, save } = f;
  mkdirSync(join(f.root, 'tests'));
  save('tests/test_main.py', 'from main import valid\nassert valid(30)\n');
  git('add', '.');
  f.commit();
  const dirty = 'def valid(day): return day < 30\n';
  save('main.py', dirty);
  save('added.py', 'new file');
  git('add', '.');
  const tree = git('write-tree');
  git('restore', '--staged', 'added.py');
  save('main.py', 'staged text');
  git('add', 'main.py');
  save('main.py', dirty);
  const config = join(realpathSync.native(f.base), 'grant.json');
  writeFileSync(
    config,
    JSON.stringify({
      root: realpathSync.native(f.root),
      tree,
      source: 'main.py',
      test: 'tests/test_main.py',
      reads: [],
      instruction,
      approved: true,
      freeOnly: true,
      calls: 5,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  const env = { STUDIO_LIVE_REVIEW: config, STUDIO_INVESTIGATOR: '1', STUDIO_ASSIGNMENT_WORKTREES: permitted ? '1' : '0', GROQ_API_KEY: 'CONTROL_KEY' };
  const events: string[] = [];
  const observed: { writer?: string; dirty?: string; base?: string; runnerWrite?: boolean } = {};
  const worktrees = () =>
    git('worktree', 'list', '--porcelain')
      .split('\n')
      .filter(line => line.startsWith('worktree '))
      .map(line => line.slice(9));
  const repairOwners = liveOwners(f.directory, env, {
    async check(phase, files) {
      events.push(phase);
      assert.equal(files['added.py'], undefined);
      observed.runnerWrite = Reflect.set(files, 'added.py', 'unexpected');
      return phase === 'candidate' && files['main.py'] === 'def valid(day): return day <= 30\n';
    },
    async fetch(_, init) {
      const { model, messages } = JSON.parse(String(init?.body));
      const { role } = JSON.parse(messages[1].content);
      events.push(role);
      if (role === 'coder') {
        const writer = worktrees().find(p => p.includes('/a-'));
        if (writer) {
          observed.writer = writer;
          observed.dirty = git('-C', writer, 'status', '--porcelain');
          observed.base = git('-C', writer, 'rev-parse', 'HEAD');
        }
      }
      const content = role === 'investigator' ? proposal : role === 'coder' ? { replacement: 'def valid(day): return day <= 30\n' } : { status: 'accepted', findings: [] };
      return Response.json({ model, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 } });
    },
  });
  assert.ok(repairOwners);
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => realpathSync.native(f.root),
        repairOwners: {
          resolve(id) {
            const owner = repairOwners.resolve(id);
            return owner && customize ? customize(owner) : owner;
          },
        },
        ...(visible ? { localDelivery: { permitted: () => true } } : {}),
      },
    },
  });
  async function request(path: string, body: unknown) {
    const r = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    assert.ok(isObj(data) && isObj(data.result), JSON.stringify(data));
    return data.result;
  }
  async function start() {
    const { selection } = await request('', {});
    const requestId = crypto.randomUUID();
    const setup = { selection, requestId, source: 'working', instruction };
    const { approval } = await request('/task', setup);
    const { taskId, branch, receipt } = await request('/task', { ...setup, approval });
    assert.ok(typeof branch === 'string' && typeof taskId === 'string');
    const key = { selection, taskId, receipt, instruction };
    const plan = await request('/progress', key);
    assert.equal(plan.status, 'plan-approval', JSON.stringify(plan));
    return {
      taskId,
      branch,
      approve: () => request('/progress', { ...key, binding: plan.binding, decision: 'approve' }),
      retire: (discard?: string) => request('/retire', { selection, taskId, discard }),
    };
  }
  return {
    events,
    observed,
    env,
    worktrees,
    git,
    tree,
    start,
    url: server.url,
    state: () => [...f.state(), readFileSync(join(f.root, 'added.py'))],
    async close() {
      await server.close();
      await f.close();
    },
  };
}
