import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { instruction, proposal, assignment } from './investigator.fixture.ts';
import { change, objectives, source } from './parallel-schedule.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

type Scenario = 'rebuild' | 'dependency' | 'invalid' | 'material' | 'limit' | 'combined' | 'exhausted' | 'overlap';
export function combinedCheck(text: string): boolean {
  return (text.includes('<= 30') || text.includes('second(): return True')) && text !== change('b', change('a', source));
}
interface Fixture {
  url: string;
  events: string[];
  checks: string[];
  state(): unknown[];
  git(...args: string[]): string;
  conflicts(): { expected: unknown; observed: { failed: { test: string }[] } }[];
  start(): Promise<Record<string, unknown>>;
  decide(binding: unknown, decision?: string): Promise<Record<string, unknown>>;
  reopen(): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}
export async function repairFixture(scenario: Scenario): Promise<Fixture> {
  const f = await captureFixture();
  const root = realpathSync.native(f.root),
    config = join(realpathSync.native(f.base), 'grant.json');
  f.save('main.py', source);
  mkdirSync(join(root, 'tests'));
  f.save('tests/test_main.py', 'from main import valid\nassert valid(30)\n');
  f.git('add', '.');
  f.commit();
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
  const events: string[] = [],
    checks: string[] = [];
  let revisions = 0;
  const material = scenario === 'material' || scenario === 'limit';
  const dependency = scenario === 'dependency' || scenario === 'invalid' || scenario === 'rebuild';
  const owners = liveOwners(
    f.directory,
    { STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'CONTROL_KEY', STUDIO_INVESTIGATOR: '1', STUDIO_ASSIGNMENT_WORKTREES: '1' },
    {
      async check(phase, files) {
        const text = files['main.py'];
        assert.ok(text);
        checks.push(text);
        return (
          phase === 'candidate' &&
          (text.includes('<= 30') || text.includes('second(): return True')) &&
          (scenario !== 'combined' || combinedCheck(text)) &&
          !(scenario === 'exhausted' && text.includes('second(): return True'))
        );
      },
      async fetch(_, init) {
        const body = JSON.parse(String(init?.body));
        const user = JSON.parse(body.messages[1].content);
        const role = user.role;
        let content: unknown;
        if (role === 'investigator') {
          if (events.length) {
            assert.ok(user.reconsider);
            revisions++;
          }
          events.push(role);
          const a = { ...assignment, id: 'a', objective: objectives.a },
            b = { ...assignment, id: 'b', objective: objectives.b },
            c = { ...assignment, id: 'c', objective: objectives.c };
          const executionPlan = dependency
            ? [
                a,
                ...(scenario === 'rebuild' ? [{ ...assignment, id: 'd', objective: objectives.d, predecessors: revisions ? ['a', 'b'] : ['a'] }] : []),
                { ...c, predecessors: ['a', ...(scenario === 'rebuild' ? ['d'] : []), ...(revisions ? ['b'] : [])], independentOf: revisions ? [] : ['b'] },
                { ...b, predecessors: revisions && scenario === 'invalid' ? ['c'] : ['a'], independentOf: revisions ? [] : ['c'] },
              ]
            : material
              ? [a, { ...b, predecessors: ['a'] }]
              : [
                  { ...a, independentOf: ['b'] },
                  { ...b, independentOf: ['a'] },
                ];
          const fixPlan = material && revisions ? { ...proposal.fixPlan, diagnosis: 'Updated diagnosis ' + revisions } : proposal.fixPlan;
          content = { fixPlan, executionPlan };
        } else if (role === 'coder') {
          const id: keyof typeof objectives = user.assignment.id;
          const text = user.files.find((file: { path: string }) => file.path === 'main.py').text;
          events.push(id);
          if (dependency && !revisions && id === 'c') content = { requires: 'b' };
          else if (material && id === 'a' && (!revisions || scenario === 'limit')) content = { reinvestigate: true };
          else if (dependency && !revisions && id === 'b') content = { replacement: change('d', text) + '# superseded\n' };
          else if (id === 'b' && user.assignment.correction) {
            const repair = user.assignment.correction;
            assert.equal(repair.reason, scenario === 'overlap' ? 'overlap' : 'combined-failure');
            assert.ok(repair.priorSubmission['main.py']);
            assert.deepEqual(repair.tests, ['tests/test_main.py']);
            assert.equal(text, change('a', source));
            content = { replacement: change('d', change('b', text)) };
          } else {
            if (dependency && id === 'c') assert.equal(text, scenario === 'rebuild' ? change('d', change('b', change('a', source))) : change('b', change('a', source)));
            if (scenario === 'rebuild' && id === 'b') assert.equal(text, change('a', source));
            content = { replacement: scenario === 'overlap' && id === 'b' ? text.replace('< 30', '< 31') : change(id, text) };
          }
        } else {
          events.push(role);
          content = { status: 'accepted', findings: [] };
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
    studio: { projects: { directory: f.directory, pick: async () => root, repairOwners: owners } },
  });
  async function post(path: string, data: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const body: unknown = await response.json();
    assert.ok(isObj(body) && isObj(body.result), JSON.stringify({ path, body, events }));
    return body.result;
  }
  let selection: unknown, taskId: unknown, receipt: unknown;
  return {
    url: server.url,
    events,
    checks,
    state: f.state,
    git: f.git,
    async start() {
      ({ selection } = await post('', {}));
      assert.ok(selection);
      ({ taskId, receipt } = await post('/task', { selection, requestId: crypto.randomUUID() }));
      assert.ok(taskId && receipt);
      return post('/progress', { selection, taskId, receipt, instruction });
    },
    decide: (binding: unknown, decision = 'approve') => post('/progress', { selection, taskId, receipt, instruction, binding, decision }),
    reopen: () => post('/recover', { selection, taskId }),
    conflicts() {
      const folder = join(f.directory, 'tasks', String(taskId));
      return readdirSync(folder)
        .filter(name => name.endsWith('.conflict.json'))
        .map(name => JSON.parse(readFileSync(join(folder, name), 'utf8')).details);
    },
    async close() {
      await server.close();
      await f.close();
    },
  };
}
