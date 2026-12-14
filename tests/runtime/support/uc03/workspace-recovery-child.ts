/** Controlled public-route process barrier; substrate state persists independently of IPC and handles. */
import assert from 'node:assert/strict';
import { join, basename } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { resolveRealTierAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask, restoreRealTierTask, type RealTierBindingOptions } from '../../../../src/runtime/real-tier-task-binding.ts';
import type { RealTierEnvironment } from '../../../../src/runtime/real-tier-profile.ts';
import { recoverRealTierWorkspaceOwner } from '../../../../src/runtime/real-tier-workspace-owner.ts';
import { createVolumeSpawn, controlledDockerHost } from '../docker-volume-spawn.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { StatePortStore } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { realTierWorkspaceBinding } from '../../../../src/runtime/real-tier-workspace-owner.ts';
import { pinnedHostOf, declareControlledWorkspaceSpawn } from '../../../../src/foundation/docker-workspace-host.ts';
import { freezeWorkspaceAuthority, issueWorkspaceSuccessor } from '../../../../src/persistence/adapters/workspace-operation-authority.ts';
import { computeCanonicalSha256, validateAdmissionV02 } from '../../../../src/contracts/foundation/uc03.ts';
import { DurableStatePortV02 } from '../../../../src/persistence/adapters/state-port-v02.ts';
import {
  createTestProviderRequest,
  createTestProviderAdmissionContextV02,
  createTestProviderAdmissionTrustedContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestExecutorIdentityV02,
} from './state-fixtures.ts';
import { realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';

const [mode, root, envText, optionsText] = process.argv.slice(2);
assert.ok(root && envText && optionsText);
const docker = createVolumeSpawn(join(root, 'controlled-substrate.json'));
const spawn =
  mode === 'attach-host-drift'
    ? declareControlledWorkspaceSpawn(
        async (command, args, limits) => {
          const result = await docker.spawn(command, args, limits);
          return args.includes('info') ? { ...result, stdout: 'changed-daemon-identity\n' } : result;
        },
        { endpoint: 'unix:///run/uc03-controlled-runtime.sock', daemonIdentity: 'controlled-runtime-daemon-01', namespace: 'uc03runtime' },
      )
    : docker.spawn;
const assembly = resolveRealTierAssembly({
  env: JSON.parse(envText) as RealTierEnvironment,
  stateRoot: join(root, 'state'),
  revision: 'a'.repeat(40),
  spawn,
  host: controlledDockerHost(spawn),
  fetch: async () => {
    throw new Error('provider forbidden');
  },
});
assert.equal(assembly.status, 'assembly-ready');
if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
const options = JSON.parse(optionsText) as RealTierBindingOptions;
if (mode === 'initial' || mode === 'pending' || mode === 'initial-attach' || mode === 'initial-terminal' || mode === 'initial-provider-pending' || mode === 'initial-approval-pending') {
  const bound = await bindRealTierTask(assembly, options);
  assert.equal(bound.status, 'task-bound');
  if (bound.status !== 'task-bound') throw new Error('binding unavailable');
  if (mode?.startsWith('initial-')) {
    const approvals = new DurableApprovalStore({
      storageDir: join(root, 'state', 'approvals'),
      durableStore: assembly.owners.store,
      provenance: 'real',
      profile: realTierApprovalProfile(assembly.profile.approvalPolicy.profileVersion, {
        policyId: bound.task.configId,
        policyVersion: bound.task.configVersion,
        configId: bound.task.configId,
        configVersion: bound.task.configVersion,
      }),
    });
    assert.equal(approvals.loadTaskControl(bound.ids.taskId).safe.outcome, 'ok');
    const port = new DurableStatePortV02({ store: assembly.owners.store, taskId: bound.ids.taskId });
    const seed = await port.loadTask(bound.ids.taskId);
    assert.ok(seed);
    const current = await port.transition({ ...seed, stateVersion: seed.stateVersion + 1, node: 'Investigate' }, seed.stateVersion);
    const control = new StatePortStore(assembly.owners.store, bound.ids.taskId).readControlHead(bound.ids.taskId);
    assert.ok(control?.activeAuthorityRef);
    const authority = control.activeAuthorityRef;
    const context = createTestProviderAdmissionContextV02({
      taskId: bound.ids.taskId,
      runId: bound.ids.runId,
      runnableNode: 'Investigate',
      planApplicability: 'pre-plan-diagnostic',
      planBindingDigest: undefined,
      planDecisionRef: undefined,
      diagnosticPurpose: 'bug-investigation',
      taskCriteriaDigest: computeCanonicalSha256(current.acceptanceCriteria),
      expectedTaskStateVersion: current.stateVersion,
      expectedControlVersion: control.controlVersion,
      expectedEpoch: control.epoch,
      providerRequest: createTestProviderRequest({ taskId: bound.ids.taskId, runId: bound.ids.runId, configId: authority.configId, pricingPolicyId: authority.policyId }),
    });
    const identity = {
      ...context.providerIdentity,
      configVersion: authority.configVersion,
      pricingPolicyVersion: authority.policyVersion,
      issuerKeyRef: authority.issuerKeyRef,
      decisionAuthorityGeneration: authority.decisionAuthorityGeneration,
    };
    const receipt = { ...context.providerAdmissionReceipt, configVersion: identity.configVersion, decisionAuthorityGeneration: identity.decisionAuthorityGeneration };
    const admitted = { ...context, providerIdentity: identity, providerAdmissionReceipt: { ...receipt, receiptDigest: computeCanonicalSha256({ ...receipt, receiptDigest: undefined }) } };
    const valid = validateAdmissionV02(admitted, createTestProviderAdmissionTrustedContextV02(admitted));
    assert.equal(valid.ok, true, JSON.stringify(valid));
    const claim = await port.claim(admitted);
    assert.ok(claim.claimId);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: admitted.requestContentDigest }));
    assert.ok(attempt.attemptId);
    if (mode !== 'initial-provider-pending') {
      assert.equal((await port.recordOutcome(createTestProviderOutcomeReceiptV02(claim, attempt, admitted))).outcome, 'settled');
      const settled = await port.loadTask(bound.ids.taskId);
      assert.ok(settled?.budgetLedgers?.some(row => row.consumed > 0));
    }
    if (mode === 'initial-approval-pending') assert.equal(await port.setTaskControl(bound.ids.taskId, 'paused', 'pending-approval-control'), true);
    if (mode === 'initial-terminal') {
      const write = StatePortStore.prototype.writeJson;
      StatePortStore.prototype.writeJson = async function (path, value) {
        if (
          basename(path) === 'workspace-authority.json' &&
          value &&
          typeof value === 'object' &&
          'content' in value &&
          value.content &&
          typeof value.content === 'object' &&
          'pending' in value.content &&
          value.content.pending === null
        ) {
          process.channel?.ref();
          setInterval(() => undefined, 1000);
          process.send?.({ status: 'barrier', pid: process.pid, ids: bound.ids, repositoryRoot: bound.repositoryRoot });
          await new Promise(() => {
            /* Deliberate killed-process barrier; no terminal acknowledgement. */
          });
        }
        return write.call(this, path, value);
      };
    }
    if (mode !== 'initial-provider-pending' && mode !== 'initial-approval-pending') await bound.ports.repositoryPort.readFile('calc.py');
  }
  if (mode === 'pending') {
    await assert.rejects(
      assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-patch', undefined, async () => {
        await assembly.workspaceManager.acquireWriteLease(bound.ids.workspaceId);
      }),
      /WORKSPACE_EFFECT_UNRESOLVED/u,
    );
  }
  process.send?.({ status: 'barrier', pid: process.pid, ids: bound.ids, repositoryRoot: bound.repositoryRoot });
} else if (mode?.startsWith('attach')) {
  const restored = await restoreRealTierTask(assembly, options);
  if (mode === 'attach') assert.equal(restored.status, 'host-restored');
  const selectedTask = await assembly.owners.components.statePort.loadTask((JSON.parse(readFileSync(join(root, 'case.json'), 'utf8')) as { task: { taskId: string } }).task.taskId);
  assert.ok(selectedTask);
  const restoredIds = { taskId: selectedTask.taskId, runId: selectedTask.runId, workspaceId: selectedTask.workspaceId };
  if (mode === 'attach-state-only') {
    const host = await assembly.workspaceHost(assembly.owners.store);
    assert.ok(!('status' in host));
    if ('status' in host) throw new Error('host unavailable');
    const pinned = pinnedHostOf(host);
    assert.ok(pinned);
    const binding = await realTierWorkspaceBinding(assembly, restoredIds, pinned);
    assert.equal((await freezeWorkspaceAuthority(assembly.owners.store, binding)).status, 'committed');
    assert.equal((await issueWorkspaceSuccessor(assembly.owners.store, binding, { expected: 1, evidenceDigest: computeCanonicalSha256('state only') })).status, 'committed');
  }
  const binding = await bindRealTierTask(assembly, options);
  if (mode !== 'attach') {
    assert.equal(binding.status, 'unavailable', binding.status === 'unavailable' ? binding.reasonCode : binding.status);
    const bytes = () => {
      const files: Record<string, string> = {};
      const visit = (path: string) => {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          if (entry.name === 'locks') continue;
          const child = join(path, entry.name);
          if (entry.isDirectory()) visit(child);
          else files[child] = computeCanonicalSha256(readFileSync(child).toString('base64'));
        }
      };
      visit(join(root, 'state'));
      return files;
    };
    const before = bytes();
    const calls = docker.calls.length;
    assert.equal((await bindRealTierTask(assembly, options)).status, 'unavailable');
    assert.deepEqual(bytes(), before);
    assert.equal(docker.calls.length, calls);
    assert.ok(!docker.calls.some(call => call.args.includes('volume') && call.args.includes('create')));
    assert.ok(!docker.calls.some(call => call.options.stdin !== undefined));
    process.send?.({ status: 'held', pid: process.pid, ids: restoredIds, calls });
  } else {
    assert.equal(binding.status, 'task-bound', binding.status === 'unavailable' ? binding.reasonCode : binding.status);
    if (binding.status !== 'task-bound') throw new Error('attachment unavailable');
    const read = await binding.ports.repositoryPort.readFile('calc.py');
    assert.equal(read.boundedExcerpt, 'value = 1\n');
    assert.ok(!docker.calls.some(call => call.args[0] === 'volume' && call.args[1] === 'create'));
    assert.ok(!docker.calls.some(call => call.options.stdin !== undefined));
    assert.equal((await bindRealTierTask(assembly, options)).status, 'task-bound');
    process.send?.({ status: 'attached', pid: process.pid, ids: binding.ids, repositoryRoot: binding.repositoryRoot, generation: assembly.executor.getFencingGeneration() });
  }
} else {
  const restored = await restoreRealTierTask(assembly, options);
  assert.equal(restored.status, 'host-restored');
  if (restored.status !== 'host-restored') throw new Error('host facts unavailable');
  await assert.rejects(recoverRealTierWorkspaceOwner(assembly, restored.ids), /WORKSPACE_OWNER_REQUIRED/u);
  const binding = await bindRealTierTask(assembly, options);
  assert.deepEqual(binding, { status: 'unavailable', reasonCode: 'workspace-reattachment-required', path: '$' });
  assert.equal(docker.calls.length, 0);
  process.send?.({ status: 'held', pid: process.pid, ids: restored.ids, repositoryRoot: restored.repositoryRoot });
}
process.channel?.ref();
setInterval(() => undefined, 1000);
