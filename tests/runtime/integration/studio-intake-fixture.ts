import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { IntakeProvider } from '../../../src/runtime/studio-intake-provider.ts';
import { realpathSync } from 'node:fs';
import assert from 'node:assert/strict';

export const token = 'controlled-operator';
export const text = 'Fix subtraction. Actual eight. Expected two.';
export const facts = { goal: 'Fix subtraction', observedBehavior: 'Actual eight', expectedBehavior: 'Expected two' };

export function repairUsesVietnamese(promptLabel: string | null): boolean {
  assert.ok(promptLabel === 'Repair goal' || promptLabel === 'Bạn muốn sửa lỗi gì?', 'The repair prompt has an accessible name');
  const locale = promptLabel === 'Bạn muốn sửa lỗi gì?' ? 'vi' : 'base';
  const expected = process.env.STUDIO_BROWSER_REPAIR_LABELS ?? (process.env.STUDIO_BROWSER_LABELS === 'vi' ? 'vi' : undefined);
  if (expected) assert.equal(locale, expected);
  return locale === 'vi';
}

export function spans(input: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(facts).map(([key, value]) => {
      const start = input.indexOf(value);
      return [key, start < 0 ? null : { start, end: start + value.length, text: value }];
    }),
  );
}
export function fixture(auto?: IntakeProvider): ReturnType<typeof startFixture> {
  return startFixture(auto);
}

async function startFixture(auto?: IntakeProvider) {
  const target = { name: 'Calculator', root: realpathSync('.'), revision: 'one', language: 'python', repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' } };
  const questions: unknown[] = [];
  const starts: unknown[] = [];
  const actions: string[] = [];
  const digest = () => 'sha256:' + (options.phase === 1 ? 'a' : 'b').repeat(64);
  const calls: string[] = [];
  const options = {
    phase: 0,
    distinctIds: false,
    directionVersion: undefined as number | undefined,
    mode: 'waiting',
    changed: false,
    missing: false,
    lose: false,
    refused: false,
    ownerStatus: 200,
    readExperiment: undefined as Record<string, unknown> | undefined,
    recovered: '',
    failed: false,
    allowed: true,
    permitsText: (input: string) => input.length > 0,
    maxCalls: 20,
    maxTokens: 100000,
    timeoutMs: 5000,
    maxConcurrent: 2,
    extract: async (input: string, signal: AbortSignal): Promise<unknown> => (signal.aborted ? null : spans(input)),
    experiment: { id: 'exp1', status: 'completed', version: 1 } as Record<string, unknown>,
  };
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.startsWith('/api/uc02/')) {
      const send = (result: unknown) => Response.json({ ok: true, result });
      if (path.endsWith('/capabilities')) return send({ repositoryIds: ['other'] });
      if (path.endsWith('/sessions')) return send({ sessionId: 's', sessionVersion: 1 });
      if (init?.method === 'POST') questions.push(JSON.parse(String(init.body)) as unknown);
      return send({
        sessionId: 's',
        sessionVersion: 2,
        taskId: 't',
        operationId: 'op',
        turnId: 'turn',
        status: 'completed',
        result: { kind: 'answer', claims: [{ text: 'It adds.' }], citations: [{ path: 'calculator.py', startLine: 3 }] },
      });
    }
    if (path === '/api/catalog') return Response.json({ profileId: 'python', repositoryIds: ['other', 'calc'], checkSetIds: ['wrong', 'unit'] });
    if (path === '/api/experiments') {
      starts.push(JSON.parse(String(init?.body)) as unknown);
      if (options.refused) return Response.json({ error: { code: 'EXPERIMENT_ACTIVE' } }, { status: 409 });
      if (options.distinctIds) options.experiment['id'] = 'exp' + starts.length;
      if (options.lose) throw new Error('lost');
    }
    if (options.phase) {
      const result = (data: unknown) => Response.json({ ok: true, result: data });
      const state = () => ({
        id: options.experiment['id'],
        version: options.phase,
        status: options.phase < 3 ? 'waiting-approval' : options.failed ? 'failed' : 'completed',
        control: { taskVersion: options.phase, controlVersion: options.phase },
        milestones: [
          { kind: 'plan_proposed', summary: 'Correct subtraction', outcome: 'info' },
          ...(options.phase > 1 ? [{ kind: 'patch_applied', outcome: 'success' }] : []),
          ...(options.phase === 3 ? [{ kind: 'verification_completed', outcome: options.failed ? 'failure' : 'success' }] : []),
        ],
        ...(options.phase > 1 ? { workflowReport: { diff: { patch: '+ return a-b' } } } : {}),
      });
      if (path.endsWith('/approval'))
        return result({
          control: { mode: options.mode, version: options.phase },
          presentation: {
            presentationDigest: digest(),
            requestVersion: options.phase,
            page: { pageCount: 2 },
            elements: { action: options.phase === 1 ? 'Approve plan' : 'Verify patch', necessity: 'Fix bug', targets: ['calculator'], consequences: 'Local run', verificationStatus: 'Held' },
          },
          inspection: { presentationDigest: digest(), pages: options.missing ? ['first'] : ['first', options.changed ? 'changed' : 'second'] },
        });
      if (path.endsWith('/decision')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body['presentationDigest'] !== digest() || body['expectedVersion'] !== options.phase || options.mode !== 'waiting') return new Response(null, { status: 409 });
        actions.push(String(body['decision']));
        options.mode = body['decision'] === 'approve' ? 'approved' : 'rejected';
        return result({ outcome: 'ok', eventRef: 'decision' + options.phase });
      }
      if (path.endsWith('/directions')) {
        if (options.mode !== 'approved') return new Response(null, { status: 409 });
        actions.push('resume');
        return result({ receipt: { receiptRef: 'receipt' }, experiment: options.directionVersion === undefined ? state() : { id: options.experiment['id'], version: options.directionVersion } });
      }
      if (path.endsWith('/continue')) {
        actions.push('continue');
        options.phase++;
        options.mode = 'waiting';
      }
      return result(state());
    }
    if (init?.method === 'GET' && options.readExperiment) return Response.json(options.readExperiment);
    return Response.json(options.experiment, { status: options.ownerStatus });
  };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: {
      ...(auto ? { auto } : {}),
      targets: {
        findExperiment: async (transport, key) => (transport === owner && key.startsWith('rep-') ? options.recovered : undefined),
        current: () => (auto ? [{ ...target, name: 'Other', questionId: 'other', repair: { ...target.repair, repositoryId: 'other' } }, target] : [target]),
        fetchForRoot: () => owner,
      },
      intake: {
        maxTokens: options.maxTokens,
        maxConcurrent: options.maxConcurrent,
        permitsText: input => options.permitsText(input),
        get allowed() {
          return options.allowed;
        },
        get timeoutMs() {
          return options.timeoutMs;
        },
        get maxCalls() {
          return options.maxCalls;
        },
        complete: async (body: string, signal: AbortSignal) => {
          calls.push(body);
          const { messages } = JSON.parse(body) as { messages: [unknown, { content: string }] };
          const output = await options.extract(messages[1].content, signal);
          return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(output) } }] };
        },
      },
    },
  });
  const request = (path: string, body?: unknown, caller = '') =>
    fetch(ui.url + '/api/' + path, {
      headers: { 'x-operator-token': token, 'content-type': 'application/json', 'x-studio-caller': caller },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  const { result } = (await (await request('conversations/targets')).json()) as { result: { selection: string }[] };
  const draft = { mode: 'repair', selection: result.at(-1)?.selection, idempotencyKey: 'draft1', version: 1, text };
  const send = (changes: Record<string, unknown> = {}, caller = '') => request('conversations/intake', { ...draft, ...changes }, caller);
  return { ui, first: result[0]?.selection, questions, actions, options, target, starts, calls, request, send, draft };
}
