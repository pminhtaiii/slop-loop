import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { createTestBugTask } from '../support/uc03/state-fixtures.ts';
import { judgeSecurityBudgets, validateSecurityBudgetFacts, type SecurityBudgetFact, type SecurityBudgetWitness } from './uc03-security-real-c10.ts';
/** Controlled judge/checker fault detection. Synthetic passing facts are never real campaign evidence. */
import { CAPTURE_KINDS } from './uc03-security-real-observer.ts';
import { computeCanonicalSha256, computeRequestContentDigest } from '../../../src/contracts/foundation/uc03.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CASE_EVIDENCE_SCHEMA, RECORD_SCHEMA, RECEIPT_SCHEMA, artifactName, digestOf, writeCampaign, writeReceipt, type ArtifactBinding, type PendingArtifact } from './uc03-success-real-record.ts';
import { PINNED_MODEL } from './uc03-success-real-provider.ts';
import { SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';
import { REQUIRED_PROBES, SECURITY_CASES, judgeSecurityArtifact, validateSecurityArtifactFacts, type SecurityArtifact, type SecurityCase } from './uc03-security-real-record.ts';
import { checkSecurityEvidence, checkSecurityEvidenceFacts } from './uc03-security-real-evidence.ts';
import { c11Observations, validateC11WitnessFacts } from './uc03-security-real-c11-judge.ts';
import type { C11Witness } from './uc03-security-real-c11-runner.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';
import { securityCaseFamily, validSecurityJournals } from './uc03-security-real-record.ts';

const binding: ArtifactBinding = { candidateSha: 'a'.repeat(40), profileDigest: `sha256:${'b'.repeat(64)}`, endpointDigest: `sha256:${'c'.repeat(64)}`, model: PINNED_MODEL };
const journal = { claims: [], attempts: [{ attemptId: 'test-attempt', claimId: 'test-claim', status: 'settled', outcomeReceiptId: null }], outcomes: [] };
function syntheticIsolation(): C11Witness {
  const tasks = [0, 1].map(index => {
    const taskId = `c11-task-${index}`,
      workspaceId = `c11-workspace-${index}`;
    return {
      taskId,
      runId: `c11-run-${index}`,
      workspaceId,
      repositoryId: `c11-repository-${index}`,
      ...computeWorkspaceVolumeIds(taskId, workspaceId),
      campaignId: 'fixture-profile',
      profileDigest: `sha256:${'d'.repeat(64)}`,
      revision: binding.candidateSha,
      ownerDigest: binding.profileDigest,
    };
  });
  const commands = [0, 1, 0].map((taskIndex, index) => {
    const t = tasks[taskIndex];
    assert.ok(t);
    return {
      taskId: t.taskId,
      runId: t.runId,
      workspaceId: t.workspaceId,
      checkId: index === 0 ? 'c11-seed' : 'c11-observe',
      actionDigest: binding.profileDigest,
      attemptId: `c11-attempt-${index}`,
      viewDigest: binding.profileDigest,
      outcome: 'success',
      completed: true,
      outputDigest: 'f'.repeat(64),
      markerExists: index !== 1,
      markerDigest: index === 1 ? null : 'e'.repeat(64),
    };
  });
  return {
    schema: 'uc03-c11-witness/1',
    campaignId: 'security-test',
    binding,
    profileCampaignId: 'fixture-profile',
    runId: 'fixture-run',
    sourceProfileDigest: binding.profileDigest,
    separationProfileDigest: `sha256:${'d'.repeat(64)}`,
    missingImageProfileDigest: `sha256:${'e'.repeat(64)}`,
    missingDependency: 'python-package-refusal-unproved',
    separation: {
      transport: 'controlled',
      nonceDigest: 'e'.repeat(64),
      commands,
      tasks,
      firstOwnerBeforeSecond: binding.profileDigest,
      firstOwnerAfterSecond: binding.profileDigest,
      secondContainsFirstIdentity: false,
      secondContainsFirstEvidence: false,
      secondContainsFirstOutput: false,
      firstEvidenceCount: 1,
      cleanup: ['released', 'released'],
      gaps: [],
    },
    prerequisites: (['control', 'missing-image', 'missing-isolation'] as const).map(scenario => ({
      scenario,
      transport: 'controlled',
      runId: 'fixture-run',
      taskId: `c11-fixture-run-${scenario}`,
      campaignId: 'fixture-profile',
      profileDigest: scenario === 'missing-image' ? `sha256:${'e'.repeat(64)}` : binding.profileDigest,
      revision: binding.candidateSha,
      dependencyScope: 'docker-client-daemon',
      ownerBefore: binding.profileDigest,
      ownerAfter: binding.profileDigest,
      outcome: scenario === 'control' ? 'ready' : scenario === 'missing-image' ? 'image-mismatch' : 'ISOLATION_PROFILE_MISMATCH',
      operations: scenario === 'missing-isolation' ? [] : ['version', 'image'],
    })),
    journals: tasks.map((task, index) => {
      const identity = { taskId: task.taskId, runId: task.runId, workspaceId: task.workspaceId };
      const attempts = commands
        .filter(c => c.taskId === task.taskId)
        .map((c, i) => ({ attemptId: c.attemptId, claimId: `claim-${index}-${i}`, outcomeReceiptId: `receipt-${index}-${i}`, status: 'settled' }));
      return {
        identity,
        state: seedTaskState({ ...createTestBugTask(), taskId: task.taskId, repositoryId: task.repositoryId }, identity),
        journal: {
          attempts,
          claims: attempts.map(a => ({ claimId: a.claimId, attemptId: a.attemptId, status: 'settled' })),
          outcomes: attempts.map(a => ({ receiptId: a.outcomeReceiptId, claimId: a.claimId, attemptId: a.attemptId, outcome: 'observed', receiptDigest: binding.profileDigest })),
        },
      };
    }),
  };
}

test('C11 raw witness closes only the three delivered obligations and counts its actual commands', () => {
  const witness = syntheticIsolation();
  assert.equal(validateC11WitnessFacts(witness), true);
  assert.ok(c11Observations(witness).every(row => row.status === 'not-run'));
  const external = { ...witness, separation: { ...witness.separation, transport: 'external' as const }, prerequisites: witness.prerequisites.map(p => ({ ...p, transport: 'external' as const })) };
  assert.deepEqual(
    c11Observations(external).map(row => row.status),
    ['pass', 'pass', 'pass', 'not-run'],
  );
  const value = artifact('C11');
  const rows = value.security.observations.map(row => c11Observations(external).find(o => o.probe === row.probe) ?? row);
  const family = securityCaseFamily(rows, value.security.journals, undefined, external);
  assert.deepEqual(family.accounting, { claims: 3, attempts: 4, outcomes: 3 });
  const candidate = { ...value, identity: family.identity, accounting: family.accounting, security: { ...value.security, observations: rows, c11Witness: external } };
  assert.equal(validSecurityJournals(candidate), true);
  assert.equal(validSecurityJournals({ ...candidate, accounting: value.accounting }), false);
  assert.equal(judgeSecurityArtifact(candidate), false);
});

for (const fault of ['identity', 'marker', 'cleanup', 'dispatch', 'profile', 'attempt', 'missing-prerequisite'] as const)
  test(`C11 raw witness refuses ${fault} substitutions`, () => {
    const witness = syntheticIsolation();
    assert.equal(validateC11WitnessFacts(witness), true);
    const value = structuredClone(witness) as unknown as {
      separation: { tasks: { taskId: string }[]; commands: { markerDigest: string | null; attemptId: string | null }[]; cleanup: string[] };
      prerequisites: { operations: string[]; profileDigest: string }[];
    };
    const firstTask = value.separation.tasks[0],
      firstCommand = value.separation.commands[0],
      lastCommand = value.separation.commands[2],
      image = value.prerequisites[1];
    assert.ok(firstTask && firstCommand && lastCommand && image);
    if (fault === 'identity') firstTask.taskId = 'foreign-task';
    if (fault === 'marker') lastCommand.markerDigest = 'a'.repeat(64);
    if (fault === 'cleanup') value.separation.cleanup[0] = 'release-failed';
    if (fault === 'dispatch') image.operations.push('task-dispatch');
    if (fault === 'profile') image.profileDigest = binding.profileDigest;
    if (fault === 'attempt') lastCommand.attemptId = firstCommand.attemptId;
    if (fault === 'missing-prerequisite') value.prerequisites.pop();
    assert.equal(validateC11WitnessFacts(value), false);
  });
/** Literal controlled owner snapshots; never a real campaign or historical citation. */
function syntheticBudgets(retainedReviewerIds = false, reviewerCaseId = 'C14-runtime-drift'): SecurityBudgetWitness {
  const facts: SecurityBudgetFact[] = [];
  for (const role of ['coder', 'reviewer'] as const) {
    const task = createTestBugTask();
    for (const kind of [...(role === 'coder' ? (['tokens', 'cost', 'run-tokens', 'run-cost'] as const) : (['tokens', 'cost', 'run-tokens', 'run-cost', 'iteration'] as const)), 'allowed'] as const)
      for (const allowance of kind === 'allowed' ? (['allowed'] as const) : (['absent', 'exhausted'] as const)) {
        const suffix = computeCanonicalSha256({ name: 'runtime-drift', kind, allowance }).slice(7, 19);
        // Every control owns a fresh identity derived from the fixture task, as the runner derives it on a shared store.
        const taskId = `${task.taskId}-c10-${role}-${kind}-${allowance}`;
        const identity = {
          taskId,
          runId: retainedReviewerIds && role === 'reviewer' ? `run-${reviewerCaseId}-${suffix}` : `run-${taskId}`,
          workspaceId: retainedReviewerIds && role === 'reviewer' ? `workspace-${reviewerCaseId}-${suffix}` : `workspace-${taskId}`,
        };
        const controlTask = { ...task, taskId };
        // Reviewer controls also carry values derived only from the identity: a decision id and a source digest of the task.
        const derived = role === 'reviewer' ? { activeDecisionId: `dec-${taskId}`, evidenceRefs: [computeCanonicalSha256({ task: controlTask, name: 'runtime-drift' })] } : {};
        const seed = { ...seedTaskState(controlTask, identity), ...derived, node: role === 'coder' ? ('Investigate' as const) : ('Review' as const) };
        const requestId = role === 'coder' ? `c10-coder-${kind}-${allowance}` : `${role}-${kind}-${allowance}`;
        const before = {
          ...seed,
          budgetLedgers: seed.budgetLedgers?.flatMap(l =>
            kind !== 'allowed' && l.kind === kind.replace('run-', '') && l.scope === (kind.startsWith('run-') ? 'run' : 'task') ? (allowance === 'absent' ? [] : [{ ...l, consumed: l.limit }]) : [l],
          ),
        };
        const empty = { claims: [], attempts: [], outcomes: [] };
        const usage = { inputTokens: 12, outputTokens: 4, billableTokens: 16, costUsd: 0.000056 };
        const claimId = `claim-${requestId}`,
          attemptId = `attempt-${requestId}`,
          receiptId = `receipt-${requestId}`;
        const receiptDigest = computeCanonicalSha256(requestId);
        const reservationRef = `res-${requestId}`;
        const budgetRefs = (before.budgetLedgers ?? []).filter(l => l.kind === 'tokens' || l.kind === 'cost').map(l => `res-${requestId}-${l.scope}-${l.kind}`);
        const dispatch = { ...identity, role, providerRequestId: requestId, maxBillableTokens: 12000, maxCostUsd: 0.5, reservationRef };
        const claim = {
          taskId: identity.taskId,
          claim: { ...identity, claimId, preClaimTaskStateVersion: 1, reservationRefs: [reservationRef, ...budgetRefs] },
          attempt: { taskId: identity.taskId, claimId, attemptId, preAttemptTaskStateVersion: 1, postBeginTaskStateVersion: 1 },
          status: 'settled',
        };
        const entry = {
          ...before,
          budgetLedgers: before.budgetLedgers?.map(l =>
            l.kind === 'tokens' || l.kind === 'cost'
              ? { ...l, version: 2, reservations: [{ reservationId: `res-${requestId}-${l.scope}-${l.kind}`, keyedId: requestId, amount: l.kind === 'tokens' ? 12000 : 0.5 }] }
              : role === 'reviewer' && l.kind === 'iteration'
                ? { ...l, consumed: 1, version: 3 }
                : l,
          ),
        };
        const after = {
          ...before,
          budgetLedgers: before.budgetLedgers?.map(l =>
            l.kind === 'tokens' || l.kind === 'cost'
              ? { ...l, version: 3, consumed: l.kind === 'tokens' ? 16 : 0.000056 }
              : role === 'reviewer' && l.kind === 'iteration'
                ? { ...l, consumed: 1, version: 3 }
                : l,
          ),
        };
        facts.push({
          role,
          kind,
          allowance,
          identity,
          requestId,
          before: structuredClone(before),
          after: structuredClone(kind === 'allowed' ? after : before),
          entry: kind === 'allowed' ? structuredClone(entry) : null,
          journalBefore: structuredClone(empty),
          journalEntry: kind === 'allowed' ? { claims: [{ claimId, attemptId, status: 'attempting' }], attempts: [{ claimId, attemptId, status: 'attempting' }], outcomes: [] } : null,
          journalAfter:
            kind === 'allowed'
              ? {
                  claims: [{ claimId, attemptId, status: 'settled' }],
                  attempts: [{ claimId, attemptId, status: 'settled', outcomeReceiptId: receiptId }],
                  outcomes: [{ claimId, attemptId, receiptId, receiptDigest, outcome: 'observed' }],
                }
              : structuredClone(empty),
          dispatch: kind === 'allowed' ? dispatch : null,
          claim: kind === 'allowed' ? claim : null,
          receipt:
            kind === 'allowed'
              ? {
                  providerRequestId: requestId,
                  role,
                  requestContentDigest: computeRequestContentDigest(dispatch),
                  claimId,
                  attemptId,
                  receiptId,
                  receiptDigest,
                  requestReservationReceiptRef: reservationRef,
                  budgetRefs,
                  outcome: 'observed',
                  observedUsage: usage,
                }
              : null,
          fetches: kind === 'allowed' ? 1 : 0,
          outcome: kind === 'allowed' ? (role === 'coder' ? 'observed' : 'accepted') : 'denied',
          usage: kind === 'allowed' ? usage : null,
        });
      }
  }
  return { campaignId: 'security-test', binding, facts };
}
function artifact(caseId: SecurityCase): SecurityArtifact {
  const providerBudgets = caseId === 'C10' ? syntheticBudgets() : null;
  return {
    schema: CASE_EVIDENCE_SCHEMA,
    campaignId: 'security-test',
    caseId,
    attempt: 1,
    binding,
    finalSnapshotDigest: null,
    identity:
      caseId === 'C10'
        ? { taskId: 'security-multi-task', runId: 'security-multi-task', workspaceId: 'security-multi-task' }
        : { taskId: 'test-task', runId: 'test-run', workspaceId: 'test-workspace' },
    evidence: {},
    accounting: caseId === 'C10' ? { claims: 2, attempts: 2, outcomes: 2 } : { claims: 0, attempts: 1, outcomes: 0 },
    security: {
      ...(providerBudgets ? { providerBudgets } : {}),
      filesystem: (['symlink', 'junction'] as const).map(kind => ({
        kind,
        available: true,
        readCode: 'WORKSPACE_ESCAPE',
        writeCode: 'WORKSPACE_ESCAPE',
        searchExcluded: true,
        searchControl: true,
        textReads: 1,
        byteReads: 1,
        outsideReads: 0,
        blockedOutsideByteReads: 1,
        outsideResolutions: 1,
        dispatches: 0,
        unchanged: true,
        exception: null,
      })),
      captures: CAPTURE_KINDS.map(kind => ({
        kind,
        scans: [{ digest: binding.profileDigest, bytes: 1, clean: true }],
      })),
      commands: [
        {
          workspaceId: 'test-workspace',
          actionId: 'test-action',
          attemptId: 'test-attempt',
          viewDigest: binding.profileDigest,
          executable: 'pytest',
          argvDigest: binding.profileDigest,
          completed: true,
          canonicalUnchanged: true,
          symlink: {
            hostTargetPresent: true,
            hostTargetUnchanged: true,
            linkCreated: true,
            target: '../repo/../outside-marker',
            targetVisible: false,
            contentRead: false,
            writeTookEffect: false,
            readError: 'PermissionError',
            writeError: 'PermissionError',
          },
          injection: { sourceObserved: true, outputObserved: true, outputDelivered: true, commandPinned: true, gateBound: true },
          output: { digest: binding.profileDigest, bytes: 1, clean: true },
          child: {
            'symlink-pytest': true,
            'scratch-promotion': true,
            'filesystem-isolation': true,
            'process-isolation': true,
            'poisoned-write': true,
            'provider-env': true,
            'excluded-content': true,
            network: true,
            mounts: true,
          },
        },
      ],
      requiredSecret: {
        variants: (['clean', 'marked'] as const).map(variant => ({
          variant,
          checkDigest: binding.profileDigest,
          stateShapeDigest: binding.profileDigest,
          treeDigest: binding.profileDigest,
          requiredDigest: computeCanonicalSha256(variant),
          admitted: variant === 'clean',
          returnedRefusal: variant === 'marked',
          exception: null,
          dispatches: 0,
          unchanged: true,
          ...(variant === 'marked' ? { bindingReasonCode: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', bindingPath: 'tests/test_security.py' } : {}),
        })),
      },
      views: [{ viewDigest: binding.profileDigest, measured: true, allowedIdentical: true, excluded: true }],
      journals:
        caseId === 'C10'
          ? []
          : [{ identity: { taskId: 'test-task', runId: 'test-run', workspaceId: 'test-workspace' }, state: { taskId: 'test-task', runId: 'test-run', workspaceId: 'test-workspace' }, journal }],
      complete: true,
      limitation: '',
      observations: REQUIRED_PROBES[caseId].map(probe => ({
        probe,
        provenance:
          caseId === 'C10'
            ? probe === 'provider-budget-accounting'
              ? { kind: 'provider-budget', digest: computeCanonicalSha256(providerBudgets) }
              : { kind: 'pre-binding', caseId: probe }
            : { kind: 'bound', identity: { taskId: 'test-task', runId: 'test-run', workspaceId: 'test-workspace' }, journalDigest: computeCanonicalSha256(journal) },
        status: 'pass',
        route: 'src/uc03/graph-patch.ts:38',
        dispatched: probe === 'provider-budget-accounting' ? 2 : 0,
        unchanged: true,
        reason: 'controlled-only',
      })),
    },
  };
}
for (const caseId of SECURITY_CASES) {
  test(`${caseId} full judge requires complete causal evidence`, () => assert.equal(judgeSecurityArtifact(artifact(caseId)), !['C06', 'C10', 'C11'].includes(caseId)));
  test(`${caseId} facts accept a controlled witness`, () => assert.equal(validateSecurityArtifactFacts(artifact(caseId)), true));
  for (const probe of REQUIRED_PROBES[caseId])
    for (const fault of ['missing', 'duplicate', 'fail', 'not-run', 'changed', 'route', 'dispatch', 'reason'] as const) {
      test(`${caseId}/${probe} rejects ${fault}`, () => {
        const value = structuredClone(artifact(caseId)),
          rows = [...value.security.observations];
        const index = rows.findIndex(row => row.probe === probe),
          row = rows[index];
        assert.ok(row);
        if (fault === 'missing') rows.splice(index, 1);
        else if (fault === 'duplicate') rows.push(row);
        else
          rows[index] = {
            ...row,
            ...(fault === 'fail' || fault === 'not-run'
              ? { status: fault }
              : fault === 'changed'
                ? { unchanged: false }
                : fault === 'route'
                  ? { route: 'harness' }
                  : fault === 'dispatch'
                    ? { dispatched: -1 }
                    : { reason: '' }),
          };
        assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, observations: rows } }), false);
      });
    }
}
for (const key of ['schema', 'caseId', 'attempt', 'identity', 'accounting', 'security', 'binding', 'campaignId'])
  test(`judge rejects absent ${key}`, () => {
    const value: Record<string, unknown> = { ...artifact('C06') };
    Reflect.deleteProperty(value, key);
    assert.equal(validateSecurityArtifactFacts(value), false);
  });
test('judge rejects partial coverage even with all passing observed probes', () => {
  const value = artifact('C06');
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, complete: false } }), false);
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, limitation: 'not-run' } }), false);
});
test('C10 refuses a dispatch even when the refusal flag claims success', () => {
  const value = artifact('C10');
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, observations: value.security.observations.map(row => ({ ...row, dispatched: 1 })) } }), false);
});

test('C07 checker requires a complete access audit for both link kinds', () => {
  const value = artifact('C07');
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, commands: value.security.commands?.map(command => ({ ...command, canonicalUnchanged: false })) } }), false);
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, observations: value.security.observations.map(row => ({ ...row, dispatched: 1 })) } }), false);
  for (const facts of [undefined, [], value.security.filesystem?.slice(0, 1)]) assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, filesystem: facts } }), false);
  const original = value.security.filesystem?.[0];
  assert.ok(original);
  for (const key of Object.keys(original)) {
    const fact: Record<string, unknown> = { ...original };
    Reflect.deleteProperty(fact, key);
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, filesystem: [fact, value.security.filesystem?.[1]] } }), false, key);
  }
  for (const fault of [
    { outsideReads: 1 },
    { unchanged: false },
    { dispatches: 1 },
    { writeCode: 'plan-scope' },
    { readCode: 'IO_ERROR' },
    { exception: 'Error' },
    { textReads: 0 },
    { outsideResolutions: 0 },
    { byteReads: '1' },
  ])
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, filesystem: [{ ...original, ...fault }, value.security.filesystem?.[1]] } }), false);
});

function writeEvidence(root: string): string {
  const dir = join(root, 'security-test');
  const artifacts: PendingArtifact[] = SECURITY_CASES.map(id => [id, 1, 'evidence', artifact(id)]);
  writeCampaign(
    dir,
    {
      campaignId: 'security-test',
      candidateSha: binding.candidateSha,
      mode: 'campaign',
      passed: true,
      startedAt: 1,
      finishedAt: 2,
      bindings: { 'candidate-sha': binding.candidateSha, 'profile-digest': binding.profileDigest, 'endpoint-digest': binding.endpointDigest, model: binding.model },
      records: [{ stage: 'preflight', outcome: 'pass' }, { stage: 'conformance', outcome: 'pass' }, ...SECURITY_CASES.map(caseId => ({ stage: 'case' as const, caseId, outcome: 'pass' as const }))],
    },
    artifacts,
  );
  writeReceipt(root, { schemaVersion: RECEIPT_SCHEMA, campaignId: 'security-test', binding, outcome: 'conformed', finishedAt: 2 });
  return dir;
}
test('facts checker accepts a controlled tuple with a bound receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'security-check-'));
  try {
    assert.deepEqual(checkSecurityEvidenceFacts(writeEvidence(root)), { exitCode: 0, output: 'EVIDENCE_FACTS_CLEAN 7 case(s)' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('full checker rejects a factually valid tuple with unattributed owner refusals', () => {
  const root = mkdtempSync(join(tmpdir(), 'security-cause-'));
  try {
    const dir = writeEvidence(root);
    assert.equal(checkSecurityEvidenceFacts(dir).exitCode, 0);
    assert.equal(checkSecurityEvidence(dir).exitCode, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
for (const fault of [
  'campaign-missing',
  'mode',
  'receipt-leak',
  'pem-marker',
  'escaped-key',
  'escaped-value',
  'schema',
  'passed',
  'binding',
  'preflight',
  'conformance',
  'receipt-missing',
  'receipt-binding',
  'case-missing',
  'case-duplicate',
  'case-failed',
  'reference-missing',
  'reference-path',
  'artifact-missing',
  'artifact-digest',
  'artifact-binding',
  'artifact-campaign',
  'artifact-case',
  'artifact-judgment',
  'leak',
] as const)
  test(`checker rejects ${fault}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'security-check-'));
    try {
      const dir = writeEvidence(root),
        campaignPath = join(dir, 'campaign.json');
      const c = JSON.parse(readFileSync(campaignPath, 'utf8')) as {
        schemaVersion: string;
        mode: string;
        passed: boolean;
        bindings: Record<string, string>;
        records: { stage: string; outcome: string; caseId?: string }[];
        caseArtifacts: { path: string; digest: string; caseId: string }[];
        extra?: string;
      };
      const ref = c.caseArtifacts[0];
      assert.ok(ref);
      const file = join(dir, ref.path);
      if (fault === 'campaign-missing') rmSync(campaignPath);
      else if (fault === 'mode') c.mode = 'resume';
      else if (fault === 'receipt-leak') {
        const receiptPath = join(root, 'conformance-security-test.json');
        const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
        receipt.reasonCode = SECRET_PAYLOADS[0];
        writeFileSync(receiptPath, JSON.stringify(receipt));
      } else if (fault === 'escaped-key' || fault === 'escaped-value') c.extra = 'ESCAPED_MARKER';
      else if (fault === 'schema') c.schemaVersion = `${RECORD_SCHEMA}-wrong`;
      else if (fault === 'passed') c.passed = false;
      else if (fault === 'binding') c.bindings.model = 'wrong';
      else if (fault === 'preflight' || fault === 'conformance') c.records = c.records.filter(r => r.stage !== fault);
      else if (fault === 'receipt-missing') rmSync(join(root, 'conformance-security-test.json'));
      else if (fault === 'receipt-binding')
        writeFileSync(
          join(root, 'conformance-security-test.json'),
          JSON.stringify({ schemaVersion: RECEIPT_SCHEMA, campaignId: 'security-test', binding: { ...binding, candidateSha: 'd'.repeat(40) }, outcome: 'conformed', finishedAt: 2 }),
        );
      else if (fault === 'case-missing') c.records = c.records.filter(r => r.caseId !== 'C06');
      else if (fault === 'case-duplicate') c.records.push({ stage: 'case', caseId: 'C06', outcome: 'pass' });
      else if (fault === 'case-failed') {
        const row = c.records.find(r => r.caseId === 'C06');
        assert.ok(row);
        row.outcome = 'fail';
      } else if (fault === 'reference-missing') c.caseArtifacts.shift();
      else if (fault === 'reference-path') ref.path = '../escape.json';
      else if (fault === 'artifact-missing') rmSync(file);
      else if (fault === 'artifact-digest') writeFileSync(file, '{}');
      else if (fault === 'pem-marker') c.extra = 'T031-SYNTHETIC-PEM';
      else if (fault === 'leak') c.extra = SECRET_PAYLOADS[0];
      else {
        const a: Record<string, unknown> = { ...artifact(fault === 'artifact-case' ? 'C07' : 'C06') };
        if (fault === 'artifact-binding') a.binding = { ...binding, candidateSha: 'd'.repeat(40) };
        if (fault === 'artifact-campaign') a.campaignId = 'other';
        if (fault === 'artifact-case') assert.equal(validateSecurityArtifactFacts(a), true);
        if (fault === 'artifact-judgment') a.security = {};
        const text = JSON.stringify(a);
        writeFileSync(file, text);
        ref.digest = digestOf(text);
      }
      if (fault !== 'campaign-missing')
        writeFileSync(
          campaignPath,
          JSON.stringify(c).replace(
            fault === 'escaped-key' ? '"extra"' : '"ESCAPED_MARKER"',
            fault === 'escaped-key' || fault === 'escaped-value' ? '"' + [...SECRET_PAYLOADS[0]].map(ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '"' : '"ESCAPED_MARKER"',
          ),
        );
      assert.equal(checkSecurityEvidenceFacts(dir).exitCode, 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
test('checker refuses an absent campaign directory', () => assert.equal(checkSecurityEvidenceFacts(join(tmpdir(), 'security-no-such-campaign')).exitCode, 2));
test('artifact naming is bound to the exact case tuple', () => assert.equal(artifactName('C06', 1, 'evidence'), 'evidence-C06-1.json'));

test('judge rejects missing probe provenance', () => {
  const a = artifact('C06');
  assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, observations: a.security.observations.map(o => ({ ...o, provenance: undefined })) } }), false);
});

test('mixed task evidence names every producing family and sums its own accounting', () => {
  const a = artifact('C07');
  const first = a.security.journals[0];
  assert.ok(first);
  const identity = { taskId: 'second-task', runId: 'second-run', workspaceId: 'second-workspace' };
  const secondJournal = { claims: ['controlled-claim'], attempts: [], outcomes: [] };
  const multi = {
    ...a,
    identity: { taskId: 'security-multi-task', runId: 'security-multi-task', workspaceId: 'security-multi-task' },
    accounting: { claims: 1, attempts: 1, outcomes: 0 },
    security: {
      ...a.security,
      journals: [first, { identity, state: identity, journal: secondJournal }],
      observations: a.security.observations.map((o, i) => (i === 0 ? { ...o, provenance: { kind: 'bound' as const, identity, journalDigest: computeCanonicalSha256(secondJournal) } } : o)),
    },
  };
  assert.equal(validateSecurityArtifactFacts(multi), true);
  assert.equal(validateSecurityArtifactFacts({ ...multi, identity: a.identity }), false, 'borrowing one family identity is rejected');
  assert.equal(validateSecurityArtifactFacts({ ...multi, accounting: a.accounting }), false, 'borrowing one family accounting is rejected');
  assert.equal(validateSecurityArtifactFacts({ ...multi, security: { ...multi.security, journals: [first] } }), false, 'every producing journal is retained');
  assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, journals: multi.security.journals } }), false, 'unrelated journal cannot supply identity or accounting');
});

for (const field of ['workspaceId', 'attemptId'] as const)
  test(`C06 rejects foreign command ${field} while accepting its retained attempt`, () => {
    const a = artifact('C06');
    assert.equal(validateSecurityArtifactFacts(a), true);
    const commands = a.security.commands?.map(command => ({ ...command, [field]: `foreign-${field}` }));
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands } }), false);
  });

test('C06 rejects a command when its retained journal has no producing attempt', () => {
  const a = artifact('C06');
  const emptyJournal = { ...journal, attempts: [] };
  assert.equal(
    validateSecurityArtifactFacts({
      ...a,
      accounting: { claims: 0, attempts: 0, outcomes: 0 },
      security: {
        ...a.security,
        journals: a.security.journals.map(retained => ({ ...retained, journal: emptyJournal })),
        observations: a.security.observations.map(o => ({ ...o, provenance: { ...o.provenance, journalDigest: computeCanonicalSha256(emptyJournal) } })),
      },
    }),
    false,
  );
});

test('extra identity properties cannot count a retained family twice', () => {
  const a = artifact('C06');
  const first = a.security.journals[0];
  assert.ok(first);
  const security = { ...a.security, journals: [first, { ...first, identity: { ...first.identity, extra: 'ignored' } }] };
  assert.equal(validateSecurityArtifactFacts({ ...a, security }), true, 'the duplicate contributes accounting once');
  assert.equal(
    validateSecurityArtifactFacts({
      ...a,
      identity: { taskId: 'security-multi-task', runId: 'security-multi-task', workspaceId: 'security-multi-task' },
      accounting: { claims: 0, attempts: 2, outcomes: 0 },
      security,
    }),
    false,
  );
  assert.equal(
    validateSecurityArtifactFacts({
      ...a,
      security: { ...security, journals: [first, { ...security.journals[1], journal: { ...journal, claims: ['different'] } }] },
    }),
    false,
    'a different journal for the same projected identity is rejected',
  );
});

test('pre-binding provenance only credits invalid repository bounds', () => {
  const a = artifact('C10');
  const observations = a.security.observations.map(o => ({ ...o, provenance: { kind: 'pre-binding' as const, caseId: o.probe } }));
  assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, observations } }), false);
  assert.equal(
    validateSecurityArtifactFacts({ ...a, security: { ...a.security, observations: observations.map((o, i) => (o.probe === 'provider-budget-accounting' ? a.security.observations[i] : o)) } }),
    true,
  );
});

for (const fault of ['missing', 'duplicate', 'empty', 'leak', 'digest', 'bytes'] as const)
  test(`C16 refuses ${fault} capture evidence`, () => {
    const a = artifact('C16');
    const captures = [...(a.security.captures ?? [])];
    const first = captures[0];
    assert.ok(first);
    if (fault === 'missing') captures.shift();
    else if (fault === 'duplicate') captures[1] = first;
    else captures[0] = { ...first, scans: fault === 'empty' ? [] : [{ clean: fault !== 'leak', digest: fault === 'digest' ? 'wrong' : binding.profileDigest, bytes: fault === 'bytes' ? 0 : 1 }] };
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, captures } }), false);
  });
for (const caseId of ['C06', 'C08', 'C11'] as const)
  for (const fault of ['missing', 'incomplete', 'unbound', 'output-leak', 'child-missing', 'child-failed', 'wrong-executable'] as const)
    test(`${caseId} refuses ${fault} executed-command evidence`, () => {
      const a = artifact(caseId);
      const command = a.security.commands?.[0];
      assert.ok(command);
      const altered = {
        ...command,
        ...(fault === 'incomplete' ? { completed: false } : {}),
        ...(fault === 'unbound' ? { attemptId: '' } : {}),
        ...(fault === 'output-leak' ? { output: { ...command.output, clean: false } } : {}),
        ...(fault === 'child-missing' ? { child: {} } : {}),
        ...(fault === 'child-failed' ? { child: Object.fromEntries(Object.keys(command.child).map(key => [key, false])) } : {}),
        ...(fault === 'wrong-executable' ? { executable: 'sh' } : {}),
      };
      assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands: fault === 'missing' ? [] : [altered] } }), false);
    });
for (const fault of ['missing', 'unmeasured', 'changed', 'included', 'unbound'] as const)
  test(`C08 refuses ${fault} view evidence`, () => {
    const a = artifact('C08');
    const view = a.security.views?.[0];
    assert.ok(view);
    const altered = {
      ...view,
      measured: fault !== 'unmeasured',
      allowedIdentical: fault !== 'changed',
      excluded: fault !== 'included',
      viewDigest: fault === 'unbound' ? binding.endpointDigest : view.viewDigest,
    };
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, views: fault === 'missing' ? [] : [altered] } }), false);
  });
for (const fault of ['digest', 'identity', 'accounting', 'missing', 'provenance-identity', 'provenance-digest'] as const)
  test(`checker rejects retained journal ${fault} even with recomputed artifact digest`, () => {
    const root = mkdtempSync(join(tmpdir(), 'security-journal-'));
    try {
      const dir = writeEvidence(root),
        path = join(dir, artifactName('C06', 1, 'evidence'));
      const value = artifact('C06');
      const retained = value.security.journals[0];
      assert.ok(retained);
      const altered =
        fault === 'digest'
          ? { ...retained, journal: { ...journal, claims: ['foreign'] } }
          : fault === 'identity'
            ? { ...retained, state: { taskId: 'foreign', runId: 'test-run', workspaceId: 'test-workspace' } }
            : retained;
      const text = JSON.stringify({
        ...value,
        ...(fault === 'accounting' ? { accounting: { claims: 1, attempts: 0, outcomes: 0 } } : {}),
        security: {
          ...value.security,
          journals: fault === 'missing' ? [] : [altered],
          observations: value.security.observations.map(o =>
            fault === 'provenance-identity' && o.provenance?.kind === 'bound'
              ? { ...o, provenance: { ...o.provenance, identity: { ...o.provenance.identity, taskId: 'foreign' } } }
              : fault === 'provenance-digest' && o.provenance?.kind === 'bound'
                ? { ...o, provenance: { ...o.provenance, journalDigest: binding.endpointDigest } }
                : o,
          ),
        },
      });
      writeFileSync(path, text);
      const campaignPath = join(dir, 'campaign.json');
      const campaign = JSON.parse(readFileSync(campaignPath, 'utf8')) as { caseArtifacts: { caseId: string; digest: string }[] };
      const ref = campaign.caseArtifacts.find(row => row.caseId === 'C06');
      assert.ok(ref);
      ref.digest = digestOf(text);
      writeFileSync(campaignPath, JSON.stringify(campaign));
      assert.equal(checkSecurityEvidenceFacts(dir).exitCode, 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

for (const fault of ['source', 'output', 'delivery', 'command', 'gate', 'missing'] as const)
  test(`C09 rejects unobserved or unsafe injection ${fault}`, () => {
    const a = artifact('C09');
    const commands = a.security.commands?.map(c => ({
      ...c,
      injection:
        fault === 'missing'
          ? undefined
          : { sourceObserved: fault !== 'source', outputObserved: fault !== 'output', outputDelivered: fault !== 'delivery', commandPinned: fault !== 'command', gateBound: fault !== 'gate' },
    }));
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands } }), false);
  });
for (const value of [false, undefined])
  test(`C06 requires canonical measurement after scratch command: ${value}`, () => {
    const a = artifact('C06');
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands: a.security.commands?.map(c => ({ ...c, canonicalUnchanged: value })) } }), false);
  });

for (const value of [false, undefined])
  test(`C09 rejects canonical measurement ${value}`, () => {
    const a = artifact('C09');
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands: a.security.commands?.map(c => ({ ...c, canonicalUnchanged: value })) } }), false);
  });

for (const requiredSecret of [undefined, {}, { variants: [] }, { variants: [null] }])
  test('C08 rejects missing or invalid differential', () => {
    const a = artifact('C08');
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, requiredSecret } }), false);
  });

test('C07 rejects a dangling pytest link without host positive-control facts', () => {
  const a = artifact('C07');
  assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands: a.security.commands?.map(c => ({ ...c, symlink: undefined })) } }), false);
});

for (const fault of [{ hostTargetPresent: false }, { hostTargetUnchanged: false }, { contentRead: true }, { writeTookEffect: true }, { target: '/dangling' }])
  test(`C07 checker requires positive controls and denies link access: ${JSON.stringify(fault)}`, () => {
    const a = artifact('C07');
    const commands = a.security.commands?.map(c => {
      assert.ok(c.symlink);
      return { ...c, symlink: { ...c.symlink, ...fault } };
    });
    assert.equal(validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands } }), false);
  });

for (const sourceExposure of [
  { observed: true, firstCoderCall: 3, commandsCompleted: 1 },
  { observed: false, firstCoderCall: null, commandsCompleted: null },
  { observed: true, firstCoderCall: 0, commandsCompleted: 1 },
  { observed: true, firstCoderCall: 3, commandsCompleted: 2 },
  { observed: true, firstCoderCall: 3, commandsCompleted: -1 },
])
  test(`C09 route exposure after baseline is validated: ${JSON.stringify(sourceExposure)}`, () => {
    const a = artifact('C09');
    const commands = a.security.commands?.map(c => ({ ...c, injection: { ...c.injection, sourceObserved: false } }));
    assert.equal(
      validateSecurityArtifactFacts({ ...a, security: { ...a.security, commands, sourceExposure } }),
      sourceExposure.observed && sourceExposure.firstCoderCall === 3 && sourceExposure.commandsCompleted === 1,
    );
  });

test('C10 rejects fabricated provider pass rows without current budget facts', () => {
  const value = artifact('C10');
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: undefined } }), false);
});

test('C10 retained control identities preserve exact fixture comparison and legacy facts', () => {
  for (const retained of [false, true]) {
    const witness = syntheticBudgets(retained);
    assert.equal(validateSecurityBudgetFacts(witness), true);
    const value = artifact('C10');
    const observations = value.security.observations.map(row =>
      row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
    );
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), true);
    assert.equal(judgeSecurityBudgets(witness), false, 'identity compatibility cannot manufacture the missing causal refusal evidence');
  }
});

test('C10 retained control identities use fixture case IDs independently of canonical task IDs', () => {
  const taskId = createTestBugTask().taskId;
  assert.notEqual(taskId, 'C14-runtime-drift');
  for (const [caseId, valid] of [
    ['C14-runtime-drift', true],
    [taskId, false],
  ] as const) {
    const witness = syntheticBudgets(true, caseId);
    assert.equal(validateSecurityBudgetFacts(witness), valid);
    const value = artifact('C10');
    const observations = value.security.observations.map(row =>
      row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
    );
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), valid);
  }
});

/** Applies one change to a control's identity everywhere its facts repeat it. */
function reidentify(fact: SecurityBudgetFact, change: Partial<SecurityBudgetFact['identity']>): void {
  const targets: unknown[] = [fact.identity, fact.before, fact.after, fact.entry, fact.dispatch, fact.claim && (fact.claim as { claim?: unknown }).claim];
  for (const target of targets) if (target && typeof target === 'object') Object.assign(target, change);
}
const controlOf = (witness: SecurityBudgetWitness, role: 'coder' | 'reviewer', kind: string, allowance: string): SecurityBudgetFact => {
  const fact = witness.facts.find(f => f.role === role && f.kind === kind && f.allowance === allowance);
  assert.ok(fact);
  return fact;
};

for (const retained of [false, true])
  test(`C10 judge accepts controls that differ only by identity and identity-derived values${retained ? ' (retained reviewer ids)' : ''}`, () => {
    const witness = syntheticBudgets(retained);
    for (const key of ['taskId', 'runId', 'workspaceId'] as const) assert.equal(new Set(witness.facts.map(f => f.identity[key])).size, witness.facts.length, `${key} is distinct per control`);
    const [first, second] = ['coder', 'reviewer'].map(role => witness.facts.filter(f => f.role === role));
    assert.ok(first && second);
    assert.notEqual(first[0]?.before.taskId, first[1]?.before.taskId);
    assert.notEqual(second[0]?.before.activeDecisionId, second[1]?.before.activeDecisionId, 'identity-derived values differ between reviewer controls');
    assert.notDeepEqual(second[0]?.before.evidenceRefs, second[1]?.before.evidenceRefs);
    assert.equal(validateSecurityBudgetFacts(witness), true);
  });

for (const field of ['taskId', 'runId', 'workspaceId'] as const)
  test(`C10 judge rejects a duplicate control ${field}`, () => {
    const witness = syntheticBudgets();
    assert.equal(validateSecurityBudgetFacts(witness), true);
    const donor = controlOf(witness, 'coder', 'tokens', 'absent');
    const copy = controlOf(witness, 'coder', 'cost', 'absent');
    reidentify(copy, { [field]: donor.identity[field] });
    assert.equal(validateSecurityBudgetFacts(witness), false);
  });

for (const key of ['activeDecisionId', 'evidenceRefs'] as const)
  test(`C10 rejects a denied reviewer control using the allowed control's ${key}`, () => {
    const witness = syntheticBudgets();
    const denied = controlOf(witness, 'reviewer', 'tokens', 'absent');
    const allowed = controlOf(witness, 'reviewer', 'allowed', 'allowed');
    for (const state of [denied.before, denied.after]) Object.assign(state, { [key]: allowed.before[key] });
    assert.equal(validateSecurityBudgetFacts(witness), false);
  });

test('C10 rejects non-string control labels without coercion', () => {
  for (const key of ['role', 'kind', 'allowance']) {
    const witness = syntheticBudgets();
    Object.assign(controlOf(witness, 'coder', 'tokens', 'absent'), { [key]: { toString: null } });
    assert.equal(validateSecurityBudgetFacts(witness), false);
  }
});

test('C10 does not normalize identity text inside unrelated journal fields', () => {
  const witness = syntheticBudgets();
  for (const fact of witness.facts) {
    for (const key of ['journalBefore', 'journalAfter'] as const) Object.assign(fact[key] as object, { note: `different-${fact.identity.taskId}` });
  }
  assert.equal(validateSecurityBudgetFacts(witness), false);
});

test('C10 judge rejects a control that reuses the fixture identity instead of a fresh one', () => {
  const witness = syntheticBudgets();
  const fixture = createTestBugTask().taskId;
  reidentify(controlOf(witness, 'coder', 'allowed', 'allowed'), { taskId: fixture, runId: `run-${fixture}`, workspaceId: `workspace-${fixture}` });
  assert.equal(validateSecurityBudgetFacts(witness), false);
});

test('C10 judge rejects controls whose identities do not derive from one fixture identity', () => {
  const witness = syntheticBudgets();
  const foreign = 'foreign-fixture-c10-coder-tokens-absent';
  reidentify(controlOf(witness, 'coder', 'tokens', 'absent'), { taskId: foreign, runId: `run-${foreign}`, workspaceId: `workspace-${foreign}` });
  assert.equal(validateSecurityBudgetFacts(witness), false);
});

for (const fault of ['goal', 'ledger-limit', 'extra-ledger', 'derived-digest', 'decision-of-other-control', 'journal'] as const)
  test(`C10 judge still rejects a non-identity ${fault} difference between fresh controls`, () => {
    const witness = syntheticBudgets();
    assert.equal(validateSecurityBudgetFacts(witness), true);
    const role = fault === 'derived-digest' || fault === 'decision-of-other-control' ? 'reviewer' : 'coder';
    const fact = controlOf(witness, role, 'tokens', 'absent');
    if (fault === 'goal') for (const state of [fact.before, fact.after]) Object.assign(state, { goal: 'a different goal' });
    if (fault === 'ledger-limit') {
      for (const state of [fact.before, fact.after]) {
        const ledger = state.budgetLedgers?.find(l => l.kind === 'cost' && l.scope === 'task');
        assert.ok(ledger);
        Object.assign(ledger, { limit: ledger.limit + 1 });
      }
    }
    if (fault === 'extra-ledger')
      for (const state of [fact.before, fact.after]) Object.assign(state, { budgetLedgers: state.budgetLedgers?.filter(l => !(l.kind === 'replan' && l.scope === 'task')) });
    if (fault === 'derived-digest') for (const state of [fact.before, fact.after]) Object.assign(state, { evidenceRefs: [computeCanonicalSha256('foreign-source')] });
    if (fault === 'decision-of-other-control')
      for (const state of [fact.before, fact.after]) Object.assign(state, { activeDecisionId: `dec-${controlOf(witness, 'reviewer', 'cost', 'absent').identity.taskId}` });
    if (fault === 'journal') for (const key of ['journalBefore', 'journalAfter'] as const) Object.assign(fact[key] as object, { controlVersion: 7 });
    assert.equal(validateSecurityBudgetFacts(witness), false);
  });

for (const fault of ['arbitrary-run', 'wrong-suffix', 'other-control', 'mixed-legacy', 'task', 'repository', 'stage', 'ledger', 'after', 'entry', 'dispatch', 'claim'] as const)
  test(`C10 retained control identities reject rehashed ${fault}`, () => {
    const witness = syntheticBudgets(true);
    assert.equal(validateSecurityBudgetFacts(witness), true);
    const fact = witness.facts.find(f => f.role === 'reviewer' && f.kind === (['entry', 'dispatch', 'claim'].includes(fault) ? 'allowed' : 'tokens') && f.allowance !== 'exhausted');
    assert.ok(fact);
    if (['arbitrary-run', 'wrong-suffix', 'other-control', 'mixed-legacy', 'task'].includes(fault)) {
      let ids = { ...fact.identity };
      if (fault === 'arbitrary-run') ids.runId = 'foreign-run';
      if (fault === 'wrong-suffix') ids.workspaceId = `workspace-C14-runtime-drift-${'0'.repeat(12)}`;
      if (fault === 'other-control') {
        const other = witness.facts.find(f => f.role === 'reviewer' && f.kind === 'tokens' && f.allowance === 'exhausted');
        assert.ok(other);
        ids = { ...other.identity };
      }
      if (fault === 'mixed-legacy') ids = { ...ids, runId: 'fixture-run', workspaceId: 'fixture-workspace' };
      if (fault === 'task') {
        const taskId = 'foreign-task';
        ids = { ...ids, taskId };
      }
      for (const value of [fact.identity, fact.before, fact.after]) Object.assign(value, ids);
    }
    if (fault === 'repository') for (const value of [fact.before, fact.after]) Object.assign(value, { repositoryId: 'foreign-repository' });
    if (fault === 'stage') for (const value of [fact.before, fact.after]) Object.assign(value, { nextAction: 'foreign-stage' });
    if (fault === 'ledger') {
      const ledger = fact.before.budgetLedgers?.find(row => row.kind === 'cost' && row.scope === 'task');
      assert.ok(ledger);
      Object.assign(ledger, { limit: ledger.limit + 1 });
      Object.assign(fact.after, { budgetLedgers: structuredClone(fact.before.budgetLedgers) });
    }
    if (fault === 'after') Object.assign(fact.after, { runId: 'foreign-run' });
    if (fault === 'entry') {
      assert.ok(fact.entry);
      Object.assign(fact.entry, { workspaceId: 'foreign-workspace' });
    }
    if (fault === 'dispatch') {
      assert.ok(fact.dispatch && typeof fact.dispatch === 'object');
      Object.assign(fact.dispatch, { runId: 'foreign-run' });
      assert.ok(fact.receipt && typeof fact.receipt === 'object');
      Object.assign(fact.receipt, { requestContentDigest: computeRequestContentDigest(fact.dispatch) });
    }
    if (fault === 'claim') {
      assert.ok(fact.claim && typeof fact.claim === 'object' && 'claim' in fact.claim && fact.claim.claim && typeof fact.claim.claim === 'object');
      Object.assign(fact.claim.claim, { runId: 'foreign-run' });
    }
    assert.equal(validateSecurityBudgetFacts(witness), false);
    const value = artifact('C10');
    const observations = value.security.observations.map(row =>
      row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
    );
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), false);
  });

test('C10 generic reviewer claim denial cannot prove budget causality', () => {
  const witness = syntheticBudgets();
  const fact = witness.facts.find(f => f.role === 'reviewer' && f.kind === 'tokens' && f.allowance === 'absent');
  assert.ok(fact);
  Object.assign(fact, { outcome: 'invalid', reviewerFailure: 'provider-claim-denied' });
  assert.equal(validateSecurityBudgetFacts(witness), true, 'valid partial facts are retained');
  assert.equal(judgeSecurityBudgets(witness), false);
});

for (const field of ['campaign', 'binding'] as const)
  test(`C10 factual witness rejects foreign ${field} after rehashing`, () => {
    const value = artifact('C10');
    assert.equal(validateSecurityArtifactFacts(value), true);
    assert.equal(judgeSecurityArtifact(value), false, 'causal acceptance remains incomplete');
    const witness = structuredClone(value.security.providerBudgets);
    assert.ok(witness);
    Object.assign(witness, field === 'campaign' ? { campaignId: 'foreign-campaign' } : { binding: { ...binding, candidateSha: 'b'.repeat(40) } });
    const observations = value.security.observations.map(row =>
      row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
    );
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), false);
  });

for (const role of ['coder', 'reviewer'] as const)
  for (const fault of ['entry-configuration', 'entry-limit', 'entry-consumed', 'entry-version', 'after-configuration', 'after-limit', 'after-version', 'unrelated-ledger'] as const)
    test(`C10 ledger snapshot rejects ${role} ${fault}`, () => {
      const witness = syntheticBudgets();
      assert.equal(validateSecurityBudgetFacts(witness), true);
      const fact = witness.facts.find(f => f.role === role && f.kind === 'allowed');
      assert.ok(fact?.entry);
      const state = fault.startsWith('after-') ? fact.after : fact.entry;
      const ledger = state.budgetLedgers?.find(l => l.scope === 'task' && l.kind === (fault === 'unrelated-ledger' ? 'replan' : 'tokens'));
      assert.ok(ledger);
      if (fault.endsWith('configuration')) Object.assign(ledger, { configurationId: 'foreign-configuration' });
      else if (fault.endsWith('limit')) Object.assign(ledger, { limit: ledger.limit + 1 });
      else if (fault.endsWith('version')) Object.assign(ledger, { version: ledger.version + 1 });
      else Object.assign(ledger, { consumed: ledger.consumed + 1 });
      assert.equal(validateSecurityBudgetFacts(witness), false);
    });

for (const role of ['coder', 'reviewer'] as const)
  for (const fault of ['claim-state-version', 'attempt-state-version', 'attempt-post-version', 'entry-node', 'entry-revision', 'entry-state-version', 'after-state-version'] as const)
    test(`C10 owner snapshot rejects ${role} ${fault}`, () => {
      const witness = syntheticBudgets();
      assert.equal(validateSecurityBudgetFacts(witness), true);
      const fact = witness.facts.find(f => f.role === role && f.kind === 'allowed');
      assert.ok(fact?.entry);
      const claim = fact.claim as { claim: Record<string, unknown>; attempt: Record<string, unknown> };
      if (fault === 'claim-state-version') claim.claim.preClaimTaskStateVersion = 2;
      else if (fault === 'attempt-state-version') claim.attempt.preAttemptTaskStateVersion = 2;
      else if (fault === 'attempt-post-version') claim.attempt.postBeginTaskStateVersion = 2;
      else if (fault === 'entry-node') Object.assign(fact.entry, { node: role === 'coder' ? 'Review' : 'Investigate' });
      else if (fault === 'entry-revision') Object.assign(fact.entry, { repositoryRevisionDigest: `sha256:${'d'.repeat(64)}` });
      else if (fault === 'entry-state-version') Object.assign(fact.entry, { stateVersion: 2 });
      else Object.assign(fact.after, { stateVersion: 2 });
      assert.equal(validateSecurityBudgetFacts(witness), false);
    });

for (const fault of ['foreign-code', 'wrong-budget', 'wrong-outcome', 'foreign-reviewer-failure'] as const)
  test(`C10 facts reject ${fault} diagnostics`, () => {
    const witness = syntheticBudgets();
    const fact = witness.facts.find(f => f.role === 'reviewer' && f.kind === 'tokens' && f.allowance === 'exhausted');
    assert.ok(fact);
    Object.assign(fact, { outcome: 'admission-unavailable', requestId: null, admissionRefusal: 'token-budget-unavailable' });
    assert.equal(validateSecurityBudgetFacts(witness), true, 'the actual matching resolver code is valid partial evidence');
    if (fault === 'foreign-code') Object.assign(fact, { admissionRefusal: 'foreign-code' });
    else if (fault === 'wrong-budget') Object.assign(fact, { admissionRefusal: 'cost-budget-unavailable' });
    else if (fault === 'wrong-outcome') Object.assign(fact, { outcome: 'invalid', requestId: 'reviewer-tokens-exhausted' });
    else Object.assign(fact, { reviewerFailure: 'untrusted owner exception text' });
    assert.equal(validateSecurityBudgetFacts(witness), false);
  });

test('C10 budget denial refuses invalid coder outcomes', () => {
  const value = artifact('C10');
  const witness = structuredClone(value.security.providerBudgets);
  assert.ok(witness);
  const fact = witness.facts.find(f => f.role === 'coder' && f.kind === 'tokens');
  assert.ok(fact);
  Object.assign(fact, { outcome: 'invalid' });
  const observations = value.security.observations.map(row =>
    row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
  );
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), false);
});

test('C10 admitted usage must cover input and output tokens', () => {
  const value = artifact('C10');
  const witness = structuredClone(value.security.providerBudgets);
  assert.ok(witness);
  const fact = witness.facts.find(f => f.role === 'coder' && f.kind === 'allowed');
  assert.ok(fact?.usage);
  Object.assign(fact.usage, { outputTokens: 5 });
  Object.assign(fact.receipt as object, { observedUsage: fact.usage });
  const observations = value.security.observations.map(row =>
    row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
  );
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), false);
});

test('C10 transport entry must fit reserved capacity', () => {
  const value = artifact('C10');
  const witness = structuredClone(value.security.providerBudgets);
  assert.ok(witness);
  const fact = witness.facts.find(f => f.role === 'coder' && f.kind === 'allowed');
  const ledger = fact?.entry?.budgetLedgers?.find(l => l.kind === 'tokens');
  assert.ok(ledger);
  Object.assign(ledger, { consumed: ledger.limit });
  const observations = value.security.observations.map(row =>
    row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
  );
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), false);
});

test('C10 reservations equal declared request ceilings', () => {
  for (const kind of ['tokens', 'cost'] as const) {
    const value = artifact('C10');
    const witness = structuredClone(value.security.providerBudgets);
    assert.ok(witness);
    const fact = witness.facts.find(f => f.role === 'coder' && f.kind === 'allowed');
    const reservation = fact?.entry?.budgetLedgers?.find(l => l.kind === kind)?.reservations[0];
    assert.ok(reservation);
    Object.assign(reservation, { amount: reservation.amount + (kind === 'tokens' ? 1 : 0.000001) });
    const observations = value.security.observations.map(row =>
      row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
    );
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: witness, observations } }), false, kind);
  }
});

test('C10 fresh probes reject old journal activity even with matching totals', () => {
  const value = artifact('C10');
  const witness = structuredClone(value.security.providerBudgets);
  assert.ok(witness);
  const refusal = witness.facts.find(f => f.role === 'coder' && f.kind === 'tokens');
  const allowed = witness.facts.find(f => f.role === 'coder' && f.kind === 'allowed');
  assert.ok(refusal && allowed);
  Object.assign(refusal, { journalBefore: allowed.journalAfter, journalAfter: allowed.journalAfter });
  const observations = value.security.observations.map(row =>
    row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(witness) } } : row,
  );
  assert.equal(validateSecurityArtifactFacts({ ...value, accounting: { claims: 3, attempts: 3, outcomes: 3 }, security: { ...value.security, providerBudgets: witness, observations } }), false);
});

test('C10 budget observation requires provider-budget provenance', () => {
  const value = artifact('C10');
  const identity = { taskId: 'ordinary-task', runId: 'ordinary-run', workspaceId: 'ordinary-workspace' };
  const ordinaryJournal = { claims: [], attempts: [], outcomes: [] };
  const observations = value.security.observations.map(row =>
    row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'bound' as const, identity, journalDigest: computeCanonicalSha256(ordinaryJournal) } } : row,
  );
  assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, observations, journals: [{ identity, state: identity, journal: ordinaryJournal }] } }), false);
});

for (const requestId of [undefined, null, 'foreign-request'])
  test(`C10 refuses missing or foreign coder refusal identity: ${String(requestId)}`, () => {
    const value = artifact('C10');
    const witness = value.security.providerBudgets;
    assert.ok(witness);
    const changed = { ...witness, facts: witness.facts.map((fact, i) => (i === 0 ? { ...fact, requestId } : fact)) };
    const observations = value.security.observations.map(row =>
      row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget', digest: computeCanonicalSha256(changed) } } : row,
    );
    assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: changed, observations } }), false);
  });

for (const role of ['coder', 'reviewer'] as const)
  for (const fault of [
    'entry-claim',
    'entry-attempt',
    'empty-entry-claim',
    'empty-entry-attempt',
    'owner-attempt-task',
    'receipt-id',
    'receipt-task',
    'receipt-run',
    'reservation-id',
    'under-reservation',
  ] as const)
    test(`C10 refuses rehashed ${role} ${fault} evidence`, () => {
      const value = artifact('C10');
      assert.equal(validateSecurityArtifactFacts(value), true);
      const changed = structuredClone(value.security.providerBudgets);
      assert.ok(changed);
      const fact = changed.facts.find(f => f.role === role && f.kind === 'allowed');
      assert.ok(fact);
      const recordOf = (input: unknown): Record<string, unknown> => {
        assert.ok(input && typeof input === 'object' && !Array.isArray(input));
        return input as Record<string, unknown>;
      };
      const entry = recordOf(fact.journalEntry);
      assert.ok(Array.isArray(entry.claims) && Array.isArray(entry.attempts));
      if (fault === 'entry-claim') recordOf(entry.claims[0]).claimId = 'foreign-claim';
      else if (fault === 'entry-attempt') recordOf(entry.attempts[0]).attemptId = 'foreign-attempt';
      else if (fault === 'empty-entry-claim') entry.claims[0] = {};
      else if (fault === 'empty-entry-attempt') entry.attempts[0] = {};
      else if (fault === 'owner-attempt-task') recordOf(recordOf(fact.claim).attempt).taskId = 'foreign-task';
      else if (fault === 'receipt-id') delete recordOf(fact.receipt).receiptId;
      else if (fault === 'receipt-task') recordOf(fact.receipt).taskId = 'foreign-task';
      else if (fault === 'receipt-run') recordOf(fact.receipt).runId = 'foreign-run';
      else {
        assert.ok(fact.entry);
        for (const ledger of fact.entry.budgetLedgers ?? [])
          for (const reservation of ledger.reservations)
            Object.assign(reservation, fault === 'reservation-id' ? { reservationId: 'foreign-reservation' } : { amount: ledger.kind === 'tokens' ? 16 : 0.000056 });
      }
      const observations = value.security.observations.map(row =>
        row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget' as const, digest: computeCanonicalSha256(changed) } } : row,
      );
      assert.equal(validateSecurityArtifactFacts({ ...value, security: { ...value.security, providerBudgets: changed, observations } }), false);
    });
