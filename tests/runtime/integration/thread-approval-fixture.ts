import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { checkReplanAccounting, MAX_TASK_REPLANS } from '../../../src/uc03/replan-accounting.ts';
import { createFixtureBugTask, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';
import { extract, high } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';

function budget(replans: number, edits: number) {
  const task = createFixtureBugTask();
  const limits = { ...task.budgetLimits, maxRepairAttempts: 12 };
  const state = createFixtureTaskState({
    taskContext: { ...task, budgetLimits: limits },
    replanCount: replans,
    budgetLedgers: (
      [
        ['replan', replans, limits.maxReplanCount],
        ['repair', edits, limits.maxRepairAttempts],
        ['tokens', edits * 50, limits.maxTokens],
        ['cost', edits * 0.01, limits.maxCostUsd],
      ] as const
    ).map(([kind, consumed, limit]) => ({
      kind,
      scope: 'task',
      consumed,
      limit,
      unit: kind === 'cost' ? 'usd' : 'count',
      configurationId: task.configId,
      reservations: [],
      version: edits + 1,
    })),
  });
  return checkReplanAccounting(state);
}
export function approvalFixture(): ReturnType<typeof startApprovalFixture> {
  return startApprovalFixture();
}
async function startApprovalFixture() {
  const mutations: Record<string, unknown>[] = [];
  const counters: number[][] = [];
  let n = 1,
    mode = 'waiting',
    edits = 0,
    stopped = false,
    models = 0;
  const options = { changed: false, missing: false, unknown: false, realShape: false, wrongTask: false, staleReceipt: false };
  const taskId = 'calculator-task';
  const result = (data: unknown) => Response.json({ ok: true, result: data });
  const digest = () => 'sha256:' + (options.changed ? 'a' : String(n)).repeat(64);
  const control = () => n * 2 + (mode === 'waiting' ? 0 : 1);
  const snapshot = () => ({
    id: 'exp1',
    taskId,
    version: n,
    checkSetId: 'unit',
    status: stopped ? 'incomplete' : 'waiting-approval',
    ...(mode === 'waiting' ? {} : { control: { taskVersion: 100 + n, controlVersion: control() } }),
    milestones: [
      { kind: 'investigation_completed', outcome: 'success', summary: 'Addition used in subtract' },
      { kind: 'reproduction_completed', outcome: 'success', summary: 'Five minus three returned eight' },
      ...(n === 1 ? [] : [{ kind: 'verification_completed', outcome: 'failure', summary: 'Negative input failed on attempt ' + (n - 1) }]),
      { kind: 'plan_proposed', outcome: 'info', summary: n === 1 ? 'Correct subtraction' : 'Handle signed inputs ' + n },
    ],
  });
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/catalog') return Response.json({ profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] });
    if (path.endsWith('/approval')) {
      const resolved = mode !== 'waiting' && options.realShape;
      return result({
        taskId: options.wrongTask ? 'other' : taskId,
        control: {
          taskId,
          version: control(),
          epoch: control(),
          pendingDecisionId: mode === 'waiting' ? 'plan-' + n : null,
          reasonCode: 'developer-' + mode,
          mode: resolved && mode === 'approved' ? 'runnable' : mode,
          ...(mode === 'approved' && !resolved ? { decisionRef: 'event-' + n } : {}),
        },
        binding: resolved ? null : { actionKind: 'fix_plan', taskId, decisionId: 'plan-' + n, planVersion: n },
        presentation: resolved
          ? null
          : {
              presentationDigest: digest(),
              requestVersion: n + 6,
              decisionId: 'plan-' + n,
              page: { pageCount: 1 },
              elements: {
                action: 'Change arithmetic ' + n,
                necessity: 'Addition used in subtract',
                targets: ['calc' + n + '.py'],
                consequences: 'Local edit',
                verificationStatus: 'Run subtraction tests',
              },
            },
        inspection: { presentationDigest: digest(), pages: options.missing ? [] : ['<b>Evidence ' + n + '</b>'] },
      });
    }
    if (path.endsWith('/decision') || path.endsWith('/directions')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      mutations.push(body);
      if (path.endsWith('/decision')) {
        mode = body['decision'] === 'approve' ? 'approved' : 'rejected';
        return result({
          outcome: mode === 'approved' ? 'ok' : 'paused',
          taskId,
          decisionId: 'plan-' + n,
          requestVersion: n + 6,
          eventRef: 'event-' + n,
          controlVersion: options.staleReceipt ? control() - 1 : control(),
        });
      }
      if ((mode === 'approved' && body['kind'] !== 'resume') || (mode === 'rejected' && body['kind'] !== 'revise')) return new Response(null, { status: 409 });
      return result({ receipt: { receiptRef: 'receipt-' + n }, experiment: snapshot() });
    }
    if (path.endsWith('/continue')) {
      // Simulate a patch plus an adjustment inside its strategy; only a strategy change spends a replan.
      if (mode === 'approved') edits += 2;
      const count = n - 1;
      const accounting = budget(count, edits);
      if (!accounting.ok) throw new Error(accounting.reason);
      counters.push([accounting.replanLedger.consumed, edits]);
      stopped = count === MAX_TASK_REPLANS;
      n++;
      mode = 'waiting';
    }
    if (options.unknown && mode !== 'waiting') return new Response(null, { status: 503 });
    return result(snapshot());
  };
  const policy = { allowed: true, permitsText: () => true, maxCalls: 30, maxTokens: 500000, maxConcurrent: 1, timeoutMs: 5000 };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: {
      targets: {
        current: () => [{ name: 'Calculator', root: realpathSync('.'), revision: 'one', language: 'python', repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' } }],
        fetchForRoot: () => owner,
      },
      auto: {
        ...policy,
        complete: async () => {
          models++;
          return high;
        },
      },
      intake: {
        ...policy,
        complete: async body => {
          models++;
          const { messages } = JSON.parse(body) as { messages: [unknown, { content: string }] };
          return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(extract(messages[1].content)) } }] };
        },
      },
    },
  });
  return { ui, options, mutations, counters, models: () => models };
}
