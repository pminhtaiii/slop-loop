import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runApprovalCli } from '../../../../src/approvals/cli.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { computeActionDigest, computeCanonicalSha256, computeCheckSetDigest, type FixPlan } from '../../../../src/contracts/foundation/uc03.ts';
import { createGuardedReadCapability } from '../../../../src/foundation/guarded-read-capability.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createOperatorDecisionSource, stdioOperator } from '../../../../src/runtime/real-tier-case-operator.ts';
import { createRealTierOwners, realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { realTierPlanApproval } from '../../../../src/runtime/real-tier-plan-approval.ts';
import { seedTaskState } from '../../../../src/runtime/real-tier-task-seed.ts';
import { createTestBugTask } from '../uc03/state-fixtures.ts';

const profileVersion = 'uc05-local-v1';
const marker = 'def answer():\n    return 42\n';
const path = 'answer.py';

function runtime(root: string, taskId: string, initialize: boolean) {
  const workspaceId = `workspace-${taskId}`;
  const runId = `run-${taskId}`;
  const task = createTestBugTask({ taskId });
  const repositoryRoot = join(root, workspaceId);
  if (initialize) {
    mkdirSync(repositoryRoot);
    writeFileSync(join(repositoryRoot, path), marker);
  }
  const filesystem = new WorkspaceFilesystemPort({ root: repositoryRoot });
  const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
  const authorityRef = { ...policyIdentity, issuerKeyRef: 'uc05-restart-host', decisionAuthorityGeneration: 1 };
  const stateRoot = join(root, 'state');
  const host = createRealTierOwners({ stateRoot, revision: 'uc05-restart-fixture', approvalProfileVersion: profileVersion });
  const identity = { taskId, workspaceId, repositoryId: task.repositoryId };
  const owners = host.taskOwners({
    ...identity,
    policyIdentity,
    authorityRef,
    createContext: () => createHostActionContext({ filesystem, workspaceId, repositoryId: task.repositoryId, policyIdentity, ttlMs: 60_000 }),
  });
  const store = new DurableApprovalStore({ storageDir: join(stateRoot, 'approvals'), durableStore: host.store, profile: realTierApprovalProfile(profileVersion, policyIdentity), provenance: 'real' });
  return { owners, store, task, filesystem, identity, runId, decisionId: `plan-${taskId}` };
}

type Runtime = ReturnType<typeof runtime>;

async function seed(d: Runtime, held: boolean): Promise<void> {
  const revision = await d.filesystem.getCurrentRevisionDigest();
  const task = { ...d.task, initialRevisionDigest: revision };
  const initial = seedTaskState(task, { ...d.identity, runId: d.runId });
  if (!held) {
    await d.owners.statePort.transition(initial, 0);
    return;
  }
  const strategy = 'Preserve the bounded repository read fixture';
  const plan: FixPlan = {
    planVersion: 1,
    decisionRef: d.decisionId,
    diagnosis: 'Supplied restart fixture',
    suspectedCauseLocations: [path],
    evidenceRefs: [revision],
    strategy,
    strategyDigest: computeCanonicalSha256(strategy),
    scopedChanges: [path],
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    baselineRef: revision,
  };
  await d.owners.statePort.transition({ ...initial, node: 'AwaitPlan', plan, activeDecisionId: d.decisionId, evidenceRefs: plan.evidenceRefs, nextAction: 'await-plan-approval' }, 0);
  const action = {
    actionId: d.decisionId,
    kind: 'approve_fix_plan' as const,
    planVersion: 1,
    strategyDigest: plan.strategyDigest,
    diagnosisEvidenceRefs: plan.evidenceRefs,
    checkSetDigest: plan.checkSetDigest,
  };
  const pending = await realTierPlanApproval(d.owners).requestDecision({
    taskId: d.identity.taskId,
    workspaceId: d.identity.workspaceId,
    decisionId: d.decisionId,
    actionKind: 'fix_plan',
    normalizedActionDigest: computeActionDigest(action),
    repositoryRevisionDigest: revision,
    policyId: task.configId,
    policyVersion: task.configVersion,
    planVersion: 1,
    strategyDigest: plan.strategyDigest,
    baselineRef: revision,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    status: 'pending',
  });
  assert.equal(pending.status, 'pending');
}

async function observation(d: Runtime) {
  const id = d.identity.taskId;
  const state = await d.owners.statePort.loadTask(id);
  const journal = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(id));
  const history = d.store.readHistory(id);
  const request = d.store.readRequest(d.decisionId);
  const events = d.store.readEvents(id);
  assert.ok(state && journal && history.value && request.value && events.value);
  assert.equal(history.safe.outcome, 'ok');
  assert.equal(request.safe.outcome, 'ok');
  assert.equal(events.safe.outcome, 'ok');
  const { control } = await d.owners.approvalService.list(id);
  assert.equal((await d.owners.readFence.observeReadControl()).readAllowed, false);
  return {
    control,
    journal,
    stateDigest: computeCanonicalSha256(state),
    budgets: state.budgetLedgers,
    repositoryDigest: await d.filesystem.getCurrentRevisionDigest(),
    runId: state.runId,
    workspaceId: state.workspaceId,
    request: request.value,
    resolutions: history.value.resolutions,
    directions: history.value.directions,
    events: events.value,
  };
}

async function attemptRead(d: Runtime, onDispatch: () => void) {
  const current = await d.owners.readFence.observeReadControl();
  const read = createGuardedReadCapability({
    ...d.identity,
    capabilityId: `read-${d.identity.taskId}`,
    expectedRevisionDigest: current.revisionDigest,
    policyDigest: current.policyDigest,
    bounds: { maxPathLength: 64, maxQueryLength: 64 },
    owner: d.owners.readFence,
    provenance: 'real',
  });
  return read.mediateRead({
    kind: 'read',
    targetPath: path,
    execute: () => {
      onDispatch();
      return d.filesystem.readTextFile(path, 1024);
    },
  });
}

const invalidInput = {
  'missing-flags': (args: string[]) => args.slice(0, -2),
  'duplicate-flags': (args: string[]) => [...args, '--task', args[2] ?? ''],
  'malformed-input': (args: string[]) => args.map(value => (value === 'approve' ? 'yes-maybe' : value)),
  'empty-input': () => [],
};

const [root, phase, mode, vector] = process.argv.slice(2);
assert.ok(root && (phase === 'commit' || phase === 'restore') && (mode === 'waiting' || mode === 'rejected'));
const held = runtime(root, 'uc05-restart-held', phase === 'commit');
const other = runtime(root, 'uc05-restart-other', phase === 'commit');
if (phase === 'commit') {
  await seed(other, false);
  await seed(held, true);
  if (mode === 'rejected') {
    const service = held.owners.approvalService;
    const view = await service.show(held.identity.taskId, held.decisionId);
    const result = await service.decide({
      taskId: held.identity.taskId,
      decisionId: held.decisionId,
      taskVersion: view.control.version,
      requestVersion: view.presentation.requestVersion,
      presentationDigest: view.presentation.presentationDigest,
      decision: 'reject',
      responseKey: 'restart-operator-reject',
    });
    assert.equal(result.outcome, 'ok');
  }
  // Stay alive after acknowledging the committed failpoint so the parent can terminate the process.
  process.on('disconnect', () => process.exit(1));
  process.channel?.ref();
}
const beforeRead = await observation(held);
assert.equal(beforeRead.control.mode, mode);
assert.equal(beforeRead.request.decisionId, held.decisionId);
assert.equal(beforeRead.events.filter(event => event.type === 'approval-request-created').length, 1);
assert.deepEqual(
  beforeRead.resolutions.map(resolution => resolution.decision),
  mode === 'rejected' ? ['rejected'] : [],
);
assert.deepEqual(beforeRead.directions, []);
assert.equal(beforeRead.journal.activeClaimId, null);
assert.deepEqual(beforeRead.journal.claims, []);
assert.deepEqual(beforeRead.journal.attempts, []);
if (phase === 'commit' && vector === 'eof') {
  const io = stdioOperator();
  let reads = 0;
  try {
    const decide = createOperatorDecisionSource({
      ...io,
      read: async () => {
        reads++;
        const value = await io.read();
        assert.equal(value, undefined, 'the actual stdin pipe reached EOF');
        return value;
      },
    });
    assert.equal(await decide('C11', { taskId: held.identity.taskId, console: held.owners.console }), undefined);
    assert.equal(reads, 1, 'EOF must be observed after the bound owner presents the pending request');
  } finally {
    io.close?.();
  }
  assert.deepEqual(await observation(held), beforeRead);
}
if (phase === 'restore') {
  let heldDispatches = 0;
  await assert.rejects(
    attemptRead(held, () => heldDispatches++),
    /READ_POLICY_DENIED|READ_CONTROL_NOT_RUNNABLE/u,
  );
  assert.equal(heldDispatches, 0);
  if (vector && vector !== 'eof') {
    assert.ok(mode === 'waiting' && Object.hasOwn(invalidInput, vector));
    const args = [
      'decide',
      '--task',
      held.identity.taskId,
      '--request',
      held.decisionId,
      '--task-version',
      String(beforeRead.control.version),
      '--request-version',
      String(beforeRead.request.requestVersion),
      '--presentation-digest',
      beforeRead.request.presentationDigest,
      '--decision',
      'approve',
      '--response-key',
      'restart-invalid-input',
    ];
    const result = await runApprovalCli(invalidInput[vector as keyof typeof invalidInput](args), held.owners.approvalService);
    assert.equal(result.exitCode, 2);
    assert.equal(JSON.parse(result.output).outcome, 'invalid');
  } else if (!vector) {
    let unrelatedDispatches = 0;
    assert.equal(await attemptRead(other, () => unrelatedDispatches++), marker);
    assert.equal(unrelatedDispatches, 1);
  }
  assert.deepEqual(await observation(held), beforeRead);
}
assert.ok(process.send);
process.send({ pid: process.pid, phase, observation: beforeRead }, error => {
  if (error) throw error;
  if (phase === 'restore') process.disconnect?.();
});
