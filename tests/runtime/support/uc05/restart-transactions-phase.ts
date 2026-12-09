import assert from 'node:assert/strict';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { ApprovalServiceError } from '../../../../src/approvals/service.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import type { HostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createScanFixture } from '../../unit/real-tier-scan-fixtures.ts';
import { runtime, seed, observation, decide, attemptRead, profileVersion, type Runtime, type RuntimeObservation } from './restart-runtime.ts';

type DecisionInput = Parameters<Runtime['owners']['approvalService']['decide']>[0];
type DecisionReceipt = Awaited<ReturnType<Runtime['owners']['approvalService']['decide']>>;
type Registration = Parameters<HostActionContext['register']>[0];
export async function lostCommitReply(
  root: string,
  phase: 'commit' | 'restore',
  vector: string | undefined,
): Promise<RuntimeObservation & { readonly race?: unknown; readonly serviceReceipt?: DecisionReceipt }> {
  let registeredProposal: Registration | undefined;
  const d = runtime(root, 'uc05-restart-lost-reply', phase === 'commit', 'pyproject.toml', '[tool.example]\n', input => {
    registeredProposal = input;
  });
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
    if (vector === 'pending-lock-contention') {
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
    if (vector === 'pending-transaction-fails') {
      const before = await observation(d);
      const eventsPath = join(root, 'state', 'approvals', 'tasks', d.identity.taskId, 'approvals', 'events.json');
      const retainedEvents = `${eventsPath}.before-fault`;
      const original = DurableApprovalStore.prototype.createPendingAndPause;
      let mutationCalls = 0;
      const fault = mock.method(DurableApprovalStore.prototype, 'createPendingAndPause', function (this: DurableApprovalStore, input: unknown) {
        mutationCalls++;
        renameSync(eventsPath, retainedEvents);
        mkdirSync(eventsPath);
        try {
          return original.call(this, input);
        } finally {
          rmdirSync(eventsPath);
          renameSync(retainedEvents, eventsPath);
        }
      });
      try {
        await assert.rejects(patchAdmission(host.assembly, task, d.owners, d.filesystem, request), (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'unavailable');
      } finally {
        fault.mock.restore();
      }
      assert.equal(mutationCalls, 1);
      const stopped = await observation(d);
      assert.equal(stopped.journal.mode, 'paused');
      assert.ok(stopped.journal.holdRef, 'the shared pause must commit before the failed approval write');
      assert.equal(stopped.stateDigest, before.stateDigest);
      assert.deepEqual(stopped.budgets, before.budgets);
      assert.deepEqual(stopped.events, before.events);
      assert.deepEqual(stopped.resolutions, before.resolutions);
      let dispatches = 0;
      await assert.rejects(
        attemptRead(d, () => dispatches++),
        /READ_POLICY_DENIED|READ_CONTROL_NOT_RUNNABLE/u,
      );
      assert.equal(dispatches, 0);
      writeFileSync(checkpoint, JSON.stringify({ decisionId: d.decisionId, priorVersion: stopped.control.version, before: stopped }));
      return stopped;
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
    const view = await d.owners.approvalService.show(d.identity.taskId, pending.decisionId);
    const decisionInput: DecisionInput = {
      taskId: d.identity.taskId,
      decisionId: pending.decisionId,
      taskVersion: view.control.version,
      requestVersion: view.presentation.requestVersion,
      presentationDigest: view.presentation.presentationDigest,
      decision: 'approve',
      responseKey: 'restart-lost-reply',
    };
    assert.ok(registeredProposal, 'retain the actual host proposal before losing its process-local registry');
    const selector = { decisionId: pending.decisionId, priorVersion: view.control.version, decisionInput, registration: registeredProposal };
    writeFileSync(checkpoint, JSON.stringify(selector));
    const committed = Promise.withResolvers<DecisionReceipt>();
    const delivery = Promise.withResolvers<undefined>();
    let acknowledged = false;
    const submit = async () => {
      const receipt = await d.owners.approvalService.decide(decisionInput);
      committed.resolve(receipt);
      await delivery.promise;
      acknowledged = true;
      return receipt;
    };
    void submit().catch(committed.reject);
    const serviceReceipt = await committed.promise;
    assert.equal(serviceReceipt.outcome, 'ok');
    assert.equal(acknowledged, false, 'the caller must not receive the committed service acknowledgement before termination');
    writeFileSync(checkpoint, JSON.stringify({ ...selector, serviceReceipt }));
  }
  const { decisionId, priorVersion, before, storeOutcomes, decisionInput, serviceReceipt, registration } = JSON.parse(readFileSync(checkpoint, 'utf8')) as {
    decisionId: string;
    priorVersion: number;
    before?: unknown;
    storeOutcomes?: unknown;
    decisionInput?: DecisionInput;
    serviceReceipt?: DecisionReceipt;
    registration?: Registration;
  };
  const observed = await observation(d, decisionId);
  if (vector === 'pending-transaction-fails' || vector === 'pending-lock-contention' || vector === 'decision-transaction-fails' || vector === 'pending-request-race') {
    assert.deepEqual(observed, before, 'failed persistence must preserve the exact owner state across process death');
    assert.equal(observed.control.mode, vector === 'pending-transaction-fails' || vector === 'pending-lock-contention' ? 'runnable' : 'waiting');
    if (vector === 'pending-transaction-fails') {
      assert.equal(observed.journal.mode, 'paused');
      assert.ok(observed.journal.holdRef);
      let dispatches = 0;
      await assert.rejects(
        attemptRead(d, () => dispatches++),
        /READ_POLICY_DENIED|READ_CONTROL_NOT_RUNNABLE/u,
      );
      assert.equal(dispatches, 0);
    }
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
  assert.ok(decisionInput && serviceReceipt);
  assert.equal(serviceReceipt.eventRef, event.eventId);
  if (phase === 'restore') {
    assert.ok(registration);
    await (d.owners.contextSource as HostActionContext).register(registration);
    assert.deepEqual(await observation(d, decisionId), observed, 'host proposal registration must not grant authority or mutate durable state');
    const retry = await d.owners.approvalService.decide(decisionInput);
    assert.equal(retry.outcome, 'ok');
    assert.equal(retry.eventRef, event.eventId);
    assert.deepEqual(retry, serviceReceipt);
    assert.deepEqual(await observation(d, decisionId), observed);
    return { ...observed, serviceReceipt: retry };
  }
  return { ...observed, serviceReceipt };
}
