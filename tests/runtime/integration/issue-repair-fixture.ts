import { execFileSync } from 'node:child_process';
import { mkdtempSync, cpSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03/identity.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createIssueJourney } from '../../../src/runtime/issue-pilot-routing.ts';
import { createRepairLane } from '../../../src/runtime/issue-pilot-repair.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import type { Outcome } from '../../../src/uc01/contracts.ts';

export function repairFixture(body?: string): ReturnType<typeof setup> {
  return setup(body);
}
async function setup(body?: string) {
  const f = issueFixture();
  f.issue.body = body ?? 'Fix checkout applying SAVE10 twice. Two 500-cent items cost 810 cents instead of 900.';
  f.comments.length = 0;
  const decisions: string[] = [],
    assessments: string[] = [],
    calls: string[] = [];
  const provider = {
    allowed: true,
    permitsText: () => true,
    maxCalls: 4,
    maxTokens: 100000,
    maxConcurrent: 1,
    timeoutMs: 3000,
    complete: async (body: string) => {
      decisions.push(body);
      return { choice: { answer: 'repair', probabilities: { repair: 1, question: 0, other: 0 } }, inScope: { answer: true, probability: 1 }, complete: { answer: true, probability: 1 } };
    },
  };
  let copy = '',
    digest = '';
  const options = { missingProof: false, changedProof: false, badTarget: false, lost: false, timeout: false, replace: false, wrongTask: false, unsupported: false };
  const state = {
    id: 'experiment',
    taskId: 'owner-task',
    runId: 'run',
    version: 0,
    status: 'waiting-approval',
    submission: { repositoryId: f.config.repositoryId, checkSetId: 'pytest' },
    milestones: [] as { kind: string; summary: string; outcome: string }[],
    diff: { patch: '' },
  };
  const add = (kind: string, summary: string) => state.milestones.push({ kind, summary, outcome: 'success' });
  const proof = () =>
    options.missingProof
      ? undefined
      : ({
          experimentDigest: options.changedProof ? computeCanonicalSha256('replacement') : digest,
          requiredApprovals: 'approved',
          targeted: 'pass',
          requiredRegressions: 'pass',
          review: 'accepted',
        } as const);
  let started: { reportDigest: string; idempotencyKey: string } | undefined;
  const repair = createRepairLane({
    ...f.config,
    get timeoutMs() {
      return options.timeout ? 75 : 25000;
    },
    checkSetId: 'pytest',
    provenance: 'mock',
    assess: async (invocation, context): Promise<Outcome> => {
      assessments.push(invocation.taskId);
      if (options.unsupported) return { status: 'denied', reasonCode: 'missing', safeMessage: 'Missing', nextAction: 'Stop', eventRef: 'event' };
      const decision = { assertionIds: ['discount'] },
        unknown = { known: false, summary: 'Unknown', evidenceIds: [] };
      return {
        status: 'assessed',
        eventRef: 'owner-event',
        assessment: {
          assessmentId: 'assessment',
          issueId: invocation.issue.id,
          reportDigest: invocation.issue.reportDigest,
          repositoryId: context.repositoryId,
          repositorySnapshotDigest: context.repositorySnapshotDigest,
          catalogId: context.catalog.id,
          catalogVersion: context.catalog.version,
          provenance: 'mock',
          classification: { ...decision, value: 'defect' },
          destination: { ...decision, value: 'repair' },
          severity: { ...decision, value: 'undetermined', functionality: unknown, workaround: unknown, affectedUsers: unknown },
          assertions: [{ id: 'discount', basis: 'fact', text: 'Reporter describes a double discount.', evidenceIds: ['report'] }],
          evidenceIds: ['report'],
          questions: [],
          uncertainties: [],
        },
      };
    },
    admit: async (report, taskId) => ({
      taskId,
      repositoryId: report.repositoryId,
      commit: report.commit,
      revision: report.revision,
      checkSetId: options.badTarget ? 'wrong' : 'pytest',
      request: { source: { kind: 'bug', repositoryId: report.repositoryId, checkSetId: 'pytest', bugInput: { goal: 'Apply SAVE10 once', observedBehavior: '810', expectedBehavior: '900' } } },
    }),
    execute: async command => {
      calls.push(command.kind);
      if (options.lost) throw Error('lost');
      if (options.timeout) {
        await new Promise(resolve => setTimeout(resolve, 1800));
        return { experiment: state };
      }
      state.version++;
      if (options.wrongTask) state.taskId = 'other';
      const runPython = (program: string) =>
        execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-B', '-S', '-c', 'import sys;sys.path.insert(0,".");' + program], {
          cwd: copy,
          timeout: 5000,
          encoding: 'utf8',
          env: { PATH: process.env['PATH'], SYSTEMROOT: process.env['SYSTEMROOT'] },
        }).trim();
      const price = () => runPython('from orders import Store;print(Store().checkout([500,500],"SAVE10"))');
      const approval = (text: string) => ({ text, presentationDigest: 'sha256:' + computeCanonicalSha256(state).replace(/^sha256:/u, ''), expectedVersion: state.version });
      if (command.kind === 'start') {
        started = { reportDigest: command.report.digest, idempotencyKey: command.taskId };
        copy = mkdtempSync(join(tmpdir(), 'repair-'));
        cpSync(f.source, copy, { recursive: true });
        if (price() !== '810') throw Error('no failure');
        add('investigation_completed', 'Baseline reproduced and test protection digest computed');
        add('plan_proposed', 'Apply SAVE10 once');
        return { experiment: state, approval: approval('Reproduced 810 instead of 900. Plan: fix orders.py to apply the discount once.') };
      }
      if (command.kind === 'decision') {
        if (command.request['decision'] === 'approve' && state.version === 2) add('plan_approved', 'Plan approved');
        return { experiment: state, decision: { eventRef: 'approval-' + state.version, outcome: 'ok', expectedTaskVersion: state.version, expectedControlVersion: state.version } };
      }
      if (state.version === 3) {
        const path = join(copy, 'orders.py');
        writeFileSync(path, readFileSync(path, 'utf8').replace('apply_discount(price(items, code), code)', 'price(items, code)'));
        state.diff.patch = '- total = apply_discount(price(items, code), code)\n+ total = price(items, code)';
        add('patch_applied', 'Changed orders.py');
        return { experiment: state, approval: approval('Run SAVE10 and pytest-compatible regression functions with Python’s standard library') };
      }
      if (price() !== '900') throw Error('discount failed');
      runPython('import test_store;test_store.test_regular_orders();test_store.test_quote()');
      add('verification_completed', 'All verification checks passed');
      add('review_completed', 'Reviewer accepted patch');
      add('task_completed', 'Task completed with current evidence');
      state.status = 'completed';
      digest = computeCanonicalSha256(state);
      if (options.replace) add('patch_applied', 'Replaced');
      return { experiment: state };
    },
    lookupStart: async key => (started?.idempotencyKey === key ? { ...started, taskId: 'owner-task', runId: 'run', experimentId: 'experiment' } : undefined),
    receipt: proof,
  });
  const ui = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: issueToken,
    studio: {
      issues: {
        ...f.config,
        continueIssue: createIssueJourney({
          source: f.config,
          provider,
          repair,
          questions: async () => {
            throw Error('unexpected');
          },
        }),
      },
    },
  });
  const post = async (body: unknown) =>
    (await (
      await fetch(ui.url + '/api/conversations/issues', { method: 'POST', headers: { 'x-operator-token': issueToken, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    ).json()) as { report: { digest: string }; result: { message: string; details?: string; actions?: { label: string; action: Record<string, unknown> }[] } };
  const { digest: binding } = (await post({ url: f.url })).report;
  return {
    ...f,
    options,
    ui,
    decisions,
    assessments,
    calls,
    close: async () => {
      await ui.close();
      f.close();
      if (copy) rmSync(copy, { recursive: true, force: true });
    },
    send: async (action: Record<string, unknown> = { kind: 'start', key: 'trial' }) => (await post({ url: f.url, digest: binding, action })).result,
  };
}
