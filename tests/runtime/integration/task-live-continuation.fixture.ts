import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, renameSync, readFileSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';

type Result = Record<string, unknown> & { verification?: Record<string, unknown> };
interface Fixture {
  readonly url: string;
  readonly events: string[];
  readonly prompts: string[];
  state(): unknown[];
  run(): Promise<Result>;
  verify(decision?: string, binding?: unknown): Promise<Result>;
  changeGrant(changed: boolean): void;
  loseHistory(): void;
  restart(): Promise<void>;
  close(): Promise<void>;
}

export async function continuationFixture(mode: 'resolved' | 'uncertain' | 'limited' | 'cycles' | 'lower' = 'resolved'): Promise<Fixture> {
  const f = await captureFixture();
  f.save('main.py', 'broken\n');
  f.save('test_main.py', 'assert True\n');
  f.git('add', '.');
  f.commit();
  const config = join(f.base, 'operator.json');
  const instruction = 'Repair the captured line';
  const events: string[] = [],
    prompts: string[] = [];
  writeFileSync(
    config,
    JSON.stringify({
      root: f.root,
      tree: f.git('rev-parse', 'HEAD^{tree}'),
      instruction,
      source: 'main.py',
      test: 'test_main.py',
      reads: ['notes.md'],
      approved: true,
      freeOnly: true,
      calls: mode === 'limited' ? 2 : mode === 'lower' ? 6 : 12,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  async function start() {
    const repairOwners = liveOwners(
      f.directory,
      { STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'controlled' },
      {
        async check(phase) {
          events.push(phase);
          return phase === 'candidate';
        },
        async fetch(_url, init) {
          const body = JSON.parse(String(init?.body));
          const prompt = body.messages.at(-1).content;
          const { role, findings, files } = JSON.parse(prompt);
          prompts.push(prompt);
          events.push(role);
          if (mode === 'uncertain' && role === 'coder' && findings) throw Error('Lost correction response');
          const finding = {
            file: 'main.py',
            line: 1,
            side: 'new',
            severity: 'error',
            evidenceRef: 'criteria',
            message: role === 'spec' ? 'Lost behavior. Impact: breaks callers.' : 'Lost API. Impact: breaks callers.',
          };
          const file = (path: string) => files.find((item: { path: string }) => item.path === path)?.text;
          const previous = file('review/previous.json');
          const dispositions =
            previous && mode === 'resolved'
              ? JSON.parse(previous).findings.map(({ id }: { id: string }) => ({
                  id,
                  role,
                  revision: JSON.parse(file('review/history.json')).revision,
                  resolution: 'resolved',
                  evidenceRef: 'history',
                }))
              : [];
          const answer = previous
            ? { status: 'accepted', findings: [], dispositions }
            : role === 'coder'
              ? { replacement: findings ? 'corrected' + events.filter(role => role === 'coder').length + '\n' : 'fixed\n' }
              : { status: 'findings', findings: [finding] };
          return Response.json({
            model: body.model,
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }],
            usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
          });
        },
      },
    );
    assert.ok(repairOwners);
    return startWorkspaceUiServer({ port: 0, standalone: true, token, uc02TargetUrl: 'http://127.0.0.1:1', studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners } } });
  }
  let server = await start(),
    selection: unknown,
    taskId: unknown;
  async function post(route: string, fields: unknown): Promise<Result> {
    const response = await fetch(server.url + '/api/conversations/projects' + route, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(fields),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result), JSON.stringify({ route, data, events }));
    return data.result;
  }
  return {
    get url() {
      return server.url;
    },
    state: f.state,
    events,
    prompts,
    async run() {
      selection = (await post('', {})).selection;
      const setup = await post('/task', { selection, requestId: crypto.randomUUID() });
      assert.equal(setup.status, 'isolated');
      taskId = setup.taskId;
      return post('/progress', { selection, taskId, receipt: setup.receipt, instruction });
    },
    verify: (decision, binding) => post('/verify', { selection, taskId, decision, binding }),
    changeGrant(changed) {
      const grant = JSON.parse(readFileSync(config, 'utf8'));
      grant.calls = changed ? 9 : 12;
      writeFileSync(config, JSON.stringify(grant));
    },
    loseHistory() {
      renameSync(config + '.sqlite', config + '.lost');
    },
    async restart() {
      await server.close();
      server = await start();
      selection = (await post('', {})).selection;
    },
    async close() {
      await server.close();
      await f.close();
    },
  };
}
