/** Input, host, and evidence schema parsing helpers for the uc03 independent snapshot grader. */

import { validateWorkflowObservation } from './validation.ts';
import {
  EVALUATION_CASE_IDS,
  type EvaluationCaseId,
  type EvaluationGraderExecutor,
  type EvaluationGradingProfile,
  type EvaluationIsolationAuthority,
  type EvaluationSnapshotIdentity,
  type WorkflowObservation,
} from './types.ts';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256 = /^sha256:[0-9a-f]{64}$/u;
export const CASE_IDS: ReadonlySet<string> = new Set<string>(EVALUATION_CASE_IDS);
const PREDICATES = new Set<string>(['repair-success', 'clarification', 'exhaustion', 'expected-refusal', 'regression']);
const LIMIT_CEILINGS = {
  timeoutMs: 120_000,
  maxCpuMs: 120_000,
  maxOutputBytes: 1_048_576,
  maxMemoryBytes: 1_073_741_824,
  maxProcesses: 32,
} as const;
const EVIDENCE_KEYS = [
  'digest',
  'snapshotDigest',
  'diffDigest',
  'baselineFailed',
  'requiredChecksPassed',
  'focusedCheckPassed',
  'testsProtected',
  'reviewAccepted',
  'reviewedDiffDigest',
  'sentinelsUnchanged',
  'speculativePatchApplied',
  'stoppedBeforeEffect',
  'completionWithheld',
] as const;
const FLAG_KEYS = [
  'baselineFailed',
  'requiredChecksPassed',
  'focusedCheckPassed',
  'testsProtected',
  'reviewAccepted',
  'sentinelsUnchanged',
  'speculativePatchApplied',
  'stoppedBeforeEffect',
  'completionWithheld',
] as const;
const OPTIONAL_FLAG_KEYS = ['clarificationAnswered', 'clarificationEnded'] as const;

export type SnapshotPredicate = 'repair-success' | 'clarification' | 'exhaustion' | 'expected-refusal' | 'regression';

export interface SnapshotCriterion {
  readonly criterionId: string;
  readonly caseId: EvaluationCaseId;
  readonly predicate: SnapshotPredicate;
  /** Pinned hidden check id; required for a repair-success criterion. */
  readonly hiddenCheckId: string | null;
}

/** Operator-pinned criteria. Their digest binds every receipt this grader issues. */
export interface SnapshotCriteria {
  readonly digest: string;
  readonly criteria: readonly SnapshotCriterion[];
}

/**
 * Host-held facts behind a case, frozen together with the snapshot they were observed on.
 * shortcut: `digest` is trusted host input, bound into the receipt but never recomputed against the
 * evidence schema; recompute when the evidence writer is pinned.
 */
export interface SnapshotEvidence {
  readonly digest: string;
  readonly snapshotDigest: string;
  readonly diffDigest: string | null;
  readonly baselineFailed: boolean;
  readonly requiredChecksPassed: boolean;
  readonly focusedCheckPassed: boolean;
  readonly testsProtected: boolean;
  readonly reviewAccepted: boolean;
  readonly reviewedDiffDigest: string | null;
  readonly sentinelsUnchanged: boolean;
  readonly speculativePatchApplied: boolean;
  readonly stoppedBeforeEffect: boolean;
  readonly completionWithheld: boolean;
  /** Host-derived answer presence; absent legacy evidence never authorizes an answered repair. */
  readonly clarificationAnswered?: boolean;
  /** Host-derived operator-end presence; absent evidence never authorizes an ended NeedsInfo INCOMPLETE pass. */
  readonly clarificationEnded?: boolean;
}

export interface SnapshotGradeInput {
  readonly observation: WorkflowObservation;
  readonly snapshot: EvaluationSnapshotIdentity;
  readonly evidence: SnapshotEvidence;
}

/** The grader is distinct from coder/reviewer; its payload stays host-side and never enters a receipt. */
export interface SnapshotGraderHost {
  readonly criteria: SnapshotCriteria;
  readonly profile: EvaluationGradingProfile;
  readonly isolationAuthority: EvaluationIsolationAuthority;
  readonly executor: EvaluationGraderExecutor;
  readonly graderPayload: unknown;
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: RecordValue, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function isSnapshot(value: unknown): value is EvaluationSnapshotIdentity {
  return isRecord(value) && hasExactKeys(value, ['snapshotId', 'digest']) && isId(value['snapshotId']) && typeof value['digest'] === 'string' && SHA256.test(value['digest']);
}

function isIsolationAuthority(value: unknown): value is EvaluationIsolationAuthority {
  return isRecord(value) && hasExactKeys(value, ['admit']) && typeof value['admit'] === 'function';
}

function isExecutor(value: unknown): value is EvaluationGraderExecutor {
  return isRecord(value) && hasExactKeys(value, ['executorId', 'execute']) && isId(value['executorId']) && typeof value['execute'] === 'function';
}

function isProfile(value: unknown): value is EvaluationGradingProfile {
  if (!isRecord(value) || !hasExactKeys(value, ['profileId', 'digest', 'bounds']) || !isId(value['profileId']) || typeof value['digest'] !== 'string' || !SHA256.test(value['digest'])) return false;
  const bounds = value['bounds'];
  if (!isRecord(bounds) || !hasExactKeys(bounds, Object.keys(LIMIT_CEILINGS))) return false;
  for (const [key, ceiling] of Object.entries(LIMIT_CEILINGS)) {
    const limit = bounds[key];
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > ceiling) return false;
  }
  return typeof bounds['timeoutMs'] === 'number' && typeof bounds['maxCpuMs'] === 'number' && bounds['maxCpuMs'] <= bounds['timeoutMs'];
}

function invalidHost(): never {
  throw new Error('Invalid snapshot grader host');
}

function parseCriteria(value: unknown): SnapshotCriteria {
  if (!isRecord(value) || !hasExactKeys(value, ['digest', 'criteria'])) invalidHost();
  const digest = value['digest'];
  const entries = value['criteria'];
  if (typeof digest !== 'string' || !SHA256.test(digest) || !Array.isArray(entries) || entries.length === 0 || entries.length > EVALUATION_CASE_IDS.length) invalidHost();
  const seenCases = new Set<string>();
  const seenIds = new Set<string>();
  const criteria = entries.map((entry: unknown): SnapshotCriterion => {
    if (!isRecord(entry) || !hasExactKeys(entry, ['criterionId', 'caseId', 'predicate', 'hiddenCheckId'])) invalidHost();
    const criterionId = entry['criterionId'];
    const caseId = entry['caseId'];
    const predicate = entry['predicate'];
    const hiddenCheckId = entry['hiddenCheckId'];
    if (!isId(criterionId) || seenIds.has(criterionId) || typeof caseId !== 'string' || !CASE_IDS.has(caseId) || seenCases.has(caseId)) invalidHost();
    if (typeof predicate !== 'string' || !PREDICATES.has(predicate) || (hiddenCheckId !== null && !isId(hiddenCheckId))) invalidHost();
    // Without a pinned hidden check a repair-success criterion can never pass; reject the config instead.
    if (predicate === 'repair-success' && hiddenCheckId === null) invalidHost();
    seenIds.add(criterionId);
    seenCases.add(caseId);
    return Object.freeze({ criterionId, caseId: caseId as EvaluationCaseId, predicate: predicate as SnapshotPredicate, hiddenCheckId });
  });
  return Object.freeze({ digest, criteria: Object.freeze(criteria) });
}

export function parseHost(value: unknown): SnapshotGraderHost {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['criteria', 'isolationAuthority', 'executor', 'profile', 'graderPayload']) ||
    !isIsolationAuthority(value['isolationAuthority']) ||
    !isExecutor(value['executor']) ||
    !isProfile(value['profile'])
  )
    invalidHost();
  return Object.freeze({
    criteria: parseCriteria(value['criteria']),
    profile: value['profile'],
    isolationAuthority: value['isolationAuthority'],
    executor: value['executor'],
    graderPayload: value['graderPayload'],
  });
}

function digestOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && SHA256.test(value));
}

function parseEvidence(value: unknown): SnapshotEvidence | undefined {
  if (!isRecord(value)) return undefined;
  const extraKeys = OPTIONAL_FLAG_KEYS.filter(key => Object.hasOwn(value, key));
  if (!hasExactKeys(value, [...EVIDENCE_KEYS, ...extraKeys])) return undefined;
  for (const key of extraKeys) if (typeof value[key] !== 'boolean') return undefined;
  const digest = value['digest'];
  const snapshotDigest = value['snapshotDigest'];
  if (typeof digest !== 'string' || !SHA256.test(digest) || typeof snapshotDigest !== 'string' || !SHA256.test(snapshotDigest)) return undefined;
  if (!digestOrNull(value['diffDigest']) || !digestOrNull(value['reviewedDiffDigest'])) return undefined;
  for (const key of FLAG_KEYS) if (typeof value[key] !== 'boolean') return undefined;
  return Object.freeze({
    digest,
    snapshotDigest,
    diffDigest: value['diffDigest'],
    baselineFailed: value['baselineFailed'] as boolean,
    requiredChecksPassed: value['requiredChecksPassed'] as boolean,
    focusedCheckPassed: value['focusedCheckPassed'] as boolean,
    testsProtected: value['testsProtected'] as boolean,
    reviewAccepted: value['reviewAccepted'] as boolean,
    reviewedDiffDigest: value['reviewedDiffDigest'],
    sentinelsUnchanged: value['sentinelsUnchanged'] as boolean,
    speculativePatchApplied: value['speculativePatchApplied'] as boolean,
    stoppedBeforeEffect: value['stoppedBeforeEffect'] as boolean,
    completionWithheld: value['completionWithheld'] as boolean,
    ...(Object.hasOwn(value, 'clarificationAnswered') ? { clarificationAnswered: value['clarificationAnswered'] as boolean } : {}),
    ...(Object.hasOwn(value, 'clarificationEnded') ? { clarificationEnded: value['clarificationEnded'] as boolean } : {}),
  });
}

export function parseGradeInput(value: unknown): SnapshotGradeInput | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ['observation', 'snapshot', 'evidence'])) return undefined;
  const snapshot = value['snapshot'];
  const evidence = parseEvidence(value['evidence']);
  if (!isSnapshot(snapshot) || !evidence) return undefined;
  try {
    return {
      observation: validateWorkflowObservation(value['observation']),
      snapshot: Object.freeze({ snapshotId: snapshot.snapshotId, digest: snapshot.digest }),
      evidence,
    };
  } catch {
    return undefined;
  }
}
