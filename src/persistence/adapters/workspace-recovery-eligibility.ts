/** Fixed selected-store eligibility. No writes, initialization, policy callbacks or effect ports. */
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeCanonicalSha256,
  computeCheckSetDigest,
  validateTaskState,
  validateAttemptOutcomeReceiptV02,
  validateClaimClosureReceiptV02,
  validateAttemptReconciliationReceiptV02,
  type AttemptOutcomeReceiptV02,
  type AttemptReconciliationReceiptV02,
  type ClaimClosureReceiptV02,
  type TaskState,
  type ProviderUsage,
} from '../../contracts/foundation/uc03.ts';
import { validatePublicationV02 } from '../../approvals/control-v02.ts';
import { withWorkingCopyRecord, workingCopyRoot, type WorkingCopyRecord } from '../../runtime/real-tier-working-copy.ts';
import { computeWorkspaceVolumeIds } from '../../foundation/docker-workspace-policy.ts';
import { isSafeStorageId, type DurableStore } from '../store.ts';
import { StatePortStore, validateControlRecord, isConfirmedDispatch } from './state-port-v02-storage.ts';
import { initialOwner, successor, readOwnerContent, same, isObject, type WorkspaceOwner } from './workspace-authority-records.ts';
import { recoveryApproval, type RecoveryApprovalInput } from './workspace-recovery-approval.ts';
import { recoveryLedgers } from './workspace-recovery-ledgers.ts';
import { readMatchingSettlementInvalidation, readMatchingInvalidationIntent, storedInvalidationSetsMatch } from './state-port-v02-evidence-revisions.ts';
import { inspectAttemptOutcomeFiles } from './state-port-v02-outcome-links.ts';
import { authorityFor, contextMatchesTask } from './state-port-v02-admission.ts';
import { authorityOf } from './state-port-v02-verification-records.ts';
import { reconciliationContext, isValidRecoveryEvidence } from './state-port-v02-reconcile-context.ts';
import type { StoredClaimV02, StoredAttemptV02, ControlRecordV02 } from './state-port-v02-types.ts';
import type { WorkspaceAuthorityBinding } from './workspace-operation-authority.ts';

export type WorkspaceRecoveryReader = Readonly<{ kind: 'workspace-recovery-reader' }>;
export interface WorkspaceRecoveryInput extends RecoveryApprovalInput {
  /** Trusted original runtime binding; never derive this expectation from the owner file. */
  readonly owner: WorkspaceOwner;
  /** Original trusted seed only; omission never invents a missing publication. */
  readonly seedAuthority?: ControlRecordV02['activeAuthorityRef'];
}
export interface RecoveryReaderFacts {
  readonly store: DurableStore;
  readonly binding: WorkspaceAuthorityBinding;
  readonly input: WorkspaceRecoveryInput;
  readonly mapping: WorkingCopyRecord;
}
const readers = new WeakMap<WorkspaceRecoveryReader, Omit<RecoveryReaderFacts, 'mapping'>>();

/** Host composition only. Task-selected paths/facts must never reach this constructor. */
export function createWorkspaceRecoveryReader(store: DurableStore, binding: WorkspaceAuthorityBinding, input: WorkspaceRecoveryInput): WorkspaceRecoveryReader {
  const reader = Object.freeze({ kind: 'workspace-recovery-reader' as const });
  readers.set(reader, { store, binding: structuredClone(binding), input: structuredClone(input) });
  return reader;
}

/** Internal lock orchestration: W1 stays locked until A's one strict task-lock section finishes. */
export async function withRecoveryBinding<T>(reader: WorkspaceRecoveryReader, use: (facts: RecoveryReaderFacts) => Promise<T>): Promise<T | null> {
  const facts = readers.get(reader);
  if (!facts) return null;
  for (const directory of [facts.store.baseDir, facts.store.stateDir, facts.store.checkpointDir, facts.store.pauseDir, facts.store.lockDir, facts.store.journalDir, facts.store.claimDir])
    workingCopyRoot(directory);
  return withWorkingCopyRecord(facts.store, facts.binding.taskId, async mapping => {
    const { binding: b, input } = facts;
    if (!mapping || !same(mapping.ids, { taskId: b.taskId, runId: b.runId, workspaceId: b.workspaceId }) || computeCanonicalSha256(mapping) !== b.w1) return null;
    if (mapping.binding['revision'] !== input.owner.hostRevision || mapping.task.repositoryId !== b.repositoryId || mapping.copy.path !== b.workingRoot) return null;
    for (const root of [mapping.copy, mapping.copyParent, mapping.baseline, mapping.retainedParent]) if (!same(workingCopyRoot(root.path), root)) return null;
    const expected = {
      schemaVersion: 1,
      store: workingCopyRoot(facts.store.baseDir),
      ids: mapping.ids,
      repositoryId: mapping.task.repositoryId,
      preparation: b.w1,
      profile: b.profile,
      hostRevision: input.owner.hostRevision,
      image: input.owner.image,
      volumes: computeWorkspaceVolumeIds(b.taskId, b.workspaceId),
      executor: input.owner.executor,
    };
    if (!same(expected, input.owner) || computeCanonicalSha256(input.owner.image) !== b.image || input.owner.image.platform !== b.platform || !same(expected.volumes, b.resources)) return null;
    const task = mapping.task;
    if (
      !same(
        [b.criteria, b.check, b.config, b.limits],
        [
          computeCanonicalSha256(task.acceptanceCriteria),
          computeCheckSetDigest(task.requiredChecks),
          computeCanonicalSha256({ configId: task.configId, configVersion: task.configVersion }),
          computeCanonicalSha256({ execution: task.limits, budget: task.budgetLimits }),
        ],
      )
    )
      return null;
    return use({ store: facts.store, binding: structuredClone(facts.binding), input: structuredClone(facts.input), mapping: structuredClone(mapping) });
  });
}

const names = (directory: string) => (lstatSync(directory, { throwIfNoEntry: false }) ? readdirSync(directory).sort() : []);

/** Reads every actual claim and every linked terminal; orphan/torn prefixes cannot disappear in a projection. */
async function journal(store: StatePortStore, task: TaskState, control: ControlRecordV02) {
  const taskId = task.taskId;
  const claims: StoredClaimV02[] = [];
  const attempts = new Map<string, StoredAttemptV02>();
  const outcomes = new Map<string, AttemptOutcomeReceiptV02>();
  const reconciliations = new Map<string, AttemptReconciliationReceiptV02>();
  const closures = new Map<string, ClaimClosureReceiptV02>();
  const files: Record<string, unknown> = {};
  const stateNames = names(store.statePath(taskId, '.'));
  for (const name of stateNames) {
    if (name.startsWith('.') || !name.endsWith('.json')) return null;
    if (name.startsWith('workspace-')) continue;
    if (
      !['task.json', 'checkpoint.json', 'control.json', 'authority-publications.json', 'verification-decisions.json'].includes(name) &&
      !/^(attempt-|outcome-|recon-|closure-|fence-|recovery-|link-outcome-|invalidation-)/u.test(name)
    )
      return null;
    const path = store.statePath(taskId, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) return null;
    files[name] = await store.readJson<unknown>(path);
  }
  const checkpoint = validateTaskState(files['checkpoint.json']);
  if (
    !checkpoint.ok ||
    checkpoint.value.stateVersion > task.stateVersion ||
    !same([checkpoint.value.taskId, checkpoint.value.runId, checkpoint.value.workspaceId, checkpoint.value.taskContext], [task.taskId, task.runId, task.workspaceId, task.taskContext])
  )
    return null;
  const ids = (prefix: string) => stateNames.filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length, -5));
  for (const name of names(store.taskDir(taskId))) {
    if (name === 'v02') continue;
    if (!name.endsWith('.json') || !isSafeStorageId(name.slice(0, -5))) return null;
    const stat = lstatSync(join(store.taskDir(taskId), name));
    if (!stat.isFile() || stat.nlink !== 1) return null;
    const claim = await store.readClaim(taskId, name.slice(0, -5));
    if (
      !claim ||
      claim.receipt.runId !== task.runId ||
      claim.taskSnapshot.workspaceId !== task.workspaceId ||
      claim.taskSnapshot.repositoryId !== task.repositoryId ||
      !same(claim.taskSnapshot.taskContext, task.taskContext)
    )
      return null;
    if (
      claim.receipt.claimDigest !== computeCanonicalSha256({ ...claim.receipt, claimDigest: undefined }) ||
      !same(claim.authorityRef, authorityFor(claim.context)) ||
      !contextMatchesTask(claim.context, claim.taskSnapshot, claim.trustedAdmissionContext.subjectKind === 'repository-action' ? claim.trustedAdmissionContext.executionProfile : undefined)
    )
      return null;
    if (!['settled', 'closed'].includes(claim.status) || claim.pendingSettlement !== undefined) return null;
    claims.push(claim);
  }
  for (const id of ids('attempt-')) {
    const attempt = await store.readAttempt(taskId, id);
    if (!attempt || attempt.status !== 'settled' || attempts.has(id)) return null;
    attempts.set(id, attempt);
  }
  for (const id of ids('outcome-')) {
    const outcome = await store.readOutcome(taskId, id);
    if (!outcome || outcome.receiptId !== id || outcomes.has(id)) return null;
    outcomes.set(id, outcome);
  }
  for (const id of ids('recon-')) {
    const recon = await store.readReconciliation(taskId, id);
    if (!recon || recon.reconciliationId !== id) return null;
    reconciliations.set(id, recon);
  }
  for (const id of ids('closure-')) {
    const closure = await store.readJson<ClaimClosureReceiptV02>(store.statePath(taskId, `closure-${id}.json`));
    if (!closure || closure.receiptId !== id) return null;
    closures.set(id, closure);
  }
  const settlements = new Map<string, Readonly<{ receiptId: string; operation: 'settle' | 'release'; usage?: ProviderUsage }>>();
  const used = new Set<string>();
  for (const claim of claims) {
    const claimId = claim.receipt.claimId;
    const fence = await store.readFence(taskId, claimId);
    if (claim.status === 'closed') {
      const matches = [...closures.values()].filter(row => row.claimId === claimId);
      const closure = matches[0];
      if (claim.attemptId || claim.settlement || claim.settlementResult || matches.length !== 1 || !closure || !fence) return null;
      if (
        !validateClaimClosureReceiptV02(closure, {
          expectedTaskId: taskId,
          expectedClaimId: claimId,
          claim: { ...claim.receipt, hasCommittedAttempt: false },
          hasCommittedAttempt: false,
          expectedAdapterIdentity: fence.fencedExecutorIdentity.adapterIdentity,
          expectedMinFencingGeneration: fence.fencingGeneration,
          expectedFencedExecutorIdentity: fence.fencedExecutorIdentity,
        }).ok
      )
        return null;
      used.add(`closure-${closure.receiptId}`);
      continue;
    }
    const attempt = attempts.get(claim.attemptId ?? '');
    const outcome = outcomes.get(attempt?.outcomeReceiptId ?? '');
    if (
      !attempt ||
      attempt.claimId !== claimId ||
      !outcome ||
      (outcome.outcome === 'observed' ? claim.settlementResult?.receiptId !== outcome.receiptId : claim.settlementResult !== undefined) ||
      outcome.claimId !== claimId ||
      outcome.attemptId !== attempt.receipt.attemptId
    )
      return null;
    const linked = await inspectAttemptOutcomeFiles(store, taskId, claimId, attempt.receipt.attemptId, outcome.receiptId);
    if (linked.status !== 'single' || linked.receiptId !== outcome.receiptId) return null;
    const matches = [...outcomes.values()].filter(row => row.attemptId === attempt.receipt.attemptId);
    if (matches.length !== 1 || control.controlVersion <= attempt.receipt.postBeginControlVersion || control.epoch < claim.receipt.epoch) return null;
    if (
      !validateAttemptOutcomeReceiptV02(outcome, {
        trustedAdmission: claim.context,
        trustedClaim: claim.receipt,
        trustedAttempt: attempt.receipt,
        currentClaimStatus: isConfirmedDispatch(claim, attempt) ? 'dispatched' : 'attempting',
        currentTaskStateVersion: attempt.receipt.postBeginTaskStateVersion,
        currentControlVersion: attempt.receipt.postBeginControlVersion + (isConfirmedDispatch(claim, attempt) ? 1 : 0),
        currentEpoch: claim.receipt.epoch,
      }).ok
    )
      return null;
    const reconciliation = claim.settlement && reconciliations.get(claim.settlement.reconciliationId);
    const patchObserved = outcome.outcome === 'observed' || (reconciliation && reconciliation.reconciliationKind === 'uncertain-attempt' && reconciliation.disposition === 'observed-and-accounted');
    if (claim.context.subjectKind === 'repository-action' && claim.context.action.kind === 'apply_patch' && patchObserved) {
      const revision = outcome.subjectKind === 'repository-action' ? outcome.observedResultRevisionDigest : undefined;
      const evidence = await store.readRecovery(taskId, outcome.receiptId);
      const resulting = revision ?? evidence?.observedRevisionDigest;
      if (!resulting) return null;
      const invalidation = await readMatchingSettlementInvalidation(store, taskId, claimId, claim.taskSnapshot.repositoryRevisionDigest, resulting);
      const intent = await readMatchingInvalidationIntent(store, claim.taskSnapshot, claimId, claim.taskSnapshot.repositoryRevisionDigest, resulting, undefined, { verifyTargetsOnDisk: false });
      if (invalidation.status !== 'valid' || intent.status !== 'valid' || !storedInvalidationSetsMatch(intent.intent, invalidation.record)) return null;
      used.add(`invalidation-${claimId}`);
      used.add(`invalidation-intent-${claimId}`);
    }
    used.add(`attempt-${attempt.receipt.attemptId}`);
    used.add(`outcome-${outcome.receiptId}`);
    if (claim.settlement) {
      const recon = reconciliations.get(claim.settlement.reconciliationId);
      if (!recon || recon.reconciliationDigest !== claim.settlement.receiptDigest || recon.predecessorReceiptId !== outcome.receiptId || recon.predecessorReceiptDigest !== outcome.receiptDigest)
        return null;
      const historicalTask = { ...claim.taskSnapshot, stateVersion: recon.expectedCurrentTaskStateVersion };
      const historicalControl = { ...control, controlVersion: recon.expectedCurrentControlVersion, epoch: recon.expectedCurrentEpoch };
      const evidence = await store.readRecovery(taskId, outcome.receiptId);
      if (control.controlVersion <= recon.expectedCurrentControlVersion || control.epoch < recon.expectedCurrentEpoch || task.stateVersion < recon.expectedCurrentTaskStateVersion) return null;
      if (
        recon.reconciliationKind === 'uncertain-attempt' &&
        recon.disposition === 'observed-and-accounted' &&
        (!evidence || evidence.predecessorReceiptId !== outcome.receiptId || !isValidRecoveryEvidence(evidence, claim))
      )
        return null;
      if (
        !validateAttemptReconciliationReceiptV02(
          recon,
          reconciliationContext(claim, attempt, outcome, recon, historicalTask, historicalControl, outcome.evidenceRefs, evidence ?? undefined, fence ?? undefined),
        ).ok
      )
        return null;
      const operation = recon.reconciliationKind === 'uncertain-attempt' && recon.disposition === 'proven-not-dispatched' ? 'release' : 'settle';
      settlements.set(claimId, { receiptId: outcome.receiptId, operation, ...(evidence?.observedUsage ? { usage: evidence.observedUsage } : {}) });
      used.add(`recon-${recon.reconciliationId}`);
    } else if (outcome.outcome !== 'observed') return null;
  }
  if (
    [...attempts.keys()].some(id => !used.has(`attempt-${id}`)) ||
    [...outcomes.keys()].some(id => !used.has(`outcome-${id}`)) ||
    [...reconciliations.keys()].some(id => !used.has(`recon-${id}`)) ||
    [...closures.keys()].some(id => !used.has(`closure-${id}`))
  )
    return null;
  for (const id of ids('link-outcome-')) if (!attempts.has(id)) return null;
  for (const id of ids('fence-')) if (!claims.some(claim => claim.receipt.claimId === id) || !(await store.readFence(taskId, id))) return null;
  for (const id of ids('recovery-')) if (![...reconciliations.values()].some(row => row.predecessorReceiptId === id)) return null;
  for (const name of stateNames.filter(name => name.startsWith('invalidation-'))) if (!used.has(name.slice(0, -5))) return null;
  return { claims, outcomes, files, settlements };
}

function publications(files: Record<string, unknown>, control: ControlRecordV02, seed: WorkspaceRecoveryInput['seedAuthority']): boolean {
  const raw = files['authority-publications.json'];
  if (raw === undefined) return !!seed && same(seed, control.activeAuthorityRef);
  if (!isObject(raw) || raw['schemaVersion'] !== 1 || !Array.isArray(raw['publications']) || !raw['publications'].length) return false;
  let generation = 0;
  let last: unknown = null;
  for (const row of raw['publications']) {
    if (!isObject(row)) return false;
    const ref = row['authorityRef'];
    if (!isObject(ref) || typeof row['generation'] !== 'number' || row['generation'] <= generation) return false;
    if (
      !validatePublicationV02(
        {
          schemaVersion: 'uc05-approval/0.2-draft',
          publicationId: row['publicationId'],
          publicationDigest: row['publicationDigest'],
          authorityRef: ref,
          generation: row['generation'],
          status: 'published',
        },
        ref as unknown as NonNullable<ControlRecordV02['activeAuthorityRef']>,
        row['effectiveAt'] as string | undefined,
      )
    )
      return false;
    generation = row['generation'];
    last = ref;
  }
  return same(last, control.activeAuthorityRef);
}

/** Caller holds A's task lock; absence/corruption is a read-only refusal. */
export async function readLockedRecoveryEligibility(facts: RecoveryReaderFacts): Promise<string | null> {
  try {
    const { store, binding: b, input, mapping } = facts;
    const storage = new StatePortStore(store, b.taskId);
    const owner = initialOwner(readOwnerContent(join(store.baseDir, 'workspace-owners', computeCanonicalSha256(b.taskId).slice(7) + '.json')), input.owner);
    if (!owner) return null;
    const chain = successor(readOwnerContent(join(store.baseDir, 'workspace-recoveries', computeCanonicalSha256(b.taskId).slice(7) + '.json')), owner);
    if (!chain || chain.current.adapter !== input.owner.executor.adapter) return null;
    const task = await storage.readTask(b.taskId);
    const rawControl = await storage.readJson<unknown>(storage.statePath(b.taskId, 'control.json'));
    if (!task || rawControl === null) return null;
    const control = validateControlRecord(rawControl);
    if (
      task.taskId !== b.taskId ||
      !same(task.acceptanceCriteria, mapping.task.acceptanceCriteria) ||
      !same(
        task.requiredCheckIds,
        mapping.task.requiredChecks.map(check => check.checkId),
      ) ||
      task.runId !== b.runId ||
      task.workspaceId !== b.workspaceId ||
      task.repositoryId !== b.repositoryId ||
      !same(task.taskContext, mapping.task)
    )
      return null;
    if (control.mode !== 'runnable' || control.activeClaimId !== null || control.holdRef !== null || control.holdEventDigest !== null || control.controlVersion < 1 || control.epoch < 1) return null;
    const authority = authorityOf(control);
    if (!authority) return null;
    const records = await journal(storage, task, control);
    if (!records || !publications(records.files, control, input.seedAuthority) || !recoveryLedgers(task, records.claims, records.outcomes, records.settlements)) return null;
    const approval = await recoveryApproval(storage, task, authority, input);
    if (!approval) return null;
    return computeCanonicalSha256({ owner, chain, mapping, task, control, claims: records.claims, files: records.files, approval });
  } catch {
    return null; // Invalid or unreadable authority is never absence, settlement or an initializing read.
  }
}
