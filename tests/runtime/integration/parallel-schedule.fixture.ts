import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { proposal, assignment, instruction } from './investigator.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { RepairOwner } from '../../../src/runtime/task-pipeline.ts';

export const source = 'def valid(day): return day < 30\n\ndef first(): return False\n\ndef second(): return False\n\ndef last(): return False\n';
export const objectives = { a: 'Include the last day', b: 'Enable the second rule', c: 'Apply the boundary to the first rule', d: 'Enable the last rule' };
type Id = keyof typeof objectives;
const graph = (ids: Id[]) => ids.map(id => ({ ...assignment, id, objective: objectives[id], predecessors: id === 'c' ? ['a'] : [] }));
export function change(id: Id, text: string): string {
  if (id === 'a') return text.replace('< 30', '<= 30');
  const name = id === 'b' ? 'second' : id === 'c' ? 'first' : 'last';
  return text.replace(name + '(): return False', name + '(): return True');
}
interface Options {
  ids: Id[];
  uncertain?: boolean;
  permitted?: boolean;
  calls?: number;
  customize?: (owner: RepairOwner) => RepairOwner;
  coder?: (id: Id, text: string) => Promise<string>;
}
interface Fixture {
  readonly url: string;
  readonly events: string[];
  readonly inputs: Map<Id, string>;
  readonly checks: string[];
  git(...args: string[]): string;
  state(): unknown[];
  start(): Promise<Record<string, unknown>>;
  approve(): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}
export async function scheduleFixture(options: Options): Promise<Fixture> {
  const f = await captureFixture();
  const root = realpathSync.native(f.root);
  f.save('main.py', source);
  mkdirSync(join(root, 'tests'));
  f.save('tests/test_main.py', 'from main import valid\nassert valid(30)\n');
  f.git('add', '.');
  f.commit();
  const config = join(realpathSync.native(f.base), 'grant.json');
  writeFileSync(
    config,
    JSON.stringify({
      root,
      tree: f.git('rev-parse', 'HEAD^{tree}'),
      source: 'main.py',
      test: 'tests/test_main.py',
      reads: [],
      instruction,
      approved: true,
      freeOnly: true,
      calls: options.calls ?? 10,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  const events: string[] = [],
    checks: string[] = [];
  const inputs = new Map<Id, string>();
  const owners = liveOwners(
    f.directory,
    { STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'CONTROL_KEY', STUDIO_INVESTIGATOR: '1', STUDIO_ASSIGNMENT_WORKTREES: options.permitted === false ? '0' : '1' },
    {
      async check(phase, files) {
        const text = files['main.py'];
        assert.ok(text);
        checks.push(text);
        return phase === 'candidate' && text.includes('<= 30');
      },
      async fetch(_, init) {
        const body = JSON.parse(String(init?.body));
        const user = JSON.parse(body.messages[1].content);
        const role = user.role;
        let content: unknown;
        if (role === 'coder') {
          const id: Id = user.assignment.id;
          assert.equal(user.assignment.objective, objectives[id]);
          const text = user.files.find((s: { path: string }) => s.path === 'main.py').text;
          inputs.set(id, text);
          events.push(id);
          content = { replacement: options.coder ? await options.coder(id, text) : change(id, text) };
        } else {
          events.push(role);
          content =
            role === 'investigator'
              ? {
                  ...proposal,
                  executionPlan: graph(options.ids).map(item =>
                    options.uncertain ? item : { ...item, independentOf: options.ids.filter(peer => peer !== item.id && !item.predecessors.includes(peer) && !(item.id === 'a' && peer === 'c')) },
                  ),
                }
              : { status: 'accepted', findings: [] };
        }
        return Response.json({
          model: body.model,
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }],
          usage: { prompt_tokens: 80, completion_tokens: 15, total_tokens: 95 },
        });
      },
    },
  );
  assert.ok(owners);
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => root,
        repairOwners: {
          resolve(id) {
            const owner = owners.resolve(id);
            return owner && options.customize ? options.customize(owner) : owner;
          },
        },
      },
    },
  });
  async function post(path: string, body: unknown) {
    const res = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const value: unknown = await res.json();
    assert.ok(isObj(value) && isObj(value.result), JSON.stringify(value));
    return value.result;
  }
  let selection: unknown, taskId: unknown, receipt: unknown, binding: unknown;
  return {
    url: server.url,
    git: f.git,
    state: f.state,
    events,
    inputs,
    checks,
    async start() {
      ({ selection } = await post('', {}));
      ({ taskId, receipt } = await post('/task', { selection, requestId: crypto.randomUUID() }));
      const plan = await post('/progress', { selection, taskId, receipt, instruction });
      binding = plan.binding;
      return plan;
    },
    approve: () => post('/progress', { selection, taskId, receipt, instruction, binding, decision: 'approve' }),
    async close() {
      await server.close();
      await f.close();
    },
  };
}
