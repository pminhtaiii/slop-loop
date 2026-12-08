import assert from 'node:assert/strict';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runApprovalCli } from '../../../../src/approvals/cli.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { ApprovalServiceError } from '../../../../src/approvals/service.ts';
import { computeActionDigest, computeCanonicalSha256, computeCheckSetDigest, type FixPlan } from '../../../../src/contracts/foundation/uc03.ts';
import { createGuardedReadCapability } from '../../../../src/foundation/guarded-read-capability.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createOperatorDecisionSource, stdioOperator } from '../../../../src/runtime/real-tier-case-operator.ts';
import { createRealTierOwners, realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { realTierPlanApproval } from '../../../../src/runtime/real-tier-plan-approval.ts';
import { seedTaskState } from '../../../../src/runtime/real-tier-task-seed.ts';
import { createScanFixture } from '../../unit/real-tier-scan-fixtures.ts';
import { createTestBugTask } from '../uc03/state-fixtures.ts';

const profileVersion = 'uc05-local-v1';
const marker = 'def answer():\n    return 42\n';
const path = 'answer.py';
const operator = { actorId: 'host-operator', channelRef: 'host-console', provenance: 'real' as const };
const metrics = { heldDispatches: 0, unrelatedDispatches: 0 };

function runtime(root: string, taskId: string, initialize: boolean, targetPath = path, source = marker) {
  const workspaceId = `workspace-${taskId}`;
  const runId = `run-${taskId}`;
  const task = createTestBugTask({ taskId });
  const repositoryRoot = join(root, workspaceId);
  if (initialize) {
    mkdirSync(repositoryRoot);
    writeFileSync(join(repositoryRoot, targetPath), source);
  }
  const filesystem = new WorkspaceFilesystemPort({ root: repositoryRoot });
  const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
  const authorityRef = { ...policyIdentity, issuerKeyRef: 'uc05-restart-host', decisionAuthorityGeneration: 1 };
  const stateRoot = join(root, 'state');
  const host = createRealTierOwners({ stateRoot, revision: 'uc05-restart-fixture', approvalProfileVersion: profileVersion, operator });
  const identity = { taskId, workspaceId, repositoryId: task.repositoryId };
  const owners = host.taskOwners({
    ...identity,
    policyIdentity,
    authorityRef,
    createContext: () => createHostActionContext({ filesystem, workspaceId, repositoryId: task.repositoryId, policyIdentity, ttlMs: 60_000 }),
  });
  const store = new DurableApprovalStore({ storageDir: join(stateRoot, 'approvals'), durableStore: host.store, profile: realTierApprovalProfile(profileVersion, policyIdentity), provenance: 'real' });
  return { owners, store, durable: host.store, task, filesystem, identity, runId, targetPath, decisionId: `plan-${taskId}` };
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
    suspectedCauseLocations: [d.targetPath],
    evidenceRefs: [revision],
    strategy,
    strategyDigest: computeCanonicalSha256(strategy),
    scopedChanges: [d.targetPath],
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

async function observation(d: Runtime, decisionId = d.decisionId) {
  const id = d.identity.taskId;
  const state = await d.owners.statePort.loadTask(id);
  const journal = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(id));
  const history = d.store.readHistory(id);
  const request = d.store.readRequest(decisionId);
  const events = d.store.readEvents(id);
  assert.ok(state && journal && history.value && request.value && events.value);
  assert.equal(history.safe.outcome, 'ok');
  assert.equal(request.safe.outcome, 'ok');
  assert.equal(events.safe.outcome, 'ok');
  const { control } = await d.owners.approvalService.list(id);
  if (control.mode !== 'runnable') assert.equal((await d.owners.readFence.observeReadControl()).readAllowed, false);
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
};

async function timeoutOwnerRead(d: Runtime): Promise<void> {
  const service = d.owners.approvalService;
  const view = await service.show(d.identity.taskId, d.decisionId);
  const port = d.owners.statePort;
  const loadTask = port.loadTask.bind(port);
  const released = Promise.withResolvers<undefined>();
  const completed = Promise.withResolvers<undefined>();
  let reads = 0;
  let entered = false;
  const stall = mock.method(port, 'loadTask', async (taskId: string) => {
    if (++reads === 1) return await loadTask(taskId);
    entered = true;
    await released.promise;
    try {
      return await loadTask(taskId);
    } finally {
      completed.resolve(undefined);
    }
  });
  try {
    await assert.rejects(
      service.decide({
        taskId: d.identity.taskId,
        decisionId: d.decisionId,
        taskVersion: view.control.version,
        requestVersion: view.presentation.requestVersion,
        presentationDigest: view.presentation.presentationDigest,
        decision: 'approve',
        responseKey: 'restart-store-timeout',
      }),
      (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'unavailable' && error.reasonCode === 'approval-operation-deadline-exceeded' && error.operationName === 'decide',
    );
    assert.ok(entered, 'the real decision request must have reached the stalled durable read');
  } finally {
    stall.mock.restore();
    released.resolve(undefined);
    if (entered) {
      await completed.promise;
      await setImmediate();
    }
  }
}

async function decide(d: Runtime, decisionId: string, choice: 'approve' | 'reject', responseKey: string) {
  const service = d.owners.approvalService;
  const view = await service.show(d.identity.taskId, decisionId);
  const result = await service.decide({
    taskId: d.identity.taskId,
    decisionId,
    taskVersion: view.control.version,
    requestVersion: view.presentation.requestVersion,
    presentationDigest: view.presentation.presentationDigest,
    decision: choice,
    responseKey,
  });
  assert.equal(result.outcome, 'ok');
  return view.control.version;
}

async function lostCommitReply(root: string, phase: 'commit' | 'restore', vector: string | undefined) {
  const d = runtime(root, 'uc05-restart-lost-reply', phase === 'commit', 'pyproject.toml', '[tool.example]\n');
  const checkpoint = join(root, 'lost-reply.json');
  if (phase === 'commit') {
    const { createHostAssembly } = await import('../../../../src/runtime/real-tier-assembly.ts');
    const { patchAdmission } = await import('../../../../src/runtime/real-tier-patch-admission.ts');
    await seed(d, true);
    await decide(d, d.decisionId, 'approve', 'restart-approve-plan');
    const planned = await d.owners.statePort.loadTask(d.identity.taskId);
    assert.ok(planned);
    const state = await d.owners.statePort.transition({ ...planned, node: 'Patch', stateVersion: planned.stateVersion + 1, nextAction: 'apply-patch' }, planned.stateVersion);
    const profile = createScanFixture('uc05-restart-patch-', 'uc05-restart-patch-profile');
    let host;
    try {
      host = createHostAssembly({
        env: profile.envOf(),
        repositoryRoot: profile.REPO,
        stateRoot: join(root, 'state'),
        revision: 'a'.repeat(40),
        spawn: async () => assert.fail('approval replay must not start a container'),
        fetch: async () => assert.fail('approval replay must not call a provider'),
      });
    } finally {
      for (const dir of [profile.OUTSIDE, profile.REPO, profile.BASE]) rmSync(dir, { recursive: true, force: true });
    }
    assert.ok('assembly' in host, 'reasonCode' in host ? host.reasonCode : undefined);
    const task = { ...d.task, initialRevisionDigest: state.repositoryRevisionDigest };
    const request = {
      task,
      state,
      patchContent: '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n',
      targetPaths: [d.targetPath],
      reportRefusal: (reason: string) => assert.fail(reason),
    };
    if (vector === 'pending-request-race') {
      const peer = runtime(root, 'uc05-restart-lost-reply', false, 'pyproject.toml', '[tool.example]\n');
      const mutation = DurableApprovalStore.prototype.createPendingAndPause;
      const inputs: unknown[] = [];
      const lockPath = join(d.durable.lockDir, `uc03v02-${d.identity.taskId}.lock`);
      const observer = mock.method(DurableApprovalStore.prototype, 'createPendingAndPause', function (this: DurableApprovalStore, input: unknown) {
        inputs.push(structuredClone(input));
        const lock = openSync(lockPath, 'wx', 0o600);
        try {
          return mutation.call(this, input);
        } finally {
          closeSync(lock);
          unlinkSync(lockPath);
        }
      });
      try {
        for (const [owners, actionId] of [
          [d.owners, 'race-request-a'],
          [peer.owners, 'race-request-b'],
        ] as const) {
          await assert.rejects(
            patchAdmission(host.assembly, task, owners, d.filesystem, { ...request, actionId }),
            (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'unavailable',
          );
        }
      } finally {
        observer.mock.restore();
      }
      assert.equal(inputs.length, 2);
      const profile = realTierApprovalProfile(profileVersion, { policyId: d.task.configId, policyVersion: d.task.configVersion, configId: d.task.configId, configVersion: d.task.configVersion });
      const { racePendingTransactions } = await import(new URL(import.meta.url.endsWith('.js') ? './restart-transactions.js' : './restart-transactions.ts', import.meta.url).href);
      const storeOutcomes = await racePendingTransactions(root, profile, inputs);
      assert.deepEqual(storeOutcomes.map((item: { outcome: string }) => item.outcome).sort(), ['conflict', 'pending'], JSON.stringify(storeOutcomes));
      assert.notEqual(storeOutcomes[0]?.pid, storeOutcomes[1]?.pid);
      const control = d.store.loadTaskControl(d.identity.taskId);
      assert.ok(control.value?.pendingDecisionId);
      const before = await observation(d, control.value.pendingDecisionId);
      assert.equal(before.control.mode, 'waiting');
      assert.equal(before.events.filter(event => event.type === 'approval-request-created' && event.decisionId !== d.decisionId).length, 1);
      assert.equal(before.resolutions.filter(row => row.decisionId !== d.decisionId).length, 0);
      writeFileSync(checkpoint, JSON.stringify({ decisionId: control.value.pendingDecisionId, priorVersion: before.control.version, before, storeOutcomes }));
      return { ...before, race: storeOutcomes };
    }
    if (vector === 'pending-transaction-fails') {
      const before = await observation(d);
      const original = DurableApprovalStore.prototype.createPendingAndPause;
      let mutationCalls = 0;
      const lockPath = join(d.durable.lockDir, `uc03v02-${d.identity.taskId}.lock`);
      const fault = mock.method(DurableApprovalStore.prototype, 'createPendingAndPause', function (this: DurableApprovalStore, input: unknown) {
        mutationCalls++;
        const lock = openSync(lockPath, 'wx', 0o600);
        try {
          return original.call(this, input);
        } finally {
          closeSync(lock);
          unlinkSync(lockPath);
        }
      });
      try {
        await assert.rejects(patchAdmission(host.assembly, task, d.owners, d.filesystem, request), (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'unavailable');
      } finally {
        fault.mock.restore();
      }
      assert.equal(mutationCalls, 1);
      assert.deepEqual(await observation(d), before);
      writeFileSync(checkpoint, JSON.stringify({ decisionId: d.decisionId, priorVersion: before.control.version, before }));
      return before;
    }
    const pending = await patchAdmission(host.assembly, task, d.owners, d.filesystem, request);
    assert.ok(pending && 'outcome' in pending && pending.outcome === 'pending-approval');
    if (vector === 'decision-transaction-fails') {
      const before = await observation(d, pending.decisionId);
      const view = await d.owners.approvalService.show(d.identity.taskId, pending.decisionId);
      await d.durable.withLock(`uc03v02-${d.identity.taskId}`, async () => {
        await assert.rejects(
          d.owners.approvalService.decide({
            taskId: d.identity.taskId,
            decisionId: pending.decisionId,
            taskVersion: view.control.version,
            requestVersion: view.presentation.requestVersion,
            presentationDigest: view.presentation.presentationDigest,
            decision: 'approve',
            responseKey: 'restart-failed-decision',
          }),
          (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'unavailable',
        );
      });
      assert.deepEqual(await observation(d, pending.decisionId), before);
      writeFileSync(checkpoint, JSON.stringify({ decisionId: pending.decisionId, priorVersion: before.control.version, before }));
      return before;
    }
    const priorVersion = await decide(d, pending.decisionId, 'approve', 'restart-lost-reply');
    // Persist the fixture's retry selector. The parent gets an observation, never the service reply.
    writeFileSync(checkpoint, JSON.stringify({ decisionId: pending.decisionId, priorVersion }));
  }
  const { decisionId, priorVersion, before, storeOutcomes } = JSON.parse(readFileSync(checkpoint, 'utf8')) as { decisionId: string; priorVersion: number; before?: unknown; storeOutcomes?: unknown };
  const observed = await observation(d, decisionId);
  if (vector === 'pending-transaction-fails' || vector === 'decision-transaction-fails' || vector === 'pending-request-race') {
    assert.deepEqual(observed, before, 'failed persistence must preserve the exact owner state across process death');
    assert.equal(observed.control.mode, vector === 'pending-transaction-fails' ? 'runnable' : 'waiting');
    assert.equal(observed.resolutions.filter(row => row.decisionId === decisionId && row.responseKey === 'restart-failed-decision').length, 0);
    assert.deepEqual(observed.journal.claims, []);
    assert.deepEqual(observed.journal.attempts, []);
    assert.equal(await d.filesystem.readTextFile(d.targetPath, 1024), '[tool.example]\n');
    return vector === 'pending-request-race' ? { ...observed, race: storeOutcomes } : observed;
  }
  assert.equal(observed.request.binding.actionKind, 'action');
  assert.equal(observed.control.mode, 'runnable');
  assert.equal(observed.control.version, priorVersion + 1);
  assert.equal(observed.events.filter(row => row.type === 'approval-request-created' && row.decisionId === decisionId).length, 1);
  assert.deepEqual(observed.journal.claims, []);
  assert.deepEqual(observed.journal.attempts, []);
  assert.equal(await d.filesystem.readTextFile(d.targetPath, 1024), '[tool.example]\n');
  const focal = observed.resolutions.filter(row => row.decisionId === decisionId);
  assert.equal(focal.length, 1);
  const resolution = focal[0];
  const event = observed.events.find(row => row.eventId === resolution?.eventId);
  assert.ok(resolution && event);
  assert.equal(resolution.decision, 'approved');
  assert.equal(resolution.responseKey, 'restart-lost-reply');
  if (phase === 'restore') {
    const retry = d.store.resolvePending({
      expectedControlVersion: priorVersion,
      expectedRequestVersion: observed.request.requestVersion,
      trustedOperator: operator,
      trustedResponse: resolution,
      event,
    });
    assert.equal(retry.safe.outcome, 'ok');
    assert.equal(retry.safe.safeReasonCode, 'already-resolved');
    assert.equal(retry.safe.eventRef, event.eventId);
    assert.deepEqual(retry.value, resolution);
    assert.deepEqual(await observation(d, decisionId), observed);
  }
  return observed;
}

async function runHold(root: string, phase: 'commit' | 'restore', mode: 'waiting' | 'rejected', vector: string | undefined) {
  const held = runtime(root, 'uc05-restart-held', phase === 'commit');
  const other = runtime(root, 'uc05-restart-other', phase === 'commit');
  if (phase === 'commit') {
    await seed(other, false);
    await seed(held, true);
    if (mode === 'rejected') {
      await decide(held, held.decisionId, 'reject', 'restart-operator-reject');
    }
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
  const terminalInterruption = vector === 'ctrl-c' || vector === 'terminal-close';
  const operatorInput = vector === 'eof' || vector === 'empty-input' || terminalInterruption;
  if (phase === 'commit' && vector === 'store-timeout') {
    await timeoutOwnerRead(held);
    assert.deepEqual(await observation(held), beforeRead);
  }
  if (phase === 'commit' && operatorInput) {
    if (terminalInterruption) {
      assert.ok(process.stdin.isTTY, 'runtime must have a real terminal');
      writeFileSync(join(root, 'operator-checkpoint.json'), JSON.stringify({ pid: process.pid, observation: beforeRead }));
    }
    const io = stdioOperator();
    let reads = 0;
    try {
      const decide = createOperatorDecisionSource({
        ...io,
        read: async () => {
          reads++;
          const value = await io.read();
          assert.equal(terminalInterruption, false, 'the terminal must interrupt the owned process while it awaits input');
          assert.equal(value, vector === 'empty-input' ? '' : undefined);
          return value;
        },
      });
      assert.equal(await decide('C11', { taskId: held.identity.taskId, console: held.owners.console }), undefined);
      assert.equal(reads, 1, 'the operator must read input after presenting the pending request');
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
    metrics.heldDispatches = heldDispatches;
    if (vector && vector !== 'store-timeout' && !operatorInput) {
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
      metrics.unrelatedDispatches = unrelatedDispatches;
    }
    assert.deepEqual(await observation(held), beforeRead);
  }
  return beforeRead;
}

const [root, phase, mode, vector] = process.argv.slice(2);
assert.ok(root && (phase === 'commit' || phase === 'restore') && (mode === 'waiting' || mode === 'rejected' || mode === 'runnable' || mode === 'plans' || mode === 'claims'));
const observed =
  mode === 'claims'
    ? await (await import(new URL(import.meta.url.endsWith('.js') ? './restart-claims.js' : './restart-claims.ts', import.meta.url).href)).runClaimRestartPhase(root, phase, vector)
    : mode === 'plans'
      ? await (await import(new URL(import.meta.url.endsWith('.js') ? './restart-plans.js' : './restart-plans.ts', import.meta.url).href)).runPlanRestartPhase(root, phase)
      : mode === 'runnable'
        ? await lostCommitReply(root, phase, vector)
        : await runHold(root, phase, mode, vector);
if (phase === 'commit') {
  // Stay alive at the observed commit boundary until the parent terminates the process.
  process.on('disconnect', () => process.exit(1));
  process.channel?.ref();
}
assert.ok(process.send);
process.send({ pid: process.pid, phase, observation: observed, metrics }, error => {
  if (error) throw error;
  if (phase === 'restore') process.disconnect?.();
});
