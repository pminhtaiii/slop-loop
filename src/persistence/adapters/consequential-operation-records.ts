/** Closed, bounded companion records; these never replace canonical owner claims/outcomes. */
import { computeActionDigest, computeCanonicalSha256, validateNormalizedAction } from '../../contracts/foundation/uc03.ts';
import type { RunCommandAction } from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';

export interface ConsequentialMeasurement {
  readonly fingerprint: string;
  readonly manifestDigest: string;
  readonly tree: string;
  readonly parent: string;
  readonly head: string;
  readonly refsDigest: string;
  readonly activeDigest: string;
  readonly version: string;
  readonly paths: readonly string[];
  readonly diff: string;
}
export interface ManagedPackageObservation {
  readonly version: '' | '1.0.0' | '2.0.0';
  readonly value: '' | 'managed-v1' | 'managed-v2';
  readonly environmentDigest: string;
  readonly pointerDigest: string;
}
export function isManagedPackageObservation(v: unknown): v is ManagedPackageObservation {
  if (!object(v) || !keys(v, ['version', 'value', 'environmentDigest', 'pointerDigest']) || typeof v['pointerDigest'] !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(v['pointerDigest'])) return false;
  return v['version'] === ''
    ? v['value'] === '' && v['environmentDigest'] === ''
    : ['1.0.0', '2.0.0'].includes(String(v['version'])) &&
        v['value'] === (v['version'] === '1.0.0' ? 'managed-v1' : 'managed-v2') &&
        typeof v['environmentDigest'] === 'string' &&
        /^sha256:[a-f0-9]{64}$/.test(v['environmentDigest']);
}
export interface ConsequentialOperation {
  readonly schemaVersion: 1;
  readonly operationId: string;
  readonly taskId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly scratchIdentity: string;
  readonly imageDigest: string;
  readonly kind: 'git-commit' | 'git-push' | 'install-package';
  readonly action: RunCommandAction;
  readonly actionDigest: string;
  readonly sourceRevision: string;
  readonly expected: ConsequentialMeasurement;
  readonly targetIdentity: string;
  readonly policyPlanDigest: string;
  readonly recipientIncarnation: string;
  readonly recipientGeneration: number;
}
export interface ConsequentialOperationRecord {
  readonly operation: ConsequentialOperation;
  readonly immutableDigest: string;
  readonly phase: 'prepared' | 'approved-bound' | 'spent-intent' | 'verified-effect' | 'settled' | 'uncertain';
  readonly decisionId: string | null;
  readonly decisionDigest: string | null;
  readonly claimId: string | null;
  readonly attemptId: string | null;
  readonly dispatchIntentAt: string | null;
  readonly observedEffect: string | null;
  readonly outcomeReceiptId: string | null;
  readonly spent: boolean;
}
const recordKeys = ['operation', 'immutableDigest', 'phase', 'decisionId', 'decisionDigest', 'claimId', 'attemptId', 'dispatchIntentAt', 'observedEffect', 'outcomeReceiptId', 'spent'];
const operationKeys = [
  'schemaVersion',
  'operationId',
  'taskId',
  'runId',
  'workspaceId',
  'repositoryId',
  'scratchIdentity',
  'imageDigest',
  'kind',
  'action',
  'actionDigest',
  'sourceRevision',
  'expected',
  'targetIdentity',
  'policyPlanDigest',
  'recipientIncarnation',
  'recipientGeneration',
];
const measurementKeys = ['fingerprint', 'manifestDigest', 'tree', 'parent', 'head', 'refsDigest', 'activeDigest', 'version', 'paths', 'diff'];
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const keys = (v: Record<string, unknown>, expected: readonly string[]) => Object.keys(v).length === expected.length && expected.every(k => Object.hasOwn(v, k));
export const consequentialId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(v);
const bounded = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

export function isConsequentialMeasurement(v: unknown): v is ConsequentialMeasurement {
  return (
    object(v) &&
    keys(v, measurementKeys) &&
    measurementKeys.filter(k => k !== 'paths').every(k => bounded(v[k], k === 'diff' ? 4096 : 512)) &&
    Array.isArray(v['paths']) &&
    v['paths'].length <= 1024 &&
    v['paths'].every(p => bounded(p) && !p.startsWith('/') && !p.split('/').some((s: string) => s === '..' || s === '.git'))
  );
}
export function isConsequentialOperation(v: unknown): v is ConsequentialOperation {
  if (!object(v) || !keys(v, operationKeys) || v['schemaVersion'] !== 1 || !consequentialId(v['operationId']) || !isConsequentialMeasurement(v['expected'])) return false;
  if (!['git-commit', 'git-push', 'install-package'].includes(String(v['kind'])) || !Number.isSafeInteger(v['recipientGeneration']) || Number(v['recipientGeneration']) < 1) return false;
  if (!operationKeys.filter(k => !['schemaVersion', 'action', 'expected', 'recipientGeneration'].includes(k)).every(k => bounded(v[k]) && v[k] !== '')) return false;
  const action = validateNormalizedAction(v['action']);
  return action.ok && action.value.kind === 'run_command' && computeActionDigest(action.value) === v['actionDigest'];
}
export function validateConsequentialRecord(v: unknown): ConsequentialOperationRecord {
  if (
    !object(v) ||
    !keys(v, recordKeys) ||
    !isConsequentialOperation(v['operation']) ||
    v['immutableDigest'] !== computeCanonicalSha256(v['operation']) ||
    !['prepared', 'approved-bound', 'spent-intent', 'verified-effect', 'settled', 'uncertain'].includes(String(v['phase'])) ||
    typeof v['spent'] !== 'boolean' ||
    !recordKeys.filter(k => !['operation', 'immutableDigest', 'phase', 'spent'].includes(k)).every(k => v[k] === null || bounded(v[k])) ||
    ['spent-intent', 'verified-effect', 'settled', 'uncertain'].includes(String(v['phase'])) !== v['spent'] ||
    (v['spent'] &&
      (!isSafeStorageId(v['claimId']) ||
        !isSafeStorageId(v['attemptId']) ||
        typeof v['dispatchIntentAt'] !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v['dispatchIntentAt']))) ||
    (!v['spent'] && ['claimId', 'attemptId', 'dispatchIntentAt', 'observedEffect', 'outcomeReceiptId'].some(key => v[key] !== null)) ||
    (v['phase'] === 'prepared' && (v['decisionId'] !== null || v['decisionDigest'] !== null)) ||
    (v['phase'] !== 'settled' && v['outcomeReceiptId'] !== null) ||
    (['approved-bound', 'spent-intent', 'verified-effect', 'settled', 'uncertain'].includes(String(v['phase'])) && (!v['decisionId'] || !v['decisionDigest'])) ||
    (['verified-effect', 'settled'].includes(String(v['phase'])) && !v['observedEffect']) ||
    (v['phase'] === 'settled' && !v['outcomeReceiptId'])
  )
    throw new Error('CONSEQUENTIAL_RECORD_INVALID');
  return v as unknown as ConsequentialOperationRecord;
}
