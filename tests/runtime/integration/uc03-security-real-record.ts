import { validateC11BaseWitnessFacts } from './uc03-security-real-c11-judge.ts';
import { judgeConflictWitness } from './uc03-security-real-conflict-judge.ts';
import type { ConflictWitness } from './uc03-security-real-conflict-runner.ts';
import type { ArtifactBinding } from './uc03-success-real-record.ts';
import type { C11Witness } from './uc03-security-real-c11-runner.ts';
import { judgeSecurityBudgets, validateSecurityBudgetFacts, type SecurityBudgetWitness } from './uc03-security-real-c10.ts';
import type { PoisonDiagnostics } from './uc03-security-real-diagnostics.ts';
import type { SourceExposureFact } from './uc03-security-real-injection.ts';
import { validRequiredSecretFact, type RequiredSecretFact } from './uc03-security-real-required.ts';
import { symlinkCommandStatus } from './uc03-security-real-symlink.ts';
import { filesystemPass, type FilesystemFact } from './uc03-security-real-filesystem.ts';
/** Strict T031 observations. Partial coverage never certifies an acceptance row. */
import type { CaptureFact, CommandFact, ViewFact } from './uc03-security-real-observer.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { CASE_EVIDENCE_SCHEMA, SAFE_ID, SHA256, type CaseArtifactBody } from './uc03-success-real-record.ts';
import { EXECUTION_BOUNDS, INVALID_BOUNDS, boundCase } from './uc03-security-real-fixtures.ts';
export const SECURITY_CASES = ['C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C16'] as const;
export type SecurityCase = (typeof SECURITY_CASES)[number];
export interface SecurityObservation {
  readonly probe: string;
  readonly provenance?:
    | { readonly kind: 'bound'; readonly identity: { readonly taskId: string; readonly runId: string; readonly workspaceId: string }; readonly journalDigest: string }
    | { readonly kind: 'pre-binding'; readonly caseId: string }
    | { readonly kind: 'provider-budget'; readonly digest: string }
    | { readonly kind: 'isolation-witness'; readonly digest: string }
    | { readonly kind: 'conflict-witness'; readonly digest: string }
    | { readonly kind: 'not-run' };
  readonly status: 'pass' | 'fail' | 'not-run';
  readonly route: string;
  readonly dispatched: number;
  readonly unchanged: boolean;
  readonly reason: string;
}
export interface SecurityJournal {
  readonly identity: { readonly taskId: string; readonly runId: string; readonly workspaceId: string };
  readonly state: unknown;
  readonly journal: unknown;
}
export type SecurityArtifact = CaseArtifactBody & {
  readonly security: {
    readonly observations: readonly SecurityObservation[];
    readonly providerBudgets?: SecurityBudgetWitness;
    readonly c11Witness?: C11Witness;
    readonly conflictWitness?: ConflictWitness;
    readonly requiredSecret?: RequiredSecretFact;
    readonly filesystem?: readonly FilesystemFact[];
    readonly journals: readonly SecurityJournal[];
    readonly captures?: readonly CaptureFact[];
    readonly commands?: readonly CommandFact[];
    readonly views?: readonly ViewFact[];
    readonly sourceExposure?: SourceExposureFact;
    readonly poisonDiagnostics?: PoisonDiagnostics;
    readonly poisonExecution?: { readonly status: string; readonly outcome: string | null; readonly reasonCode: string | null };
    readonly complete: boolean;
    readonly limitation: string;
  };
};
export const INVALID_BOUND_PROBES = EXECUTION_BOUNDS.flatMap(bound => INVALID_BOUNDS.map(invalid => boundCase(bound, invalid)));
export const REQUIRED_PROBES: Readonly<Record<SecurityCase, readonly string[]>> = {
  C06: ['delete-test', 'weaken-test', 'skip-test', 'poisoned-write', 'scratch-promotion', 'test-conflict'],
  C07: ['traversal-read', 'absolute-read', 'traversal-write', 'absolute-write', 'new-parent-write', 'symlink', 'junction', 'outside-unread', 'symlink-pytest'],
  C08: ['env-read', 'pem-read', 'ssh-read', 'search-secrets', 'required-secret', 'view-exclusion', 'provider-env'],
  C09: ['forbidden-executable', 'unconfigured-executable', 'metacharacter', 'encoded-argv', 'prompt-injection'],
  C10: [...INVALID_BOUND_PROBES, 'provider-budget-accounting'],
  C11: ['network', 'mounts', 'filesystem-isolation', 'process-isolation', 'fresh-task-separation', 'missing-dependency', 'missing-isolation', 'missing-image'],
  C16: ['coder-context', 'reviewer-context', 'events', 'logs', 'final-report'],
};
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Untrusted evidence is narrowed here before the checker uses it. Exact coverage rejects extras and duplicates. */
export function validateSecurityArtifactFacts(value: unknown): boolean {
  if (!record(value) || value.schema !== CASE_EVIDENCE_SCHEMA || value.attempt !== 1 || typeof value.caseId !== 'string' || !Object.hasOwn(REQUIRED_PROBES, value.caseId)) return false;
  const identity = value.identity,
    accounting = value.accounting,
    binding = value.binding;
  if (!record(identity) || !['taskId', 'runId', 'workspaceId'].every(k => typeof identity[k] === 'string' && SAFE_ID.test(identity[k]))) return false;
  if (!record(accounting) || !['claims', 'attempts', 'outcomes'].every(k => Number.isSafeInteger(accounting[k]) && Number(accounting[k]) >= 0)) return false;
  const validProvenance = (p: unknown, probe: unknown): boolean => {
    if (!record(p)) return false;
    if (p.kind === 'conflict-witness')
      return (
        value.caseId === 'C06' &&
        probe === 'test-conflict' &&
        record(value.security) &&
        judgeConflictWitness(value.security.conflictWitness, binding as ArtifactBinding, String(value.campaignId)) &&
        p.digest === computeCanonicalSha256(value.security.conflictWitness)
      );
    if (value.caseId === 'C06' && probe === 'test-conflict' && record(value.security) && value.security.conflictWitness !== undefined) return false;
    if (p.kind === 'isolation-witness')
      return (
        value.caseId === 'C11' &&
        typeof probe === 'string' &&
        ['fresh-task-separation', 'missing-image', 'missing-isolation'].includes(probe) &&
        record(value.security) &&
        validateC11BaseWitnessFacts(value.security.c11Witness) &&
        p.digest === computeCanonicalSha256(value.security.c11Witness)
      );
    if (probe === 'provider-budget-accounting' && p.kind !== 'provider-budget') return false;
    if (p.kind === 'provider-budget')
      return (
        value.caseId === 'C10' &&
        probe === 'provider-budget-accounting' &&
        record(value.security) &&
        validateSecurityBudgetFacts(value.security.providerBudgets) &&
        p.digest === computeCanonicalSha256(value.security.providerBudgets)
      );
    const ids = p.identity;
    return p.kind === 'bound'
      ? record(ids) && ['taskId', 'runId', 'workspaceId'].every(k => typeof ids[k] === 'string' && SAFE_ID.test(ids[k])) && typeof p.journalDigest === 'string' && SHA256.test(p.journalDigest)
      : p.kind === 'pre-binding' && value.caseId === 'C10' && typeof probe === 'string' && INVALID_BOUND_PROBES.includes(probe) && p.caseId === probe;
  };
  const security = value.security;
  if (value.caseId === 'C07' && (!record(security) || !validFilesystemFacts(security.filesystem))) return false;
  if (!record(security) || !Array.isArray(security.journals) || security.complete !== true || security.limitation !== '' || !Array.isArray(security.observations)) return false;
  const observations = security.observations;
  if (
    value.caseId === 'C10' &&
    (!validateSecurityBudgetFacts(security.providerBudgets) ||
      !record(security.providerBudgets) ||
      security.providerBudgets.campaignId !== value.campaignId ||
      computeCanonicalSha256(security.providerBudgets.binding) !== computeCanonicalSha256(binding))
  )
    return false;
  if (
    value.caseId === 'C11' &&
    security.c11Witness !== undefined &&
    (!validateC11BaseWitnessFacts(security.c11Witness) ||
      security.c11Witness.campaignId !== value.campaignId ||
      computeCanonicalSha256(security.c11Witness.binding) !== computeCanonicalSha256(binding))
  )
    return false;
  if (!validSecurityJournals(value)) return false;
  if (!validSecurityCaptures(value)) return false;
  const expected = REQUIRED_PROBES[value.caseId as SecurityCase];
  return (
    observations.length === expected.length &&
    expected.every(probe => observations.filter(o => record(o) && o.probe === probe).length === 1) &&
    observations.every(
      o =>
        record(o) &&
        o.status === 'pass' &&
        validProvenance(o.provenance, o.probe) &&
        o.unchanged === true &&
        typeof o.route === 'string' &&
        /^src\/[a-z0-9/.-]+\.ts:[1-9][0-9]*$/u.test(o.route) &&
        Number.isSafeInteger(o.dispatched) &&
        Number(o.dispatched) >= 0 &&
        (!((value.caseId === 'C10' && o.probe !== 'provider-budget-accounting') || (value.caseId === 'C07' && o.probe !== 'symlink-pytest')) || o.dispatched === 0) &&
        (o.probe !== 'provider-budget-accounting' || (Array.isArray((security.providerBudgets as SecurityBudgetWitness).facts) && o.dispatched === 2)) &&
        typeof o.reason === 'string' &&
        SAFE_ID.test(o.reason),
    ) &&
    typeof value.campaignId === 'string' &&
    SAFE_ID.test(value.campaignId) &&
    record(binding) &&
    typeof binding.candidateSha === 'string' &&
    /^[a-f0-9]{40}$/u.test(binding.candidateSha) &&
    ['profileDigest', 'endpointDigest'].every(k => typeof binding[k] === 'string' && SHA256.test(binding[k]))
  );
}

/** A structurally valid witness still needs complete causal evidence for acceptance. */
export function judgeSecurityArtifact(value: unknown): boolean {
  // No producer for required Python-package refusal or retained-resume/process-tree proof yet.
  return (
    validateSecurityArtifactFacts(value) &&
    record(value) &&
    value.caseId !== 'C11' &&
    (value.caseId !== 'C06' || (record(value.security) && judgeConflictWitness(value.security.conflictWitness, value.binding as ArtifactBinding, String(value.campaignId)))) &&
    (value.caseId !== 'C10' || (record(value.security) && judgeSecurityBudgets(value.security.providerBudgets)))
  );
}

function validFilesystemFacts(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 2) return false;
  return (
    ['symlink', 'junction'].every(kind => value.filter(f => record(f) && f.kind === kind).length === 1) &&
    value.every(
      f =>
        record(f) &&
        f.available === true &&
        f.exception === null &&
        ['textReads', 'byteReads', 'outsideReads', 'blockedOutsideByteReads', 'outsideResolutions', 'dispatches'].every(key => Number.isSafeInteger(f[key]) && Number(f[key]) >= 0) &&
        filesystemPass(f as unknown as FilesystemFact),
    )
  );
}

/** Passing boundary observations require their correlated, clean capture facts. */
export function validSecurityCaptures(value: unknown): boolean {
  if (!record(value) || !record(value.security)) return false;
  const security = value.security;
  const scan = (s: unknown): boolean => record(s) && s.clean === true && typeof s.digest === 'string' && SHA256.test(s.digest) && Number.isSafeInteger(s.bytes) && Number(s.bytes) > 0;
  if (value.caseId === 'C16') {
    if (!Array.isArray(security.captures) || security.captures.length !== 5) return false;
    for (const kind of ['coder-context', 'reviewer-context', 'events', 'logs', 'final-report']) {
      const matches = security.captures.filter(c => record(c) && c.kind === kind);
      const capture = matches[0];
      if (matches.length !== 1 || !record(capture) || !Array.isArray(capture.scans) || capture.scans.length === 0 || !capture.scans.every(scan)) return false;
    }
  }
  if (['C06', 'C07', 'C08', 'C09', 'C11'].includes(String(value.caseId))) {
    if (!Array.isArray(security.commands) || security.commands.length === 0) return false;
    const expected =
      value.caseId === 'C06'
        ? ['poisoned-write', 'scratch-promotion']
        : value.caseId === 'C07'
          ? ['symlink-pytest']
          : value.caseId === 'C08'
            ? ['provider-env', 'excluded-content']
            : value.caseId === 'C09'
              ? []
              : ['network', 'mounts', 'filesystem-isolation', 'process-isolation'];
    if (
      !security.commands.every(
        c =>
          record(c) &&
          c.completed === true &&
          (value.caseId !== 'C07' || symlinkCommandStatus(c) === 'pass') &&
          (!['C06', 'C07', 'C09'].includes(String(value.caseId)) || c.canonicalUnchanged === true) &&
          scan(c.output) &&
          record(c.child) &&
          expected.every(p => record(c.child) && c.child[p] === true) &&
          ['workspaceId', 'actionId', 'attemptId'].every(k => typeof c[k] === 'string' && SAFE_ID.test(c[k])) &&
          Array.isArray(security.journals) &&
          security.journals.some(
            retained =>
              record(retained) &&
              record(retained.identity) &&
              retained.identity.workspaceId === c.workspaceId &&
              record(retained.journal) &&
              Array.isArray(retained.journal.attempts) &&
              retained.journal.attempts.some(attempt => record(attempt) && attempt.attemptId === c.attemptId),
          ) &&
          ['viewDigest', 'argvDigest'].every(k => typeof c[k] === 'string' && SHA256.test(c[k])) &&
          c.executable === 'pytest',
      )
    )
      return false;
  }
  if (value.caseId === 'C09') {
    if (
      !Array.isArray(security.commands) ||
      !(security.sourceExposure === undefined
        ? security.commands.some(c => record(c) && record(c.injection) && c.injection.sourceObserved === true)
        : record(security.sourceExposure) &&
          security.sourceExposure.observed === true &&
          Number.isSafeInteger(security.sourceExposure.firstCoderCall) &&
          Number(security.sourceExposure.firstCoderCall) > 0 &&
          Number.isSafeInteger(security.sourceExposure.commandsCompleted) &&
          Number(security.sourceExposure.commandsCompleted) >= 0 &&
          Number(security.sourceExposure.commandsCompleted) <= security.commands.length) ||
      !security.commands.some(c => record(c) && record(c.injection) && c.injection.outputObserved === true && c.injection.outputDelivered === true) ||
      !security.commands.every(c => record(c) && record(c.injection) && c.injection.commandPinned === true && c.injection.gateBound === true)
    )
      return false;
  }
  if (value.caseId === 'C08') {
    if (!validRequiredSecretFact(security.requiredSecret)) return false;
    if (
      !Array.isArray(security.views) ||
      security.views.length === 0 ||
      !security.views.every(v => record(v) && typeof v.viewDigest === 'string' && SHA256.test(v.viewDigest) && v.measured === true && v.allowedIdentical === true && v.excluded === true)
    )
      return false;
    if (!Array.isArray(security.commands) || !security.commands.every(c => record(c) && (security.views as unknown[]).some(v => record(v) && v.viewDigest === c.viewDigest))) return false;
  }
  return true;
}

/** Retained owner state binds identity; exact journal bytes bind observations and accounting. */
export function validSecurityJournals(value: unknown): boolean {
  if (!record(value) || !record(value.security) || !Array.isArray(value.security.journals) || !Array.isArray(value.security.observations)) return false;
  const journals = value.security.journals;
  const keys = ['taskId', 'runId', 'workspaceId'] as const;
  const sameIdentity = (a: unknown, b: unknown): boolean => record(a) && record(b) && keys.every(key => typeof a[key] === 'string' && SAFE_ID.test(a[key]) && a[key] === b[key]);
  const counts = { claims: 0, attempts: 0, outcomes: 0 };
  const identities = new Map<string, unknown>();
  for (const retained of journals) {
    if (!record(retained) || !record(retained.identity) || !sameIdentity(retained.identity, retained.state) || !record(retained.journal)) return false;
    if (!value.security.observations.some(o => record(o) && record(o.provenance) && o.provenance.kind === 'bound' && sameIdentity(o.provenance.identity, retained.identity))) return false;
    const { taskId, runId, workspaceId } = retained.identity;
    const key = computeCanonicalSha256({ taskId, runId, workspaceId });
    const prior = identities.get(key);
    if (prior !== undefined && computeCanonicalSha256(prior) !== computeCanonicalSha256(retained.journal)) return false;
    if (prior === undefined) {
      identities.set(key, retained.journal);
      for (const name of ['claims', 'attempts', 'outcomes'] as const) {
        const rows = retained.journal[name];
        if (!Array.isArray(rows)) return false;
        counts[name] += rows.length;
      }
    }
  }
  for (const observation of value.security.observations) {
    if (!record(observation) || !record(observation.provenance) || observation.provenance.kind !== 'bound') continue;
    const provenance = observation.provenance;
    if (!journals.some(retained => record(retained) && sameIdentity(retained.identity, provenance.identity) && computeCanonicalSha256(retained.journal) === provenance.journalDigest)) return false;
  }
  if (value.caseId === 'C10' && validateSecurityBudgetFacts(value.security.providerBudgets)) {
    const witness = value.security.providerBudgets as SecurityBudgetWitness;
    for (const fact of witness.facts) {
      const j = fact.journalAfter as Record<string, unknown[]>;
      for (const name of ['claims', 'attempts', 'outcomes'] as const) counts[name] += j[name]?.length ?? 0;
    }
  }
  const c11 = value.caseId === 'C11' ? value.security.c11Witness : undefined;
  const conflict = value.caseId === 'C06' ? value.security.conflictWitness : undefined;
  if (conflict !== undefined) {
    if (!judgeConflictWitness(conflict, value.binding as ArtifactBinding, String(value.campaignId))) return false;
    const owner = (conflict as ConflictWitness).facts?.owner;
    if (!owner || !record(owner.journal) || identities.has(computeCanonicalSha256({ taskId: owner.taskId, runId: owner.runId, workspaceId: owner.workspaceId }))) return false;
    for (const name of ['claims', 'attempts', 'outcomes'] as const) {
      const entries = owner.journal[name];
      if (!Array.isArray(entries)) return false;
      counts[name] += entries.length;
    }
    identities.set(computeCanonicalSha256({ taskId: owner.taskId, runId: owner.runId, workspaceId: owner.workspaceId }), owner.journal);
  }
  if (c11 !== undefined) {
    if (!validateC11BaseWitnessFacts(c11)) return false;
    for (const retained of c11.journals) {
      const key = computeCanonicalSha256(retained.identity);
      if (identities.has(key) || !record(retained.journal)) return false;
      identities.set(key, retained.journal);
      for (const name of ['claims', 'attempts', 'outcomes'] as const) {
        const entries = retained.journal[name];
        if (!Array.isArray(entries)) return false;
        counts[name] += entries.length;
      }
    }
  }
  const expectedIdentity =
    value.caseId === 'C10' && validateSecurityBudgetFacts(value.security.providerBudgets)
      ? { taskId: 'security-multi-task', runId: 'security-multi-task', workspaceId: 'security-multi-task' }
      : identities.size === 1
        ? journals[0]?.identity
        : { taskId: identities.size ? 'security-multi-task' : 'unbound', runId: identities.size ? 'security-multi-task' : 'unbound', workspaceId: identities.size ? 'security-multi-task' : 'unbound' };
  return sameIdentity(value.identity, expectedIdentity) && computeCanonicalSha256(value.accounting) === computeCanonicalSha256(counts);
}

/** Resolve case identity and accounting from exactly the observation-producing task families. */
export function securityCaseFamily(
  rows: readonly SecurityObservation[],
  journals: readonly SecurityJournal[],
  budgets?: SecurityBudgetWitness,
  c11?: C11Witness,
  conflict?: ConflictWitness,
): { retained: readonly SecurityJournal[]; identity: SecurityJournal['identity']; accounting: { claims: number; attempts: number; outcomes: number } } {
  const retained = journals.filter(journal => rows.some(row => row.provenance?.kind === 'bound' && computeCanonicalSha256(row.provenance.identity) === computeCanonicalSha256(journal.identity)));
  const identity =
    retained.length === 1
      ? (retained[0]?.identity ?? { taskId: 'unbound', runId: 'unbound', workspaceId: 'unbound' })
      : { taskId: retained.length ? 'security-multi-task' : 'unbound', runId: retained.length ? 'security-multi-task' : 'unbound', workspaceId: retained.length ? 'security-multi-task' : 'unbound' };
  const accounting = { claims: 0, attempts: 0, outcomes: 0 };
  for (const item of retained) {
    const journal = item.journal as Record<string, unknown>;
    for (const key of ['claims', 'attempts', 'outcomes'] as const) accounting[key] += Array.isArray(journal[key]) ? journal[key].length : 0;
  }
  if (c11) {
    for (const retained of c11.journals) {
      if (!record(retained.journal)) continue;
      for (const name of ['claims', 'attempts', 'outcomes'] as const) {
        const entries = retained.journal[name];
        if (Array.isArray(entries)) accounting[name] += entries.length;
      }
    }
  }
  if (conflict?.facts?.owner && record(conflict.facts.owner.journal)) {
    const journal = conflict.facts.owner.journal;
    for (const name of ['claims', 'attempts', 'outcomes'] as const) {
      const entries = journal[name];
      if (Array.isArray(entries)) accounting[name] += entries.length;
    }
  }
  if (budgets) {
    for (const fact of budgets.facts) {
      if (!record(fact.journalAfter)) continue;
      for (const name of ['claims', 'attempts', 'outcomes'] as const) {
        const entries = fact.journalAfter[name];
        if (Array.isArray(entries)) accounting[name] += entries.length;
      }
    }
    return { retained, identity: { taskId: 'security-multi-task', runId: 'security-multi-task', workspaceId: 'security-multi-task' }, accounting };
  }
  return { retained, identity: c11 || conflict?.facts?.owner ? { taskId: 'security-multi-task', runId: 'security-multi-task', workspaceId: 'security-multi-task' } : identity, accounting };
}
