import assert from 'node:assert/strict';
import { realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import type { ActivityEvent, ActivityOptions } from '../../../src/runtime/task-activity.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { proposal, instruction } from './investigator.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

export const parallel: ActivityEvent = {
  sequence: 3,
  rows: [
    { role: 'coder', action: 'edit' },
    { role: 'coder', action: 'test' },
    { role: 'merger', action: 'wait', reason: 'dependency' },
  ],
};
interface ActivityFixture {
  readonly url: string;
  readonly instruction: string;
  readonly calls: string[];
  start(): Promise<Record<string, unknown>>;
  approve(): Promise<void>;
  emit(event: ActivityEvent): void;
  read(locale?: string): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}
export async function activityFixture(options: Omit<ActivityOptions, 'onPlan'> = {}, goal = instruction): Promise<ActivityFixture> {
  const f = await captureFixture();
  const config = join(realpathSync.native(f.base), 'grant.json');
  f.save('main.py', 'def valid(day): return day < 30\n');
  mkdirSync(join(f.root, 'tests'));
  f.save('tests/test_main.py', 'from main import valid\nassert valid(30)\n');
  f.git('add', '.');
  f.commit();
  const root = realpathSync.native(f.root);
  writeFileSync(
    config,
    JSON.stringify({
      root,
      tree: f.git('rev-parse', 'HEAD^{tree}'),
      source: 'main.py',
      test: 'tests/test_main.py',
      reads: [],
      instruction: goal,
      approved: true,
      freeOnly: true,
      calls: 4,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  const calls: string[] = [];
  const gate = Promise.withResolvers<boolean>();
  const coding = Promise.withResolvers<boolean>();
  const repairOwners = liveOwners(
    f.directory,
    { STUDIO_INVESTIGATOR: '1', STUDIO_LIVE_REVIEW: config, GROQ_API_KEY: 'CONTROL_KEY' },
    {
      async check(phase) {
        calls.push(phase);
        return false;
      },
      async fetch(_, init) {
        const body = JSON.parse(String(init?.body));
        const role = JSON.parse(body.messages[1].content).role;
        calls.push(role);
        if (role === 'coder') {
          coding.resolve(true);
          await gate.promise;
          return new Response(null, { status: 429 });
        }
        return Response.json({
          model: body.model,
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(proposal) } }],
          usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 },
        });
      },
    },
  );
  assert.ok(repairOwners);
  let push: ((event: ActivityEvent) => void) | undefined;
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => root,
        repairOwners,
        taskActivity: {
          ...options,
          onPlan: publish => {
            push = publish;
          },
        },
      },
    },
  });
  async function post(path: string, data: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const body: unknown = await response.json();
    assert.ok(isObj(body) && isObj(body.result), JSON.stringify(body));
    return body.result;
  }
  let selection: unknown, taskId: unknown, receipt: unknown, binding: unknown;
  let pending: Promise<unknown> | undefined;
  return {
    url: server.url,
    instruction: goal,
    calls,
    async start() {
      ({ selection } = await post('', {}));
      const task = await post('/task', { selection, requestId: crypto.randomUUID() });
      taskId = task.taskId;
      receipt = task.receipt;
      const plan = await post('/progress', { selection, taskId, receipt, instruction: goal });
      binding = plan.binding;
      return plan;
    },
    async approve() {
      if (selection) {
        pending = post('/progress', { selection, taskId, receipt, instruction: goal, binding, decision: 'approve' });
        await Promise.race([coding.promise, pending.then(r => assert.fail(JSON.stringify(r)))]);
      } else await coding.promise;
    },
    emit(event) {
      assert.ok(push);
      push(event);
    },
    read: (locale = 'en') => post('/progress', { selection, taskId, activity: locale }),
    async close() {
      gate.resolve(true);
      await pending;
      await server.close();
      await f.close();
    },
  };
}

import type { WordingInput, WordingPolicy } from '../../../src/runtime/task-activity-wording.ts';
export function meter(
  answer: (input: WordingInput, signal: AbortSignal) => Promise<unknown>,
  limit = 1,
): {
  policy: WordingPolicy;
  inputs: WordingInput[];
  statuses: string[];
  reservations: string[];
} {
  const inputs: WordingInput[] = [],
    statuses: string[] = [],
    reservations: string[] = [];
  return {
    inputs,
    statuses,
    reservations,
    policy: {
      enabled: true,
      reserve(request) {
        if (reservations.length >= limit) return;
        reservations.push(request.operation);
        return { settle: result => statuses.push(result.status) };
      },
      async generate(input, signal) {
        inputs.push(input);
        return answer(input, signal);
      },
    },
  };
}
export function wording(text: string): unknown {
  return { text, inputTokens: 85, outputTokens: 12 };
}
