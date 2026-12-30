import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';

export const instruction = 'Include the expiry date in the discount window';
export const assignment = { id: 'discount-private', objective: 'Repair boundary', paths: ['main.py'], checks: ['pytest'], predecessors: [] };
export const proposal = {
  fixPlan: { diagnosis: 'The expiry comparison excludes the last day.', suspectedCauseLocations: ['main.py'], strategy: 'Use an inclusive comparison.', scopedChanges: ['main.py'] },
  executionPlan: [assignment],
};
type Result = Record<string, unknown> & { verification?: Record<string, unknown> };
interface Fixture {
  readonly url: string;
  state(): unknown[];
  start(): Promise<Result>;
  decide(decision: string, binding: unknown): Promise<Result>;
  reopen(): Promise<Result>;
  close(): Promise<void>;
  events: string[];
  prompts: string[];
}
export async function investigatorFixture(answer: unknown = proposal, reproduces = true): Promise<Fixture> {
  const f = await captureFixture();
  f.save('main.py', 'def valid(day): return day < 30\n');
  mkdirSync(join(f.root, 'tests'));
  f.save('tests/test_main.py', 'from main import valid\nassert valid(30)\n');
  f.save('b.py', 'excluded');
  f.git('add', '.');
  f.commit();
  const events: string[] = [],
    prompts: string[] = [];
  const config = join(realpathSync.native(f.base), 'owner.json');
  writeFileSync(
    config,
    JSON.stringify({
      root: realpathSync.native(f.root),
      tree: f.git('rev-parse', 'HEAD^{tree}'),
      source: 'main.py',
      test: 'tests/test_main.py',
      reads: [],
      instruction,
      approved: true,
      freeOnly: true,
      calls: 4,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  const repairOwners = liveOwners(
    f.directory,
    { STUDIO_INVESTIGATOR: '1', STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'CONTROL_KEY' },
    {
      async check(phase, files) {
        events.push(phase);
        assert.equal(files['b.py'], undefined);
        return !reproduces || files['main.py'] === 'def valid(day): return day <= 30\n';
      },
      async fetch(_, init) {
        const body = JSON.parse(String(init?.body));
        const prompt = body.messages[1].content;
        prompts.push(prompt);
        const { role } = JSON.parse(prompt);
        events.push(role);
        assert.equal(body.tools, undefined);
        if (answer === null) return new Response(null, { status: 429 });
        const content = role === 'investigator' ? answer : role === 'coder' ? { replacement: 'def valid(day): return day <= 30\n' } : { status: 'accepted', findings: [] };
        return Response.json({
          model: body.model,
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }],
          usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 },
        });
      },
    },
  );
  assert.ok(repairOwners);
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { directory: f.directory, pick: async () => realpathSync.native(f.root), repairOwners } },
  });
  async function post(path: string, data: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const body: unknown = await response.json();
    assert.ok(isObj(body) && isObj(body.result), JSON.stringify(body));
    return body.result as Result;
  }
  let selection: unknown, taskId: unknown, receipt: unknown;
  return {
    url: server.url,
    state: f.state,
    events,
    prompts,
    async start() {
      ({ selection } = await post('', {}));
      ({ taskId, receipt } = await post('/task', { selection, requestId: crypto.randomUUID() }));
      return post('/progress', { selection, taskId, receipt, instruction });
    },
    decide: (decision, binding) => post('/progress', { selection, taskId, receipt, instruction, decision, binding }),
    reopen: () => post('/recover', { selection, taskId }),
    async close() {
      await server.close();
      await f.close();
    },
  };
}
