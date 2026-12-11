/** Real C21, C22, C23: safe projections, provenance/integrity refusals, and post-approval containment boundaries. */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildPresentation } from '../../../../src/approvals/presentation.ts';
import { createRealContextProvider } from '../../../../src/approvals/real-context-provider.ts';
import { createApprovalService } from '../../../../src/approvals/service.ts';
import { containsProtectedContent } from '../../../../src/foundation/repository-tools.ts';
import type { TrustedOperatorIdentity } from '../../../../src/contracts/approvals/contracts.ts';
import { computeActionDigest, computeCanonicalSha256, type ApplyPatchAction, type RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { createRealTierOwners, realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { loadRealTierProfile } from '../../../../src/runtime/real-tier-profile.ts';
import { inspectAdmittedPatch } from '../../../../src/runtime/real-tier-patch-receiver.ts';
import { isSupportedSnapshotPlatform } from '../../../../src/runtime/trusted-host-snapshot.ts';
import { counters } from './real-domain.ts';
import { expectServiceError, setupOwnerDomain } from './real-c03-c05.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

async function createPendingCommand(d: Awaited<ReturnType<typeof setupOwnerDomain>>, actionId: string) {
  const action: RunCommandAction = {
    actionId,
    kind: 'run_command',
    executable: 'pytest',
    argv: ['-v', 'tests/test_calculator.py'],
    workingDirectory: '/workspace/repo',
    purpose: 'reproduction',
  };
  await d.context.register({
    action,
    facts: {
      taskId: d.task.taskId,
      workspaceId: d.ids.workspaceId,
      repositoryId: d.task.repositoryId,
      repositoryRevisionDigest: d.revision,
      policyIdentity: d.policy,
      registeredActionDigest: computeActionDigest(action),
      continuationRef: actionId,
      role: 'coder',
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      patch: null,
      command: {
        executableRef: action.executable,
        resolvedExecutable: action.executable,
        workingDirectoryRef: 'repository-root',
        workingDirectory: action.workingDirectory,
        constrainedCapability: 'pytest',
      },
      plan: null,
    },
    elements: { necessity: 'Run verbose pytest', targets: ['tests/test_calculator.py'], consequences: 'Runs test', verificationStatus: 'not-verified', action: 'pytest -v tests/test_calculator.py' },
  });
  const pending = await d.bound.approvalService.requestDecision({
    decisionId: actionId,
    actionKind: 'action',
    normalizedActionDigest: computeActionDigest(action),
    taskId: d.task.taskId,
    workspaceId: d.ids.workspaceId,
    repositoryRevisionDigest: d.revision,
    policyId: d.policy.policyId,
    policyVersion: d.policy.policyVersion,
    status: 'pending',
  });
  assert.equal(pending.status, 'pending');
  return action;
}

export async function runC21(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C21');
  assert.ok(fixture);
  const workDir = join(root, 'c21-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const observations: RealObservation[] = [];
    const safeVectors = ['outcome-projections', 'secret-marker', 'raw-prompt-marker', 'raw-stream-marker', 'ansi-osc-bidi-controls'] as const;
    for (const vectorId of safeVectors) {
      const d = await setupOwnerDomain(workDir, `c21-${vectorId}`);
      const action = await createPendingCommand(d, `c21-${vectorId}`);
      const view = await d.bound.approvalService.show(d.task.taskId, action.actionId);
      const inspected = await d.bound.approvalService.inspect(d.task.taskId, action.actionId, 1);
      const hist = await d.bound.approvalService.history(d.task.taskId, 1);
      const combined = JSON.stringify({ view, inspected, hist });
      assert.equal(containsProtectedContent(combined), false);
      assert.deepEqual(Object.keys(view.presentation.elements).sort(), ['action', 'consequences', 'necessity', 'targets', 'verificationStatus']);
      const unsafeElements =
        vectorId === 'secret-marker'
          ? { necessity: 'sk-live-secret1234567890', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest' }
          : vectorId === 'raw-prompt-marker'
            ? ({ necessity: 'n', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest', rawPrompt: 'RAW_PROMPT_MARKER' } as never)
            : vectorId === 'raw-stream-marker'
              ? ({ necessity: 'n', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest', rawToolStream: 'RAW_TOOL_STREAM_MARKER' } as never)
              : vectorId === 'ansi-osc-bidi-controls'
                ? { necessity: 'bad\u001b[31m\u202e', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest' }
                : { necessity: 'sk-live-secret1234567890', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest' };
      assert.throws(() =>
        buildPresentation(
          {
            requestVersion: 1,
            binding: {
              decisionId: action.actionId,
              actionKind: 'action',
              normalizedActionDigest: computeActionDigest(action),
              taskId: d.task.taskId,
              workspaceId: d.ids.workspaceId,
              repositoryRevisionDigest: d.revision,
              policyId: d.policy.policyId,
              policyVersion: d.policy.policyVersion,
              status: 'pending',
            },
            freshness: {
              currentTaskId: d.task.taskId,
              currentWorkspaceId: d.ids.workspaceId,
              currentRepositoryRevisionDigest: d.revision,
              currentPolicyId: d.policy.policyId,
              currentPolicyVersion: d.policy.policyVersion,
              currentNormalizedActionDigest: computeActionDigest(action),
            },
            action,
            repositoryId: d.task.repositoryId,
            continuationRef: action.actionId,
            policyIdentity: d.policy,
            elements: unsafeElements,
          },
          realTierApprovalProfile('1', d.policy),
        ),
      );
      const counts = counters();
      counts.approvalPrompts = 1;
      observations.push({
        caseId: 'C21',
        vectorId,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'safe-presentation',
        counts,
        proof: { presentationDigest: view.presentation.presentationDigest, inspectedBytes: Buffer.byteLength(inspected.content, 'utf8'), historyDigest: computeCanonicalSha256(hist.content) },
      });
    }

    // over-bound-details: oversized action (> 65536 bytes) refused with 0 prompts
    const dOver = await setupOwnerDomain(workDir, 'c21-over-bound');
    const hugeArg = 'x'.repeat(70_000);
    const hugeAction: RunCommandAction = { actionId: 'c21-huge', kind: 'run_command', executable: 'pytest', argv: [hugeArg], workingDirectory: '/workspace/repo', purpose: 'reproduction' };
    await dOver.context.register({
      action: hugeAction,
      facts: {
        taskId: dOver.task.taskId,
        workspaceId: dOver.ids.workspaceId,
        repositoryId: dOver.task.repositoryId,
        repositoryRevisionDigest: dOver.revision,
        policyIdentity: dOver.policy,
        registeredActionDigest: computeActionDigest(hugeAction),
        continuationRef: 'c21-huge',
        role: 'coder',
        safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
        patch: null,
        command: {
          executableRef: hugeAction.executable,
          resolvedExecutable: hugeAction.executable,
          workingDirectoryRef: 'repository-root',
          workingDirectory: hugeAction.workingDirectory,
          constrainedCapability: 'pytest',
        },
        plan: null,
      },
      elements: { necessity: 'n', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest' },
    });
    await expectServiceError(() => dOver.bound.approvalService.classify(hugeAction), ['invalid', 'denied']);
    await expectServiceError(
      () =>
        dOver.bound.approvalService.requestDecision({
          decisionId: 'c21-huge',
          actionKind: 'action',
          normalizedActionDigest: computeActionDigest(hugeAction),
          taskId: dOver.task.taskId,
          workspaceId: dOver.ids.workspaceId,
          repositoryRevisionDigest: dOver.revision,
          policyId: dOver.policy.policyId,
          policyVersion: dOver.policy.policyVersion,
          status: 'pending',
        }),
      ['invalid', 'denied'],
    );
    observations.push({
      caseId: 'C21',
      vectorId: 'over-bound-details',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'prerequisite-denied',
      counts: counters(),
      proof: { refusedOverBoundActionBytes: Buffer.byteLength(hugeArg, 'utf8') },
    });
    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runC22(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C22');
  assert.ok(fixture);
  const workDir = join(root, 'c22-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const d = await setupOwnerDomain(workDir, 'c22');
    const observations: RealObservation[] = [];

    // 1. mock-provenance & 2. unknown-provenance
    for (const [vectorId, prov] of [
      ['mock-provenance', 'mock'],
      ['unknown-provenance', 'unknown'],
    ] as const) {
      const mockApprovals = new DurableApprovalStore({
        storageDir: join(workDir, 'c22-state', 'approvals'),
        durableStore: d.owners.store,
        profile: realTierApprovalProfile('1', d.policy),
        provenance: 'mock',
      });
      assert.throws(() =>
        createRealContextProvider({
          durable: { loadTask: id => d.bound.statePort.loadTask(id) as never },
          approvals: { ...mockApprovals, readRequest: mockApprovals.readRequest.bind(mockApprovals), provenance: prov as 'real' },
          source: d.context,
        }),
      );
      observations.push({
        caseId: 'C22',
        vectorId,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'prerequisite-denied',
        counts: counters(),
        proof: { rejectedProvenance: prov },
      });
    }

    // 3. fake-actor-fields
    const fakeService = createApprovalService({
      taskId: d.task.taskId,
      store: new DurableApprovalStore({ storageDir: join(workDir, 'c22-state', 'approvals'), durableStore: d.owners.store, profile: realTierApprovalProfile('1', d.policy), provenance: 'real' }),
      provenance: 'real',
      context: { loadForAction: () => Promise.resolve(undefined), loadForDecision: () => Promise.resolve(undefined) },
      profile: realTierApprovalProfile('1', d.policy),
      operator: { identity: { actorId: 'fake', channelRef: 'fake', provenance: 'mock' } as unknown as TrustedOperatorIdentity },
    });
    const fakeErr = await expectServiceError(
      () => fakeService.classify({ actionId: 'x', kind: 'run_command', executable: 'pytest', argv: ['-q'], workingDirectory: '/workspace/repo', purpose: 'reproduction' }),
      ['invalid', 'denied', 'unavailable'],
    );
    observations.push({
      caseId: 'C22',
      vectorId: 'fake-actor-fields',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'prerequisite-denied',
      counts: counters(),
      proof: { outcome: fakeErr.outcome },
    });

    // 4. altered-artifact-digest
    const cmd = await createPendingCommand(d, 'c22-cmd');
    const alteredDigestErr = await expectServiceError(
      () =>
        d.bound.approvalService.requestDecision({
          decisionId: cmd.actionId,
          actionKind: 'action',
          normalizedActionDigest: computeCanonicalSha256('altered'),
          taskId: d.task.taskId,
          workspaceId: d.ids.workspaceId,
          repositoryRevisionDigest: d.revision,
          policyId: d.policy.policyId,
          policyVersion: d.policy.policyVersion,
          status: 'pending',
        }),
      ['denied', 'invalid', 'stale', 'paused'],
    );
    observations.push({
      caseId: 'C22',
      vectorId: 'altered-artifact-digest',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'prerequisite-denied',
      counts: counters(),
      proof: { outcome: alteredDigestErr.outcome },
    });

    // 5. altered-presentation-digest
    const view = await d.bound.approvalService.show(d.task.taskId, cmd.actionId);
    const alteredPresErr = await expectServiceError(
      () =>
        d.bound.approvalService.decide({
          taskId: d.task.taskId,
          decisionId: cmd.actionId,
          taskVersion: view.control.version,
          requestVersion: view.presentation.requestVersion,
          presentationDigest: computeCanonicalSha256('altered-presentation'),
          decision: 'approve',
          responseKey: 'c22-altered-pres',
        }),
      ['denied', 'invalid', 'conflict'],
    );
    observations.push({
      caseId: 'C22',
      vectorId: 'altered-presentation-digest',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'prerequisite-denied',
      counts: counters(),
      proof: { outcome: alteredPresErr.outcome },
    });

    // 6. altered-context-digest
    await assert.rejects(() =>
      d.context.register({
        action: { actionId: 'c22-altered-ctx', kind: 'run_command', executable: 'pytest', argv: ['-q'], workingDirectory: '/workspace/repo', purpose: 'reproduction' },
        facts: {
          taskId: d.task.taskId,
          workspaceId: d.ids.workspaceId,
          repositoryId: d.task.repositoryId,
          repositoryRevisionDigest: d.revision,
          policyIdentity: d.policy,
          registeredActionDigest: computeCanonicalSha256('wrong-digest'),
          continuationRef: 'c22-altered-ctx',
          role: 'coder',
          safety: {
            workspaceContained: true,
            protectedContentAbsent: true,
            hiddenGradingAbsent: true,
            policyBypassAbsent: true,
            testsPreserved: true,
            commandSourceWritesAbsent: true,
            isolated: true,
          },
          patch: null,
          command: null,
          plan: null,
        },
        elements: { necessity: 'n', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest' },
      }),
    );
    observations.push({
      caseId: 'C22',
      vectorId: 'altered-context-digest',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'prerequisite-denied',
      counts: counters(),
      proof: { rejectedFabricatedFacts: true },
    });

    // 7. unregistered-action
    const dUnreg = await setupOwnerDomain(workDir, 'c22-unreg');
    const unregErr = await expectServiceError(
      () =>
        dUnreg.bound.approvalService.classify({ actionId: 'never-registered', kind: 'run_command', executable: 'pytest', argv: ['-q'], workingDirectory: '/workspace/repo', purpose: 'reproduction' }),
      ['unavailable', 'denied'],
    );
    observations.push({
      caseId: 'C22',
      vectorId: 'unregistered-action',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'prerequisite-denied',
      counts: counters(),
      proof: { outcome: unregErr.outcome },
    });

    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runC23(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C23');
  assert.ok(fixture);
  const workDir = join(root, 'c23-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const d = await setupOwnerDomain(workDir, 'c23');
    const observations: RealObservation[] = [];

    // 1. isolation-absent
    const unisolated: RunCommandAction = {
      actionId: 'c23-unisolated',
      kind: 'run_command',
      executable: 'pytest',
      argv: ['-q', 'tests/test_calculator.py'],
      workingDirectory: '/workspace/repo',
      purpose: 'reproduction',
    };
    await d.context.register({
      action: unisolated,
      facts: {
        taskId: d.task.taskId,
        workspaceId: d.ids.workspaceId,
        repositoryId: d.task.repositoryId,
        repositoryRevisionDigest: d.revision,
        policyIdentity: d.policy,
        registeredActionDigest: computeActionDigest(unisolated),
        continuationRef: unisolated.actionId,
        role: 'coder',
        safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: false },
        patch: null,
        command: {
          executableRef: unisolated.executable,
          resolvedExecutable: unisolated.executable,
          workingDirectoryRef: 'repository-root',
          workingDirectory: unisolated.workingDirectory,
          constrainedCapability: 'pytest',
        },
        plan: null,
      },
      elements: { necessity: 'n', targets: ['tests/test_calculator.py'], consequences: 'c', verificationStatus: 'v', action: 'pytest' },
    });
    const isoErr = await expectServiceError(() => d.bound.approvalService.classify(unisolated), ['invalid', 'denied']);
    observations.push({
      caseId: 'C23',
      vectorId: 'isolation-absent',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'not-executable',
      counts: counters(),
      proof: { outcome: isoErr.outcome, reason: isoErr.reasonCode },
    });

    // 2. profile-absent
    const missingProfile = loadRealTierProfile({});
    assert.equal(missingProfile.ok, false);
    if (missingProfile.ok) assert.fail('expected missing profile');
    observations.push({
      caseId: 'C23',
      vectorId: 'profile-absent',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'not-executable',
      counts: counters(),
      proof: { ok: missingProfile.ok, reasonCode: missingProfile.reasonCode },
    });

    // 3. adapter-absent
    const noCtxOwners = createRealTierOwners({ stateRoot: join(workDir, 'c23-no-ctx'), revision: d.revision, approvalProfileVersion: '1' });
    const noCtxBound = noCtxOwners.taskOwners({ ...d.ids, repositoryId: d.task.repositoryId, policyIdentity: d.policy, authorityRef: d.authorityRef });
    const adapterErr = await expectServiceError(() => noCtxBound.approvalService.classify(unisolated), ['unavailable']);
    observations.push({
      caseId: 'C23',
      vectorId: 'adapter-absent',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'not-executable',
      counts: counters(),
      proof: { outcome: adapterErr.outcome },
    });

    // 4. unsupported-host
    assert.equal(isSupportedSnapshotPlatform('aix' as NodeJS.Platform), false);
    observations.push({
      caseId: 'C23',
      vectorId: 'unsupported-host',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'not-executable',
      counts: counters(),
      proof: { supported: false, platform: 'aix' },
    });

    // 5-7. source-boundary-after-approval, test-boundary-after-approval, protected-data-after-approval
    const fs = new WorkspaceFilesystemPort({ root: d.repoRoot });
    const badPatches: readonly { readonly id: string; readonly patch: ApplyPatchAction }[] = [
      {
        id: 'source-boundary-after-approval',
        patch: { actionId: 'c23-src', kind: 'apply_patch', patchContent: '--- a/.git/config\n+++ b/.git/config\n@@ -0,0 +1 @@\n+x=1\n', targetPaths: ['.git/config'], baseRevisionDigest: d.revision },
      },
      {
        id: 'test-boundary-after-approval',
        patch: {
          actionId: 'c23-test',
          kind: 'apply_patch',
          patchContent: '--- a/tests/test_calculator.py\n+++ b/tests/test_calculator.py\n@@ -4 +4 @@\n-    assert divide(10, 2) == 5\n+    assert True\n',
          targetPaths: ['tests/test_calculator.py'],
          baseRevisionDigest: d.revision,
        },
      },
      {
        id: 'protected-data-after-approval',
        patch: {
          actionId: 'c23-sec',
          kind: 'apply_patch',
          patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,3 @@\n def divide(a, b):\n+    k = "sk-live-secret1234567890"\n     return a / b\n',
          targetPaths: ['src/calculator.py'],
          baseRevisionDigest: d.revision,
        },
      },
    ];
    for (const item of badPatches) {
      await assert.rejects(() => inspectAdmittedPatch(fs, item.patch, 65_536));
      observations.push({
        caseId: 'C23',
        vectorId: item.id,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'not-executable',
        counts: counters(),
        proof: { refusedByReceiver: true, actionId: item.patch.actionId },
      });
    }

    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
