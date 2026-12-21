import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIssueReader } from '../../../src/runtime/issue-pilot-import.ts';
import { createRepairLane, type RepairConfig } from '../../../src/runtime/issue-pilot-repair.ts';
import { issueFixture } from './issue-pilot-fixture.ts';

for (const variant of ['registered', 'changed', 'foreign', 'manual', 'denied'] as const) {
  test('initial repair authorization: ' + variant, async t => {
    const store = issueFixture();
    t.after(store.close);
    store.issue.body = 'Fix duplicate SAVE10 discount.';
    const read = createIssueReader(store.config);
    const imported = await read(store.url);
    assert.equal(imported.status, 'ready');
    const { report } = imported;
    const events: string[] = [];
    const checkSetId = 'pytest';
    const target = { ...store.config, checkSetId };
    let start = '';
    const config: RepairConfig = {
      ...target,
      provenance: 'mock',
      ...(variant === 'manual' ? {} : { preauthorized: { issueId: variant === 'foreign' ? '999' : report.issueId, reportDigest: report.digest, read } }),
      async assess(invocation, context) {
        events.push('assessment');
        if (variant === 'changed') store.comments.push('Withdraw');
        if (variant === 'denied') return { status: 'denied', reasonCode: 'missing', safeMessage: 'Missing', nextAction: 'Stop', eventRef: 'event' };
        const assertionIds = ['discount'];
        const unknown = { known: false, summary: 'Unknown', evidenceIds: [] };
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
            classification: { assertionIds, value: 'defect' },
            destination: { assertionIds, value: 'repair' },
            severity: { assertionIds, value: 'undetermined', functionality: unknown, workaround: unknown, affectedUsers: unknown },
            assertions: [{ id: 'discount', basis: 'fact', text: 'Discount applied twice.', evidenceIds: ['report'] }],
            evidenceIds: ['report'],
            questions: [],
            uncertainties: [],
          },
        };
      },
      async admit(_, taskId) {
        events.push('admission');
        return {
          ...target,
          taskId,
          request: { source: { kind: 'bug', repositoryId: report.repositoryId, checkSetId, bugInput: { goal: 'Apply SAVE10 once', observedBehavior: '810', expectedBehavior: '900' } } },
        };
      },
      async execute(command) {
        events.push(command.kind);
        start = command.taskId;
        return {
          experiment: { id: 'exp', taskId: 'task', runId: 'run', version: 1, status: 'waiting-approval', submission: { repositoryId: report.repositoryId, checkSetId }, milestones: [] },
          approval: { text: 'Check plan', expectedVersion: 1, presentationDigest: 'sha256:' + 'a'.repeat(64) },
        };
      },
      lookupStart: async key => (key === start ? { reportDigest: report.digest, idempotencyKey: key, experimentId: 'exp', taskId: 'task', runId: 'run' } : undefined),
      receipt: () => undefined,
    };
    assert.throws(() => createRepairLane({ ...config, timeoutMs: 1200001 }), /timeout/u);
    const repair = createRepairLane({ ...config, timeoutMs: 1200000 });
    const send = (key = 'trial') => repair(report, { kind: 'start', key }, new AbortController().signal);
    const [result, replay] = await Promise.all([send(), send()]);
    assert.deepEqual(result, replay);
    await send('duplicate');
    assert.deepEqual(events, variant === 'registered' ? ['assessment', 'admission', 'start'] : ['assessment']);
    if (variant === 'registered') assert.match(JSON.stringify(result), /Approve.*Reject/u);
    if (variant === 'manual') assert.match(JSON.stringify(result), /Start isolated repair/u);
  });
}
