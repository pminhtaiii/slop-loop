import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuiescentApprovalActivity, createRealTierInFlightTracker } from '../../../src/runtime/real-tier-approval-control.ts';

test('known cancellation runs before incomplete coverage is reported', () => {
  const tracker = createRealTierInFlightTracker();
  const cancelled: string[] = [];
  for (const operationId of ['one', 'two'])
    tracker.registerCancellable({
      taskId: 'task',
      claimId: 'known',
      operationId,
      cancel: () => {
        cancelled.push(operationId);
        return 'uncertain';
      },
    });
  const result = tracker.requestCancellation('task', { epoch: 2, activeClaimId: 'missing', claims: [{ claimId: 'missing', status: 'claimed', attemptId: null }], attempts: [] }, true);
  assert.deepEqual(cancelled, ['one', 'two']);
  assert.equal(result.outcome, 'unavailable');
  assert.equal(tracker.listOutstanding('task').length, 2);
});

import { createActivityLease, finishWorkspaceActivity, createActivityObservationContext, observeManagerActivity, WorkspaceActivityCustody } from '../../../src/foundation/docker-workspace-activity.ts';
import { fenceApprovalActivity, withinApprovalActivity } from '../../../src/approvals/service-data.ts';

const workspace = { taskId: 'task', workspaceId: 'workspace', containerImageDigest: `sha256:${'a'.repeat(64)}`, repoVolumeId: 'repo', scratchVolumeId: 'scratch', expectedRepoState: 'a'.repeat(64) };
const journal = {
  controlVersion: 2,
  epoch: 2,
  mode: 'ended',
  holdRef: null,
  holdEventDigest: null,
  activeClaimId: null,
  activeAuthorityRef: null,
  claims: [],
  attempts: [],
  outcomes: [],
  reconciliations: [],
  closures: [],
  authorityPublications: [],
  controlEventRefs: [],
  fenceProofs: [],
  recoveryEvidencePredecessorReceiptIds: [],
  fencedIncarnations: [],
};

test('live metadata observation borrows no second interval; idle uses one short interval', async () => {
  let live: boolean | null = true;
  let begins = 0;
  const custody = new WorkspaceActivityCustody(() => live);
  const interval = (read: () => number) =>
    custody.run(async () => {
      begins++;
      return read();
    });
  assert.equal(await custody.observe(() => 7, interval), 7);
  assert.equal(begins, 0);
  live = null;
  assert.equal(await custody.observe(() => 8, interval), 8);
  assert.equal(begins, 1);
  live = false;
  assert.equal(await custody.observe(() => assert.fail('held metadata read'), interval), null);
  assert.equal(begins, 1);
});

test('opening or lost-handle custody returns unknown promptly without queuing', async () => {
  const custody = new WorkspaceActivityCustody(() => null);
  let release: (() => void) | undefined;
  const opening = custody.run(
    () =>
      new Promise<void>(resolve => {
        release = resolve;
      }),
  );
  assert.equal(
    await custody.observe(
      () => assert.fail('busy read'),
      async read => read(),
    ),
    null,
  );
  await assert.rejects(
    custody.run(async () => 1),
    /WORKSPACE_OPERATION_PENDING/u,
  );
  release?.();
  await opening;
  assert.equal(
    await custody.observe(
      () => 1,
      async () => {
        throw new Error('pending or frozen');
      },
    ),
    null,
  );
});

test('observation facts are detached and async descendants cannot retain the slot', async () => {
  const local = createActivityObservationContext<{ value: number }>();
  let descendant: Promise<unknown> | undefined;
  local.within({ value: 1 }, () => {
    assert.equal(local.current()?.value, 1);
    descendant = Promise.resolve().then(() => assert.equal(local.current(), null));
  });
  await descendant;
  const maps = { workspaces: new Map([['workspace', workspace]]), readers: new Map<string, Set<unknown>>(), writers: new Map<string, unknown>() };
  await observeManagerActivity('workspace', maps, null, facts => {
    assert.ok(facts);
    Object.assign(facts.workspace, { taskId: 'changed' });
  });
  assert.equal(workspace.taskId, 'task');
});

test('unavailable metadata still fences canonical stop and cancels every known operation', async () => {
  const tracker = createRealTierInFlightTracker();
  let cancelled = 0;
  tracker.registerCancellable({
    taskId: 'task',
    claimId: 'claim',
    operationId: 'operation',
    cancel: () => {
      cancelled++;
      return 'uncertain';
    },
  });
  const activity = createQuiescentApprovalActivity(
    'task',
    'workspace',
    { getJournalSnapshot: () => journal },
    {
      getWorkspace: () => assert.fail('ordinary metadata getter'),
      hasActiveReaderLease: () => assert.fail('lease getter'),
      hasActiveWriterLease: () => assert.fail('lease getter'),
      observeApprovalActivity: async (_id, use) => use(null),
    },
    tracker,
  );
  await activity.within(() => {
    assert.equal(activity.fenceTask({ taskId: 'task', epoch: 2 }).outcome, 'paused');
    assert.throws(() => activity.inspectOutstanding('task'));
    assert.equal(activity.requestCancellation('task').outcome, 'unavailable');
  });
  assert.equal(cancelled, 1);
  assert.equal(tracker.listOutstanding('task').length, 1);
  assert.deepEqual(
    tracker.recordsFor('task').map(r => r.state),
    ['uncertain'],
  );
});

test('unknown journal and a throwing abort do not suppress remaining known cancellations', () => {
  const tracker = createRealTierInFlightTracker();
  let second = false;
  tracker.registerCancellable({
    taskId: 'task',
    claimId: 'claim',
    operationId: 'one',
    cancel: () => {
      throw new Error('abort failed');
    },
  });
  tracker.registerCancellable({
    taskId: 'task',
    claimId: 'claim',
    operationId: 'two',
    cancel: () => {
      second = true;
      return 'uncertain';
    },
  });
  assert.equal(tracker.requestCancellation('task', null, null).outcome, 'unavailable');
  assert.equal(second, true);
  assert.equal(tracker.recordsFor('task').length, 0);
});

test('service hook envelope checks lifetime after async acquisition and propagates consumer failures once', async () => {
  let active = true;
  let called = 0;
  const options = {
    taskId: 'task',
    profile: {},
    context: { loadForAction: async () => null, loadForDecision: async () => null },
    activityInterval: async <T>(use: () => T): Promise<T> => {
      active = false;
      return use();
    },
  };
  await assert.rejects(
    withinApprovalActivity(
      options,
      () => assert.ok(active),
      () => {
        called++;
      },
    ),
    /falsy/u,
  );
  assert.equal(called, 0);
  const custody = new WorkspaceActivityCustody(() => true);
  await assert.rejects(
    observeManagerActivity(
      'workspace',
      { workspaces: new Map([['workspace', workspace]]), readers: new Map(), writers: new Map() },
      { observeApprovalActivity: (_id, read) => custody.observe(read, async use => use()) },
      () => {
        called++;
        throw new Error('consumer');
      },
    ),
    /consumer/u,
  );
  assert.equal(called, 1);
});

test('original activity lease refuses stale release and preserves retention until authentic release', async () => {
  let valid = false;
  let retained = 1;
  let released = 0;
  const lease = createActivityLease(
    { workspaceId: 'workspace', kind: 'read', fencingGeneration: 1, canonicalRevision: 'revision' },
    () => {
      if (!valid) throw new Error('stale');
    },
    () => () => {
      retained--;
    },
    () => {
      released++;
    },
  );
  assert.throws(() => lease.release(), /stale/u);
  assert.equal(retained, 1);
  assert.equal(released, 0);
  valid = true;
  await lease.release();
  await lease.release();
  assert.equal(retained, 0);
  assert.equal(released, 1);
});

test('failed original callback still closes its interval; unresolved closure retains the original cause', async () => {
  const original = new Error('original');
  let failed: boolean | undefined;
  await assert.rejects(
    finishWorkspaceActivity(
      async () => {
        throw original;
      },
      async value => {
        failed = value;
        return true;
      },
    ),
    error => error === original,
  );
  assert.equal(failed, true);
  await assert.rejects(
    finishWorkspaceActivity(
      async () => {
        throw original;
      },
      async () => false,
    ),
    error => error instanceof Error && error.cause === original && error.message.startsWith('WORKSPACE_EFFECT_UNRESOLVED'),
  );
});

test('failed fence still reaches known cancellation after stop is persisted', async () => {
  let cancelled = 0;
  const current = {
    schemaVersion: 'uc05-approval/0.1-draft' as const,
    taskId: 'task',
    repositoryId: 'repo',
    workspaceId: 'workspace',
    version: 2,
    epoch: 2,
    mode: 'ended' as const,
    pendingDecisionId: null,
    continuationRef: null,
    reasonCode: 'ended',
    outstandingClaimRefs: [],
  };
  const options = {
    taskId: 'task',
    profile: {},
    context: { loadForAction: async () => null, loadForDecision: async () => null },
    activity: {
      provenance: 'real' as const,
      admitAttempt: () => ({ outcome: 'unavailable', value: null }),
      inspectOutstanding: () => [],
      fenceTask: () => ({ outcome: 'unavailable' }),
      requestCancellation: () => {
        assert.equal(current.mode, 'ended');
        cancelled++;
        return { outcome: 'unavailable' };
      },
    },
  };
  const coordinator = {
    isClosed: () => true,
    admitAttempt: () => false,
    fence: () => {
      throw new Error('fence unknown');
    },
  };
  await assert.rejects(
    fenceApprovalActivity(
      options,
      () => undefined,
      coordinator,
      current,
      true,
      use => use(),
    ),
    /fence unknown/u,
  );
  assert.equal(cancelled, 1);
});
