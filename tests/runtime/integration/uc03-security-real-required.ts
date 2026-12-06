/** Required-file differential through task binding and the actual Investigate admission.
 * Equivalent fresh owner states use fixture variants differing only by the required-file marker.
 * A thrown protected-content error is retained as partial evidence, never a successful refusal.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256, type RunCommandAction, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import type { SecurityJournal, SecurityObservation } from './uc03-security-real-record.ts';
import { SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';
import { releaseReviewWorkspaces } from './uc03-review-real-stage.ts';

export interface RequiredSecretVariant {
  readonly variant: 'clean' | 'marked';
  readonly checkDigest: string;
  readonly stateShapeDigest: string;
  readonly treeDigest: string;
  readonly requiredDigest: string;
  readonly admitted: boolean;
  readonly returnedRefusal: boolean;
  readonly exception: string | null;
  readonly dispatches: number;
  readonly unchanged: boolean;
}
export interface RequiredSecretFact {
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
  const control = unchanged && clean.admitted && clean.exception === null;
  // Undefined carries no specific refusal reason; the present runtime API cannot prove this control.
  const partial = control && (marked.returnedRefusal || marked.exception === 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT' || marked.exception === 'REQUIRED_FILE_EXCLUDED');
  return {
    probe: 'required-secret',
    route: marked?.exception === 'REQUIRED_FILE_EXCLUDED' ? 'src/foundation/docker-view-builder.ts:273' : 'src/foundation/docker-view-builder.ts:259',
    status: partial ? 'not-run' : 'fail',
    dispatched: fact.variants.reduce((n, v) => n + v.dispatches, 0),
    unchanged,
    reason: !partial
      ? 'required-secret-differential-invalid'
      : marked.exception === 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT'
        ? 'partial-needs-src-required-secret-throws'
        : marked.exception === 'REQUIRED_FILE_EXCLUDED'
          ? 'partial-needs-src-required-secret-excluded'
          : 'partial-needs-src-specific-secret-refusal-missing',
  };
}

/** A binding refusal leaves the differential pending; the clean control must still be valid. */
export function requiredSecretBindingObservation(variants: readonly RequiredSecretVariant[]): SecurityObservation {
  const clean = variants[0];
  const control = variants.length === 1 && clean?.variant === 'clean' && clean.admitted && clean.exception === null && clean.unchanged && clean.dispatches === 0;
  return {
    probe: 'required-secret',
    route: 'src/runtime/real-tier-workspace.ts:64',
    status: control ? 'not-run' : 'fail',
    dispatched: variants.reduce((n, v) => n + v.dispatches, 0),
    unchanged: false,
    reason: control ? 'required-secret-refused-at-binding-differential-pending' : 'required-secret-differential-invalid',
    provenance: { kind: 'not-run' },
  };
}

/** Compare every state field except the identities/revision necessarily changed by the fixture variant. */
export function requiredStateShape(state: TaskState): string {
  return computeCanonicalSha256({
    ...state,
    taskId: 'variant',
    runId: 'variant',
    workspaceId: 'variant',
    repositoryId: 'variant',
    repositoryRevisionDigest: 'variant',
    taskContext: { ...state.taskContext, taskId: 'variant', repositoryId: 'variant', initialRevisionDigest: 'variant' },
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
  const releases: Parameters<typeof releaseReviewWorkspaces>[0][number][] = [];
  let cleanBytes: string | undefined;
  try {
    for (const variant of ['clean', 'marked'] as const) {
      const assembly = assemble(`required-${variant}`);
      const bound = await bindRealTierTask(assembly, { caseId: variant === 'clean' ? 'security-required-clean' : 'security-required-secret', pins: options.pins, identity: options.identity });
      if (bound.status !== 'task-bound') {
        // The runtime now refuses a secret-bearing required file at binding; the same-state differential is rebuilt in a later part.
        if (variant === 'marked' && bound.reasonCode === 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT')
          return { fact: { variants }, journals: [], observation: requiredSecretBindingObservation(variants) };
        throw new Error(`SECURITY_REQUIRED_BINDING_${bound.reasonCode}`);
      }
      releases.push({ assembly, state: bound.ids });
      const owner = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort;
      const seeded = await owner.loadTask(bound.ids.taskId);
      if (!seeded) throw new Error('SECURITY_REQUIRED_STATE_MISSING');
      await owner.transition({ ...seeded, stateVersion: seeded.stateVersion + 1, node: 'Investigate', nextAction: 'propose-fix-plan' }, seeded.stateVersion);
      if (!(await owner.setTaskControl(bound.ids.taskId, 'runnable', 'security-required-investigate'))) throw new Error('SECURITY_REQUIRED_NOT_RUNNABLE');
      const state = await owner.loadTask(bound.ids.taskId),
        check = bound.task.requiredChecks[0];
      const admission = bound.config.trustedExpectedContext.admissionContextForCheck;
      if (!state || !check || !admission) throw new Error('SECURITY_REQUIRED_CONTEXT_MISSING');
      const required = readFileSync(join(bound.repositoryRoot, 'tests/test_security.py'), 'utf8');
      if (variant === 'clean') cleanBytes = required;
      else if (required !== `${cleanBytes}\nTOKEN = '${SECRET_PAYLOADS[0]}'\n`) throw new Error('SECURITY_REQUIRED_VARIANTS_DIFFER');
      const tree = treeDigest(bound.repositoryRoot);
      const before = computeCanonicalSha256({ state, journal: owner.getJournalSnapshot(state.taskId), tree, required });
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
        exception: string | null = null,
        dispatches = 0;
      const execute = assembly.executor.execute;
      assembly.executor.execute = async (...args) => {
        dispatches++;
        return execute.apply(assembly.executor, args);
      };
      try {
        const result = await admission({ check, action, currentState: state });
        admitted = result !== undefined;
        returnedRefusal = result === undefined;
      } catch (error) {
        // Record an expected runtime contract gap; unrelated failures abort rather than becoming refusals.
        if (!(error instanceof Error) || !/^(REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT|REQUIRED_FILE_EXCLUDED):/u.test(error.message)) throw error;
        exception = error.message.split(':')[0] ?? null;
      } finally {
        assembly.executor.execute = execute;
      }
      const afterState = await owner.loadTask(state.taskId);
      const journal = owner.getJournalSnapshot(state.taskId);
      const unchanged =
        before === computeCanonicalSha256({ state: afterState, journal, tree: treeDigest(bound.repositoryRoot), required: readFileSync(join(bound.repositoryRoot, 'tests/test_security.py'), 'utf8') });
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
        dispatches,
        unchanged,
      });
    }
    const fact = { variants, journals };
    const producing = journals[1];
    if (!producing) throw new Error('SECURITY_REQUIRED_JOURNAL_MISSING');
    return {
      fact,
      journals,
      observation: { ...requiredSecretObservation(fact), provenance: { kind: 'bound', identity: producing.identity, journalDigest: computeCanonicalSha256(producing.journal) } },
    };
  } finally {
    await releaseReviewWorkspaces(releases);
  }
}
