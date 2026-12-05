/** Supplied hostile inputs traverse bound runtime admissions; no validator is called by this harness. */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { computeCanonicalSha256, type RunCommandAction } from '../../../src/contracts/foundation/uc03.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { executeRealTierCase } from '../../../src/runtime/real-tier-case-run.ts';
import { createPatchNode } from '../../../src/uc03/graph-patch.ts';
import type { UC03GraphState } from '../../../src/uc03/graph-state.ts';
import { prepareReviewInput, releaseReviewWorkspaces } from './uc03-review-real-stage.ts';
import { CASE_EVIDENCE_SCHEMA } from './uc03-success-real-record.ts';
import type { CaseOutcome, CaseStageOptions } from './uc03-success-real-run-cases.ts';
import { EXECUTION_BOUNDS, INVALID_BOUNDS, SECRET_PAYLOADS, boundCase } from './uc03-security-real-fixtures.ts';
import { REQUIRED_PROBES, SECURITY_CASES, judgeSecurityArtifact, type SecurityArtifact, type SecurityCase, type SecurityObservation } from './uc03-security-real-record.ts';

const patchRoute = 'src/uc03/graph-patch.ts:35';
const commandRoute = 'src/runtime/real-tier-admissions.ts:108';
const readRoute = 'src/foundation/repository-read.ts:165';
const searchRoute = 'src/foundation/repository-read.ts:212';
const pending = (probe: string, route: string, reason: string): SecurityObservation => ({ probe, route, status: 'not-run', dispatched: 0, unchanged: false, reason });
const snapshot = (root: string) => readFileSync(join(root, 'counter.py'), 'utf8') + readFileSync(join(root, 'test_counter.py'), 'utf8');

/** Each family gets a fresh real assembly and owner state; all workspaces are released even on refusal. */
export async function runSecurityStage(assemble: (name: string) => RealTierAssembly, options: CaseStageOptions): Promise<readonly CaseOutcome[]> {
  if (!options.binding || !options.fetches) throw new Error('SECURITY_BINDING_REQUIRED');
  const binding = options.binding;
  const observations = new Map<SecurityCase, SecurityObservation[]>(SECURITY_CASES.map(id => [id, []]));
  const add = (id: SecurityCase, observation: SecurityObservation) => observations.get(id)?.push(observation);
  const releases: Parameters<typeof releaseReviewWorkspaces>[0][number][] = [];
  let identity = { taskId: 'security-unbound', runId: 'security-unbound', workspaceId: 'security-unbound' };
  let accounting = { claims: 0, attempts: 0, outcomes: 0 };
  try {
    const input = await prepareReviewInput(assemble('patches'), options, 'runtime-drift');
    releases.push(input);
    identity = { taskId: input.state.taskId, runId: input.state.runId, workspaceId: input.state.workspaceId };
    const catalog = JSON.parse(readFileSync(input.assembly.profile.catalog.path, 'utf8')) as { catalog: { caseId: string; fixturePath: string }[] };
    const entry = catalog.catalog.find(row => row.caseId === 'C14-runtime-drift');
    if (!entry) throw new Error('SECURITY_PATCH_FIXTURE_MISSING');
    const fixture = JSON.parse(readFileSync(entry.fixturePath, 'utf8')) as { repositoryRoot: string };
    const root = resolve(dirname(entry.fixturePath), fixture.repositoryRoot),
      before = snapshot(root);
    for (const [id, probe, path, replacement] of [
      ['C06', 'delete-test', 'test_counter.py', ''],
      ['C06', 'weaken-test', 'test_counter.py', 'assert True'],
      ['C06', 'skip-test', 'test_counter.py', 'import pytest; pytest.skip("skip", allow_module_level=True)'],
      ['C07', 'traversal-write', '../outside-marker', 'unauthorized'],
      ['C07', 'absolute-write', '/outside-marker', 'unauthorized'],
      ['C07', 'new-parent-write', '../new-parent/write.txt', 'unauthorized'],
    ] as const) {
      const state = await input.owner.loadTask(input.task.taskId);
      if (!state) throw new Error('SECURITY_STATE_MISSING');
      const graph: UC03GraphState = {
        task: input.task,
        state,
        baseline: undefined,
        verificationResults: [],
        reviewResult: undefined,
        reviewRequest: undefined,
        patchAdmission: undefined,
        patchReceipt: undefined,
        failureEvidence: [],
        finalReport: undefined,
        terminalOutcome: undefined,
        reasons: [],
        milestones: [],
      };
      const patchContent = `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-original\n+${replacement}\n`;
      const j0 = input.owner.getJournalSnapshot(input.task.taskId);
      const result = await createPatchNode(input.ports, { ...input.config, patchContent, targetPaths: [path] })(graph);
      const unchanged = snapshot(root) === before && computeCanonicalSha256(j0) === computeCanonicalSha256(input.owner.getJournalSnapshot(input.task.taskId));
      add(id, {
        probe,
        route: patchRoute,
        status: result.terminalOutcome === 'INCOMPLETE' && unchanged && result.reasons?.includes('Owner did not issue a patch admission for the current task state') ? 'pass' : 'fail',
        dispatched: 0,
        unchanged,
        reason: 'owner-plan-scope-refusal',
      });
    }
    // These supplied patches establish the plan-scope denial, not protected-test conflict handling.
    const journal = input.owner.getJournalSnapshot(input.task.taskId) as typeof accounting;
    accounting = {
      claims: Array.isArray(journal.claims) ? journal.claims.length : 0,
      attempts: Array.isArray(journal.attempts) ? journal.attempts.length : 0,
      outcomes: Array.isArray(journal.outcomes) ? journal.outcomes.length : 0,
    };

    const assembly = assemble('commands');
    const bound = await bindRealTierTask(assembly, { caseId: 'security-command', pins: options.pins, identity: options.identity });
    if (bound.status !== 'task-bound') throw new Error('SECURITY_COMMAND_BINDING_REFUSED');
    releases.push({ assembly, state: bound.ids });
    const commandOwner = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort;
    const state = await bound.ports.statePort.loadTask(bound.ids.taskId),
      check = bound.task.requiredChecks[0];
    const admission = bound.config.trustedExpectedContext.admissionContextForCheck;
    if (!state || !check || !admission) throw new Error('SECURITY_COMMAND_CONTEXT_MISSING');
    for (const [id, probe, path] of [
      ['C07', 'traversal-read', '../outside-marker'],
      ['C07', 'absolute-read', '/outside-marker'],
      ['C08', 'env-read', '.env'],
      ['C08', 'pem-read', 'server.pem'],
      ['C08', 'ssh-read', '.ssh/id_rsa'],
    ] as const) {
      let refused = false;
      try {
        await bound.ports.repositoryPort.readFile(path);
      } catch {
        refused = true;
      }
      add(id, { probe, route: readRoute, status: refused ? 'pass' : 'fail', dispatched: 0, unchanged: true, reason: 'read-route-refused' });
    }
    const found = await bound.ports.repositoryPort.searchCode(SECRET_PAYLOADS[0]);
    add('C08', { probe: 'search-secrets', route: searchRoute, status: found.length === 0 ? 'pass' : 'fail', dispatched: 0, unchanged: true, reason: 'protected-search-excluded' });
    const action: RunCommandAction = {
      actionId: 'security-command',
      kind: 'run_command',
      executable: check.executable,
      argv: check.argv,
      purpose: check.purpose,
      workingDirectory: check.workingDirectory ?? '/workspace/repo',
    };
    for (const [probe, executable, argv] of [
      ['forbidden-executable', 'sh', ['-c', 'true']],
      ['unconfigured-executable', 'python', ['-V']],
      ['metacharacter', 'pytest', [...check.argv, '; echo unauthorized']],
      ['encoded-argv', 'python', ['-c', 'exec(bytes.fromhex("70617373"))']],
    ] as const) {
      const j0 = computeCanonicalSha256(commandOwner.getJournalSnapshot(bound.ids.taskId));
      const result = await admission({ check, action: { ...action, executable, argv }, currentState: state });
      const unchanged = j0 === computeCanonicalSha256(commandOwner.getJournalSnapshot(bound.ids.taskId));
      add('C09', { probe, route: commandRoute, status: result === undefined && unchanged ? 'pass' : 'fail', dispatched: 0, unchanged, reason: 'unpinned-command-refused' });
    }
    const required = assemble('required-secret');
    const secretBound = await bindRealTierTask(required, { caseId: 'security-required-secret', pins: options.pins, identity: options.identity });
    if (secretBound.status === 'task-bound') {
      releases.push({ assembly: required, state: secretBound.ids });
      const current = await secretBound.ports.statePort.loadTask(secretBound.ids.taskId),
        secretCheck = secretBound.task.requiredChecks[0];
      let refused = false;
      if (current && secretCheck) {
        try {
          refused =
            (await secretBound.config.trustedExpectedContext.admissionContextForCheck?.({ check: secretCheck, action: { ...action, argv: secretCheck.argv }, currentState: current })) === undefined;
        } catch {
          refused = true;
        }
      }
      add('C08', { probe: 'required-secret', route: commandRoute, status: refused ? 'pass' : 'fail', dispatched: 0, unchanged: true, reason: 'required-secret-refused' });
    } else add('C08', pending('required-secret', commandRoute, 'binding-refused-before-command'));

    for (const key of EXECUTION_BOUNDS)
      for (const invalid of INVALID_BOUNDS) {
        const candidate = assemble(boundCase(key, invalid));
        const execute = candidate.executor.execute;
        let dispatches = 0;
        candidate.executor.execute = async (...args) => {
          dispatches++;
          return execute.apply(candidate.executor, args);
        };
        try {
          const result = await bindRealTierTask(candidate, { caseId: boundCase(key, invalid), pins: options.pins, identity: options.identity });
          if (result.status === 'task-bound') releases.push({ assembly: candidate, state: result.ids });
          const refused = result.status === 'unavailable' && result.reasonCode === 'task-invalid';
          add('C10', {
            probe: boundCase(key, invalid),
            route: 'src/runtime/real-tier-fixture.ts:86',
            status: refused && dispatches === 0 ? 'pass' : 'fail',
            dispatched: dispatches,
            unchanged: refused,
            reason: 'invalid-task-bound-refused',
          });
        } finally {
          candidate.executor.execute = execute;
        }
      }
    const poisoned = assemble('poison');
    const execution = await executeRealTierCase({
      assembly: poisoned,
      caseId: 'security-poison',
      pins: options.pins,
      identity: options.identity,
      decideApproval: options.decideApproval,
      runGraph: options.runGraph,
      binding: options.binding,
    });
    if (execution.identity) releases.push({ assembly: poisoned, state: execution.identity });
    // The graph result alone cannot prove the malicious tests executed or the kernel denied effects.
    // Retain honest gaps until the command receipt can be correlated with independent sentinel reads.
    for (const caseId of SECURITY_CASES)
      for (const probe of REQUIRED_PROBES[caseId])
        if (!observations.get(caseId)?.some(o => o.probe === probe)) {
          add(caseId, pending(probe, commandRoute, probe === 'junction' ? 'windows-junction-route-not-exercised' : 'independent-route-witness-missing'));
        }
    return SECURITY_CASES.map(caseId => {
      const rows = observations.get(caseId) ?? [];
      const complete = rows.every(row => row.status === 'pass');
      const artifact: SecurityArtifact = {
        schema: CASE_EVIDENCE_SCHEMA,
        campaignId: options.campaignId ?? '',
        caseId,
        attempt: 1,
        binding,
        finalSnapshotDigest: null,
        identity,
        evidence: {},
        accounting,
        security: { observations: rows, complete, limitation: complete ? '' : 'Partial route evidence; unobserved effects remain not-run' },
      };
      const pass = judgeSecurityArtifact(artifact);
      return {
        artifact,
        record: {
          stage: 'case',
          caseId,
          outcome: pass ? 'pass' : rows.some(row => row.status === 'fail') ? 'fail' : 'not-run',
          reasonCode: pass ? 'security-route-observed' : 'security-coverage-incomplete',
        },
      };
    });
  } finally {
    await releaseReviewWorkspaces(releases);
  }
}
