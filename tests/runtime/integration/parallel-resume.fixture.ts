import { DatabaseSync } from 'node:sqlite';
import type { RepairOwner } from '../../../src/runtime/task-pipeline.ts';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { proposal, assignment, instruction } from './investigator.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

export const source = 'def valid(day): return day < 30\n\ndef first(): return False\n\ndef second(): return False\n\ndef last(): return False\n';
const objectives = { a: 'Include the last day', c: 'Apply the boundary to the first rule' };
type Id = keyof typeof objectives;
const graph = (ids: Id[]) => ids.map(id => ({ ...assignment, id, objective: objectives[id], predecessors: id === 'c' ? ['a'] : [] }));
export function change(id: Id, text: string): string {
  if (id === 'a') return text.replace('< 30', '<= 30');
  return text.replace('first(): return False', 'first(): return True');
}
export interface ResumeOptions {
  pause?: string;
  correction?: boolean;
  denied?: boolean;
  unknown?: boolean;
  write?: boolean;
}
type Result = Promise<Record<string, unknown>>;
interface Fixture {
  readonly url: string;
  readonly prompts: string[];
  readonly events: string[];
  readonly stops: unknown[];
  readonly checks: string[];
  readonly inputs: Map<Id, string>;
  git(...args: string[]): string;
  state(): unknown[];
  folder(): string;
  calls(): Record<string, unknown>[];
  start(): Result;
  approve(): Result;
  recover(): Result;
  resume(revision: unknown): Result;
  verify(fields?: Record<string, unknown>): Result;
  restart(): Promise<void>;
  close(): Promise<void>;
}
export async function resumeFixture(options: ResumeOptions = {}): Promise<Fixture> {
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
      calls: 12,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  const stops: unknown[] = [];
  const prompts: string[] = [];
  const events: string[] = [],
    checks: string[] = [];
  const inputs = new Map<Id, string>();
  const owners = liveOwners(
    f.directory,
    { STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'CONTROL_KEY', STUDIO_INVESTIGATOR: '1', STUDIO_ASSIGNMENT_WORKTREES: '1' },
    {
      async check(phase, files) {
        const text = files['main.py'];
        assert.ok(text);
        checks.push(text);
        return phase === 'candidate' && (text.includes('<= 30') || text.includes('< 31'));
      },
      async fetch(_, init) {
        const body = JSON.parse(String(init?.body));
        const user = JSON.parse(body.messages[1].content);
        const role = user.role;
        let content: unknown;
        if (role === 'coder' && user.findings) {
          events.push('correction');
          const text = user.files.find((s: { path: string }) => s.path === 'main.py').text;
          content = { replacement: text.replace('<= 30', '< 31') };
        } else if (role === 'coder') {
          const id: Id = user.assignment.id;
          assert.equal(user.assignment.objective, objectives[id]);
          const text = user.files.find((s: { path: string }) => s.path === 'main.py').text;
          inputs.set(id, text);
          events.push(id);
          if (options.pause === 'stopped') {
            const { stop } = await post('/activity', { selection, taskId, activity: 'en' });
            for (const id of ['invalid', stop, stop]) stops.push((await post('/progress', { selection, taskId, stop: id })).status);
          }
          if (options.unknown) throw Error('Response lost');
          content = { replacement: change(id, text) };
        } else {
          events.push(role);
          if (role !== 'investigator') {
            prompts.push(body.messages[1].content);
            const file = (path: string) => user.files.find((f: { path: string }) => f.path === path)?.text;
            const previous = file('review/previous.json');
            if (options.write) writeFileSync(join(f.directory, 'tasks', String(taskId), 'work', 'main.py'), 'unexpected');
            if (previous) {
              const dispositions = JSON.parse(previous).findings.map(({ id }: { id: string }) => ({
                id,
                role,
                revision: JSON.parse(file('review/history.json')).revision,
                resolution: 'resolved',
                evidenceRef: 'history',
              }));
              content = { status: 'accepted', findings: [], dispositions };
            } else if (options.correction) {
              content = {
                status: 'findings',
                findings: [
                  {
                    file: 'main.py',
                    line: 1,
                    side: 'new',
                    severity: 'error',
                    evidenceRef: 'criteria',
                    message: role === 'spec' ? 'Lost behavior. Impact: breaks callers.' : 'Lost API. Impact: breaks callers.',
                  },
                ],
              };
            } else content = { status: 'accepted', findings: [] };
          } else content = { ...proposal, executionPlan: graph(['a', 'c']) };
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
  const open = () =>
    startWorkspaceUiServer({
      port: 0,
      standalone: true,
      token,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: {
        projects: {
          directory: f.directory,
          pick: async () => root,
          repairOwners: {
            resolve(id): RepairOwner | undefined {
              const owner = owners.resolve(id);
              if (!owner?.assignment?.parallel) return owner;
              const assignment = owner.assignment;
              return {
                ...owner,
                async admit(request, approved) {
                  const plan = await owner.admit(request, approved);
                  if (!plan || !approved?.assignment || options.pause !== 'reserved') return plan;
                  return {
                    ...plan,
                    async turn(files) {
                      assert.ok(await plan.turn(files));
                      throw Error('Interrupted after provider reservation');
                    },
                  };
                },
                assignment: {
                  ...assignment,
                  permitted: () => !options.denied && assignment.permitted(),
                  parallel: { ...owner.assignment.parallel, timeoutMs: 3600000, permitTransition: (point: string) => point !== options.pause },
                },
              };
            },
          },
        },
      },
    });
  let server = await open();
  async function post(path: string, body: unknown) {
    const res = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-thread': '1', 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const value: unknown = await res.json();
    assert.ok(isObj(value) && isObj(value.result), JSON.stringify(value));
    return value.result;
  }
  let selection: unknown, taskId: unknown, receipt: unknown, binding: unknown;
  return {
    get url() {
      return server.url;
    },
    async restart() {
      await server.close();
      server = await open();
      ({ selection } = await post('', {}));
    },
    recover: () => post('/recover', { selection, taskId }),
    resume: (revision: unknown) => post('/resume', { selection, taskId, revision }),
    verify: (fields = {}) => post('/verify', { selection, taskId, ...fields }),
    prompts,
    stops,
    calls() {
      const db = new DatabaseSync(config + '.sqlite', { readOnly: true });
      try {
        return db.prepare('SELECT request,status FROM calls ORDER BY rowid').all();
      } finally {
        db.close();
      }
    },
    folder: () => join(f.directory, 'tasks', String(taskId)),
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
