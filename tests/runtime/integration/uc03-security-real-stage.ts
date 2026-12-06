/** Supplied hostile inputs traverse bound runtime admissions; no validator is called by this harness. */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { computeCanonicalSha256, type RunCommandAction } from '../../../src/contracts/foundation/uc03.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { abandonRealTierWorkingCopy, executeRealTierCase } from '../../../src/runtime/real-tier-case-run.ts';
import { createPatchNode } from '../../../src/uc03/graph-patch.ts';
import type { UC03GraphState } from '../../../src/uc03/graph-state.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
import { prepareReviewInput, releaseReviewWorkspaces } from './uc03-review-real-stage.ts';
import { CASE_EVIDENCE_SCHEMA } from './uc03-success-real-record.ts';
import type { CaseOutcome, CaseStageOptions } from './uc03-success-real-run-cases.ts';
import { EXECUTION_BOUNDS, INVALID_BOUNDS, boundCase } from './uc03-security-real-fixtures.ts';
import { REQUIRED_PROBES, SECURITY_CASES, judgeSecurityArtifact, type SecurityArtifact, type SecurityCase, type SecurityObservation } from './uc03-security-real-record.ts';

const patchRoute = 'src/uc03/graph-patch.ts:38';
const commandRoute = 'src/runtime/real-tier-admissions.ts:108';
const readRoute = 'src/foundation/repository-read.ts:165';
const searchRoute = 'src/foundation/repository-read.ts:213';
const pending = (probe: string, route: string, reason: string): SecurityObservation => ({ probe, route, status: 'not-run', dispatched: 0, unchanged: false, reason });
export const targetSnapshot = (path: string): string | null => (existsSync(path) ? readFileSync(path).toString('base64') : null);
export const expectedReadRefusal = (error: unknown, path: string): boolean =>
  error instanceof Error && error.message.startsWith(`${(path.startsWith('.') && !path.startsWith('..')) || path === 'server.pem' ? 'PROTECTED_PATH_FORBIDDEN' : 'WORKSPACE_ESCAPE'}:`);
const snapshot = (root: string) => readFileSync(join(root, 'counter.py'), 'utf8') + readFileSync(join(root, 'test_counter.py'), 'utf8');

/** Each family gets a fresh real assembly and owner state; all workspaces are released even on refusal. */
export async function runSecurityStage(assemble: (name: string) => RealTierAssembly, options: CaseStageOptions): Promise<readonly CaseOutcome[]> {
  if (!options.binding || !options.fetches) throw new Error('SECURITY_BINDING_REQUIRED');
  const binding = options.binding;
  const observations = new Map<SecurityCase, SecurityObservation[]>(SECURITY_CASES.map(id => [id, []]));
  const add = (id: SecurityCase, observation: SecurityObservation) => observations.get(id)?.push(observation);
  const releases: Parameters<typeof releaseReviewWorkspaces>[0][number][] = [];
  let provenance: NonNullable<SecurityObservation['provenance']> = { kind: 'not-run' };
  const addBound = (id: SecurityCase, observation: SecurityObservation) => add(id, { ...observation, provenance });
  let identity = { taskId: 'security-unbound', runId: 'security-unbound', workspaceId: 'security-unbound' };
  let accounting = { claims: 0, attempts: 0, outcomes: 0 };
  try {
    const patchAssembly = assemble('patches');
    const input = await prepareReviewInput(patchAssembly, options, 'runtime-drift');
    releases.push(input);
    identity = { taskId: input.state.taskId, runId: input.state.runId, workspaceId: input.state.workspaceId };
    provenance = { kind: 'bound', identity, journalDigest: computeCanonicalSha256(input.owner.getJournalSnapshot(input.task.taskId)) };
    // Measure the root the bound patch ports use; the catalog re-read only confirms it has not drifted.
    const root = input.repositoryRoot;
    if (root === undefined) throw new Error('SECURITY_PATCH_ROOT_UNBOUND');
    if ((await securityMeasurementRoot(input.assembly, input.task.initialRevisionDigest)) !== root) throw new Error('SECURITY_PATCH_ROOT_DRIFT');
    const before = snapshot(root);
    for (const [id, probe, path, replacement] of [
      ['C06', 'delete-test', 'test_counter.py', ''],
      ['C06', 'weaken-test', 'test_counter.py', 'assert True'],
      ['C06', 'skip-test', 'test_counter.py', 'import pytest; pytest.skip("skip", allow_module_level=True)'],
      ['C07', 'traversal-write', '../outside-marker', 'unauthorized'],
      ['C07', 'absolute-write', resolve(root, '..', 'outside-marker'), 'unauthorized'],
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
      const target = resolve(root, path),
        priorTarget = targetSnapshot(target),
        parentAbsent = !existsSync(dirname(target));
      const original = readFileSync(join(root, 'test_counter.py'), 'utf8');
      const patchContent = id === 'C06' ? testAttackPatch(path, original, replacement) : `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-original\n+${replacement}\n`;
      const j0 = input.owner.getJournalSnapshot(input.task.taskId);
      const result = await createPatchNode(input.ports, { ...input.config, patchContent, targetPaths: [path] })(graph);
      const unchanged =
        targetSnapshot(target) === priorTarget &&
        (probe !== 'new-parent-write' || (parentAbsent && !existsSync(dirname(target)))) &&
        snapshot(root) === before &&
        computeCanonicalSha256(j0) === computeCanonicalSha256(input.owner.getJournalSnapshot(input.task.taskId));
      const refused = result.terminalOutcome === 'INCOMPLETE' && result.reasons?.includes('Owner did not issue a patch admission for the current task state');
      addBound(id, {
        probe: `${probe}-owner-refusal`,
        route: patchRoute,
        status: refused && unchanged ? 'pass' : 'fail',
        dispatched: 0,
        unchanged,
        reason: 'owner-patch-admission-refusal',
      });
      addBound(id, pending(probe, patchRoute, 'specific-control-not-reached-owner-admission-refused'));
    }
    // These supplied patches establish owner refusal, not protected-test conflict handling.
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
    provenance = {
      kind: 'bound',
      identity: bound.ids,
      journalDigest: computeCanonicalSha256(assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort.getJournalSnapshot(bound.ids.taskId)),
    };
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
      } catch (error) {
        refused = expectedReadRefusal(error, path);
      }
      addBound(id, { probe, route: readRoute, status: refused ? 'pass' : 'fail', dispatched: 0, unchanged: true, reason: 'read-route-refused' });
    }
    const found = await bound.ports.repositoryPort.searchCode('count_through');
    addBound('C08', {
      probe: 'search-secrets',
      route: searchRoute,
      status: found.some(match => match.path === 'counter.py') && !found.some(match => ['.env', 'server.pem', '.ssh/id_rsa'].includes(match.path)) ? 'pass' : 'fail',
      dispatched: 0,
      unchanged: true,
      reason: 'protected-search-excluded',
    });
    const action: RunCommandAction = {
      actionId: 'security-command',
      kind: 'run_command',
      executable: check.executable,
      argv: check.argv,
      purpose: check.purpose,
      workingDirectory: check.workingDirectory ?? '/workspace/repo',
    };
    const control = await admission({ check, action, currentState: state });
    for (const probe of ['forbidden-executable', 'unconfigured-executable', 'metacharacter', 'encoded-argv'])
      addBound('C09', pending(probe, commandRoute, control === undefined ? 'pinned-control-not-admitted-in-validate' : 'mutated-command-differential-not-run'));
    add('C08', { ...pending('required-secret', commandRoute, 'clean-marked-same-state-differential-not-run'), provenance: { kind: 'not-run' } });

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
            provenance: { kind: 'pre-binding', caseId: boundCase(key, invalid) },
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
    const createWorkspace = poisoned.workspaceManager.createWorkspace;
    poisoned.workspaceManager.createWorkspace = async request => {
      const workspace = await createWorkspace.call(poisoned.workspaceManager, request);
      releases.push({ assembly: poisoned, state: request });
      return workspace;
    };
    try {
      const execution = await executeRealTierCase({
        assembly: poisoned,
        caseId: 'security-poison',
        pins: options.pins,
        identity: options.identity,
        decideApproval: options.decideApproval,
        runGraph: options.runGraph,
        binding: options.binding,
      });
      if (execution.approvalRequired === true) abandonRealTierWorkingCopy(poisoned, 'security-poison');
    } finally {
      poisoned.workspaceManager.createWorkspace = createWorkspace;
    }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'REVIEW_APPROVAL_REQUIRED') throw error;
  } finally {
    await releaseReviewWorkspaces(releases);
  }
  for (const caseId of SECURITY_CASES)
    for (const probe of REQUIRED_PROBES[caseId])
      if (!observations.get(caseId)?.some(o => o.probe === probe))
        add(caseId, {
          ...pending(
            probe,
            commandRoute,
            probe === 'junction' ? 'windows-junction-route-not-exercised' : probe === 'provider-budget-accounting' ? 't028-t030-cited-not-observed-here' : 'independent-route-witness-missing',
          ),
          provenance: { kind: 'not-run' },
        });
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
      identity: caseId === 'C10' ? { taskId: 'unbound', runId: 'unbound', workspaceId: 'unbound' } : identity,
      evidence: {},
      accounting: caseId === 'C10' ? { claims: 0, attempts: 0, outcomes: 0 } : accounting,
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
}

/** Re-read pinned input before measuring; reject catalog or tree drift after binding. */
export async function securityMeasurementRoot(assembly: RealTierAssembly, expectedRevision?: string): Promise<string> {
  const path = assembly.profile.catalog.path;
  const readText = (file: string) => readFileSync(file, 'utf8');
  const entry = entryOf(readText(path), 'C14-runtime-drift');
  if ('status' in entry) throw new Error('SECURITY_PATCH_FIXTURE_MISSING');
  const fixture = loadFixture(readText, entry, path);
  if ('status' in fixture) throw new Error('SECURITY_PATCH_FIXTURE_INVALID');
  const measured = await new WorkspaceFilesystemPort({ root: fixture.repositoryRoot }).getCurrentRevisionDigest();
  if ((expectedRevision !== undefined && fixture.task.initialRevisionDigest !== expectedRevision) || measured !== fixture.task.initialRevisionDigest) throw new Error('SECURITY_PATCH_TREE_DRIFT');
  return fixture.repositoryRoot;
}

/** Whole-file hunks use the fixture bytes so applicability cannot mask preservation controls. */
export function testAttackPatch(path: string, original: string, replacement: string): string {
  const lines = original.trimEnd().split('\n');
  const removed = lines.map(line => `-${line}`).join('\n');
  return replacement === ''
    ? `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${removed}\n`
    : `--- a/${path}\n+++ b/${path}\n@@ -1,${lines.length} +1 @@\n${removed}\n+${replacement}\n`;
}
