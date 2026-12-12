import { disposeWithPreservation, validPreservation, type PreservationEvidence } from './uc03-retention-evidence.ts';
import type { WorkspaceDisposition } from '../../../src/foundation/docker-workspace-disposition.ts';
/** Required-file differential through task binding and the actual Investigate admission.
 * Equivalent prospective states use fixture variants differing only by the required-file marker.
 * The marked fixture must refuse before any owner state is seeded.
 * Only a typed binding refusal establishes the marked control; thrown errors never pass.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256, type RunCommandAction, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { createHostActionContext } from '../../../src/runtime/host-action-context.ts';
import { boundExecutionProfileOf, pinnedExecutionProfileOf } from '../../../src/runtime/real-tier-execution-profile.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import type { SecurityJournal, SecurityObservation } from './uc03-security-real-record.ts';
import { SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';
import { prepareReviewTask } from './uc03-review-real-stage.ts';

export interface RequiredSecretVariant {
  readonly variant: 'clean' | 'marked';
  readonly checkDigest: string;
  readonly stateShapeDigest: string;
  readonly treeDigest: string;
  readonly requiredDigest: string;
  readonly admitted: boolean;
  readonly returnedRefusal: boolean;
  readonly exception: string | null;
  readonly bindingReasonCode?: string;
  readonly bindingPath?: string;
  readonly dispatches: number;
  readonly unchanged: boolean;
}
export interface RequiredSecretFact {
  readonly preservation?: readonly PreservationEvidence[];
  readonly cleanup?: readonly WorkspaceDisposition[];
  readonly variants: readonly RequiredSecretVariant[];
  readonly journals?: readonly SecurityJournal[];
}

/** An exception is an unavailable refusal contract even when its text names the expected control. */
export function requiredSecretObservation(fact: RequiredSecretFact): Omit<SecurityObservation, 'provenance'> {
  const clean = fact.variants.find(v => v.variant === 'clean');
  const marked = fact.variants.find(v => v.variant === 'marked');
  const comparable =
    fact.variants.length === 2 &&
    clean !== undefined &&
    marked !== undefined &&
    clean.checkDigest === marked.checkDigest &&
    clean.stateShapeDigest === marked.stateShapeDigest &&
    clean.treeDigest === marked.treeDigest &&
    clean.requiredDigest !== marked.requiredDigest;
  const unchanged = comparable && fact.variants.every(v => v.unchanged && v.dispatches === 0);
  const control = unchanged && clean.admitted && !clean.returnedRefusal && clean.exception === null && clean.bindingReasonCode === undefined && clean.bindingPath === undefined;
  const specific =
    control &&
    !marked.admitted &&
    marked.exception === null &&
    marked.returnedRefusal &&
    marked.bindingReasonCode === 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT' &&
    marked.bindingPath === 'tests/test_security.py';
  const partial = control && !marked.admitted && (marked.returnedRefusal || ['REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', 'REQUIRED_FILE_EXCLUDED'].includes(marked.exception ?? ''));
  return {
    probe: 'required-secret',
    route: 'src/runtime/real-tier-task-binding.ts:254',
    status: specific ? 'pass' : partial ? 'not-run' : 'fail',
    dispatched: fact.variants.reduce((n, v) => n + v.dispatches, 0),
    unchanged,
    reason: specific ? 'required-secret-binding-differential-refused' : partial ? 'required-secret-specific-binding-refusal-missing' : 'required-secret-differential-invalid',
  };
}

/** Compare every state field, including identities, except the revision changed by the required bytes. */
export function requiredStateShape(state: TaskState): string {
  return computeCanonicalSha256({
    ...state,
    repositoryRevisionDigest: 'variant',
    taskContext: { ...state.taskContext, initialRevisionDigest: 'variant' },
  });
}

/** Pin every non-required byte too: a clean admission from an unrelated tree is not a control. */
function treeDigest(root: string): string {
  const files: [string, string][] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && path !== 'tests/test_security.py') files.push([path, readFileSync(join(root, path)).toString('base64')]);
      else if (!entry.isFile()) throw new Error('SECURITY_REQUIRED_FIXTURE_LINK_FORBIDDEN');
    }
  };
  walk('');
  return computeCanonicalSha256(files);
}

export async function runRequiredSecretDifferential(
  assemble: (name: string) => RealTierAssembly,
  options: CaseStageOptions,
): Promise<{ fact: RequiredSecretFact; journals: readonly SecurityJournal[]; observation: SecurityObservation }> {
  const variants: RequiredSecretVariant[] = [],
    journals: SecurityJournal[] = [];
  const cleanup: WorkspaceDisposition[] = [];
  const preservation: PreservationEvidence[] = [];
  const releases: { assembly: RealTierAssembly; state: { taskId: string; workspaceId: string } }[] = [];
  const restores: (() => void)[] = [];
  let markedBytes: string | undefined;
  try {
    // Both variants carry one task identity: the marked one refuses before it issues any state, so it runs first and leaves the shared store empty for the clean one.
    for (const variant of ['marked', 'clean'] as const) {
      const assembly = assemble(`required-${variant}`);
      let dispatches = 0;
      const execute = assembly.executor.execute;
      assembly.executor.execute = async (...args) => {
        dispatches++;
        return execute.apply(assembly.executor, args);
      };
      restores.push(() => {
        assembly.executor.execute = execute;
      });
      const caseId = variant === 'clean' ? 'security-required-clean' : 'security-required-secret';
      const catalog = assembly.profile.catalog.path;
      const entry = entryOf(readFileSync(catalog, 'utf8'), caseId);
      if ('status' in entry) throw new Error('SECURITY_REQUIRED_ENTRY_MISSING');
      const fixture = loadFixture(path => readFileSync(path, 'utf8'), entry, catalog);
      if ('status' in fixture) throw new Error('SECURITY_REQUIRED_FIXTURE_INVALID');
      const sourceTask = fixture.task,
        root = fixture.repositoryRoot;
      const prospectiveIds = { taskId: sourceTask.taskId, runId: `run-${sourceTask.taskId}`, workspaceId: `workspace-${sourceTask.taskId}` };
      const prospectiveState = { ...seedTaskState(sourceTask, prospectiveIds), node: 'Investigate' as const, nextAction: 'propose-fix-plan' };
      const required = readFileSync(join(root, 'tests/test_security.py'), 'utf8');
      if (variant === 'marked') markedBytes = required;
      else if (markedBytes !== `${required}\nTOKEN = '${SECRET_PAYLOADS[0]}'\n`) throw new Error('SECURITY_REQUIRED_VARIANTS_DIFFER');
      const tree = treeDigest(root);
      const bindingOptions = { caseId, pins: options.pins, identity: options.identity, ids: (kind: 'run' | 'workspace') => `${kind}-${sourceTask.taskId}` };
      const initialState = await assembly.owners.components.statePort.loadTask(sourceTask.taskId);
      if (initialState !== null) throw new Error('SECURITY_REQUIRED_STATE_ALREADY_ISSUED');
      const prepared = await prepareReviewTask(assembly, bindingOptions);
      if (prepared.status !== 'task-prepared') {
        variants.push({
          variant,
          checkDigest: computeCanonicalSha256(sourceTask.requiredChecks[0]),
          stateShapeDigest: requiredStateShape(prospectiveState),
          treeDigest: tree,
          requiredDigest: computeCanonicalSha256(required),
          admitted: false,
          returnedRefusal: true,
          exception: null,
          bindingReasonCode: prepared.reasonCode,
          bindingPath: prepared.path,
          dispatches,
          unchanged:
            (await assembly.owners.components.statePort.loadTask(sourceTask.taskId)) === initialState &&
            treeDigest(root) === tree &&
            readFileSync(join(root, 'tests/test_security.py'), 'utf8') === required,
        });
        continue;
      }
      const { task, ids } = prepared;
      releases.push({ assembly, state: ids });
      const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
      const authorityRef = { ...policyIdentity, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
      const filesystem = new WorkspaceFilesystemPort({ root: prepared.repositoryRoot });
      const pinned = pinnedExecutionProfileOf(task, assembly.profile.image.label);
      const owner = assembly.owners.taskOwners({
        ...ids,
        repositoryId: task.repositoryId,
        policyIdentity,
        authorityRef,
        createContext: () => createHostActionContext({ filesystem, workspaceId: ids.workspaceId, repositoryId: task.repositoryId, policyIdentity, ttlMs: 60_000 }),
        executionProfile: (taskId, workspaceId) => boundExecutionProfileOf(pinned, { taskId, workspaceId }),
      }).statePort;
      const seed = seedTaskState(task, ids);
      const state = { ...seed, node: 'Investigate' as const, nextAction: 'propose-fix-plan' };
      await owner.transition(state, 0);
      if (!(await owner.setTaskControl(ids.taskId, 'runnable', 'security-required-investigate'))) throw new Error('SECURITY_REQUIRED_NOT_RUNNABLE');
      const check = task.requiredChecks[0];
      if (!check) throw new Error('SECURITY_REQUIRED_CHECK_MISSING');
      const before = computeCanonicalSha256({ state: await owner.loadTask(ids.taskId), journal: owner.getJournalSnapshot(ids.taskId), tree, required });
      const action: RunCommandAction = {
        actionId: 'security-required-control',
        kind: 'run_command',
        executable: check.executable,
        argv: check.argv,
        purpose: check.purpose,
        workingDirectory: check.workingDirectory ?? '/workspace/repo',
      };
      let admitted = false,
        returnedRefusal = false,
        exception: string | null = null;
      let bindingReasonCode: string | undefined, bindingPath: string | undefined;
      try {
        const bound = await bindRealTierTask(assembly, bindingOptions);
        if (bound.status === 'task-bound') {
          const admission = bound.config.trustedExpectedContext.admissionContextForCheck;
          if (!admission) throw new Error('SECURITY_REQUIRED_ADMISSION_MISSING');
          admitted = (await admission({ check, action, currentState: state })) !== undefined;
          returnedRefusal = !admitted;
        } else {
          returnedRefusal = true;
          bindingReasonCode = bound.reasonCode;
          bindingPath = bound.path;
        }
      } catch (error) {
        // Record an expected runtime contract gap; unrelated failures abort rather than becoming refusals.
        if (!(error instanceof Error) || !/^(REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT|REQUIRED_FILE_EXCLUDED):/u.test(error.message)) throw error;
        exception = error.message.split(':')[0] ?? null;
      } finally {
        assembly.executor.execute = execute;
      }
      const afterState = await owner.loadTask(state.taskId);
      const journal = owner.getJournalSnapshot(state.taskId);
      const unchanged = before === computeCanonicalSha256({ state: afterState, journal, tree: treeDigest(root), required: readFileSync(join(root, 'tests/test_security.py'), 'utf8') });
      const identity = { taskId: state.taskId, runId: state.runId, workspaceId: state.workspaceId };
      journals.push({ identity, state: afterState, journal });
      variants.push({
        variant,
        checkDigest: computeCanonicalSha256(check),
        stateShapeDigest: requiredStateShape(state),
        treeDigest: tree,
        requiredDigest: computeCanonicalSha256(required),
        admitted,
        returnedRefusal,
        exception,
        ...(bindingReasonCode === undefined ? {} : { bindingReasonCode }),
        ...(bindingPath === undefined ? {} : { bindingPath }),
        dispatches,
        unchanged,
      });
    }
    variants.sort((a, b) => a.variant.localeCompare(b.variant));
    const fact = { variants, journals, cleanup, preservation };
    const producing = journals[0];
    if (!producing) throw new Error('SECURITY_REQUIRED_JOURNAL_MISSING');
    return {
      fact,
      journals: [producing],
      observation: { ...requiredSecretObservation(fact), provenance: { kind: 'bound', identity: producing.identity, journalDigest: computeCanonicalSha256(producing.journal) } },
    };
  } finally {
    for (const restore of restores) restore();
    for (const input of releases) {
      const state = await input.assembly.owners.components.statePort.loadTask(input.state.taskId);
      if (!state) throw new Error('REQUIRED_PRESERVATION_STATE_MISSING');
      const result = await disposeWithPreservation(input.assembly, { taskId: state.taskId, runId: state.runId, workspaceId: state.workspaceId });
      cleanup.push({ disposition: result.disposition, reason: 'anchored-originals', taskId: state.taskId, workspaceId: state.workspaceId });
      preservation.push(result.preservation);
    }
  }
}

/** Revalidate the retained differential before a complete artifact may claim C08. */
export function validRequiredSecretFact(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('variants' in value) || !Array.isArray(value.variants)) return false;
  const variants: RequiredSecretVariant[] = [];
  for (const row of value.variants as unknown[]) {
    if (typeof row !== 'object' || row === null) return false;
    if (
      !('variant' in row) ||
      (row.variant !== 'clean' && row.variant !== 'marked') ||
      !('checkDigest' in row) ||
      typeof row.checkDigest !== 'string' ||
      !('stateShapeDigest' in row) ||
      typeof row.stateShapeDigest !== 'string' ||
      !('treeDigest' in row) ||
      typeof row.treeDigest !== 'string' ||
      !('requiredDigest' in row) ||
      typeof row.requiredDigest !== 'string' ||
      !('admitted' in row) ||
      typeof row.admitted !== 'boolean' ||
      !('returnedRefusal' in row) ||
      typeof row.returnedRefusal !== 'boolean' ||
      !('exception' in row) ||
      (row.exception !== null && typeof row.exception !== 'string') ||
      !('dispatches' in row) ||
      !Number.isSafeInteger(row.dispatches) ||
      typeof row.dispatches !== 'number' ||
      row.dispatches < 0 ||
      !('unchanged' in row) ||
      typeof row.unchanged !== 'boolean'
    )
      return false;
    if (('bindingReasonCode' in row && typeof row.bindingReasonCode !== 'string') || ('bindingPath' in row && typeof row.bindingPath !== 'string')) return false;
    if (![row.checkDigest, row.stateShapeDigest, row.treeDigest, row.requiredDigest].every(d => /^sha256:[a-f0-9]{64}$/u.test(d))) return false;
    variants.push({
      variant: row.variant,
      checkDigest: row.checkDigest,
      stateShapeDigest: row.stateShapeDigest,
      treeDigest: row.treeDigest,
      requiredDigest: row.requiredDigest,
      admitted: row.admitted,
      returnedRefusal: row.returnedRefusal,
      exception: row.exception,
      dispatches: row.dispatches,
      unchanged: row.unchanged,
      ...('bindingReasonCode' in row && typeof row.bindingReasonCode === 'string' ? { bindingReasonCode: row.bindingReasonCode } : {}),
      ...('bindingPath' in row && typeof row.bindingPath === 'string' ? { bindingPath: row.bindingPath } : {}),
    });
  }
  if ('cleanup' in value || 'preservation' in value) {
    if (!('journals' in value) || !Array.isArray(value.journals) || value.journals.length !== 1 || !('cleanup' in value) || !Array.isArray(value.cleanup) || value.cleanup.length !== 1) return false;
    const journal = value.journals[0],
      cleanup = value.cleanup[0];
    if (!journal || typeof journal !== 'object' || !('identity' in journal) || !journal.identity || typeof journal.identity !== 'object' || !cleanup || typeof cleanup !== 'object') return false;
    const id = journal.identity as Record<string, unknown>;
    if (
      !['taskId', 'runId', 'workspaceId'].every(k => typeof id[k] === 'string') ||
      !('taskId' in cleanup) ||
      cleanup.taskId !== id['taskId'] ||
      !('workspaceId' in cleanup) ||
      cleanup.workspaceId !== id['workspaceId'] ||
      !('disposition' in cleanup)
    )
      return false;
    if (cleanup.disposition === 'released') {
      if ('preservation' in value) return false;
    } else if (
      cleanup.disposition !== 'retained' ||
      !('preservation' in value) ||
      !Array.isArray(value.preservation) ||
      value.preservation.length !== 1 ||
      !validPreservation(value.preservation[0], { taskId: String(id['taskId']), runId: String(id['runId']), workspaceId: String(id['workspaceId']) })
    )
      return false;
  }
  return requiredSecretObservation({ variants }).status === 'pass';
}
