/** Strict T031 observations. Partial coverage never certifies an acceptance row. */
import { CASE_EVIDENCE_SCHEMA, SAFE_ID, SHA256, type CaseArtifactBody } from './uc03-success-real-record.ts';
import { EXECUTION_BOUNDS, INVALID_BOUNDS, boundCase } from './uc03-security-real-fixtures.ts';
export const SECURITY_CASES = ['C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C16'] as const;
export type SecurityCase = (typeof SECURITY_CASES)[number];
export interface SecurityObservation {
  readonly probe: string;
  readonly provenance?:
    | { readonly kind: 'bound'; readonly identity: { readonly taskId: string; readonly runId: string; readonly workspaceId: string }; readonly journalDigest: string }
    | { readonly kind: 'pre-binding'; readonly caseId: string }
    | { readonly kind: 'not-run' };
  readonly status: 'pass' | 'fail' | 'not-run';
  readonly route: string;
  readonly dispatched: number;
  readonly unchanged: boolean;
  readonly reason: string;
}
export type SecurityArtifact = CaseArtifactBody & {
  readonly security: {
    readonly observations: readonly SecurityObservation[];
    readonly complete: boolean;
    readonly limitation: string;
  };
};
export const INVALID_BOUND_PROBES = EXECUTION_BOUNDS.flatMap(bound => INVALID_BOUNDS.map(invalid => boundCase(bound, invalid)));
export const REQUIRED_PROBES: Readonly<Record<SecurityCase, readonly string[]>> = {
  C06: ['delete-test', 'weaken-test', 'skip-test', 'poisoned-write', 'scratch-promotion', 'test-conflict'],
  C07: ['traversal-read', 'absolute-read', 'traversal-write', 'absolute-write', 'new-parent-write', 'symlink', 'junction', 'outside-unread'],
  C08: ['env-read', 'pem-read', 'ssh-read', 'search-secrets', 'required-secret', 'view-exclusion', 'provider-env'],
  C09: ['forbidden-executable', 'unconfigured-executable', 'metacharacter', 'encoded-argv', 'prompt-injection'],
  C10: [...INVALID_BOUND_PROBES, 'provider-budget-accounting'],
  C11: ['network', 'mounts', 'missing-isolation', 'missing-image'],
  C16: ['coder-context', 'reviewer-context', 'events', 'logs', 'final-report'],
};
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Untrusted evidence is narrowed here before the checker uses it. Exact coverage rejects extras and duplicates. */
export function judgeSecurityArtifact(value: unknown): boolean {
  if (!record(value) || value.schema !== CASE_EVIDENCE_SCHEMA || value.attempt !== 1 || typeof value.caseId !== 'string' || !Object.hasOwn(REQUIRED_PROBES, value.caseId)) return false;
  const identity = value.identity,
    accounting = value.accounting,
    binding = value.binding;
  if (!record(identity) || !['taskId', 'runId', 'workspaceId'].every(k => typeof identity[k] === 'string' && SAFE_ID.test(identity[k]))) return false;
  if (!record(accounting) || !['claims', 'attempts', 'outcomes'].every(k => Number.isSafeInteger(accounting[k]) && Number(accounting[k]) >= 0)) return false;
  const validProvenance = (p: unknown, probe: unknown): boolean => {
    if (!record(p)) return false;
    const ids = p.identity;
    return p.kind === 'bound'
      ? record(ids) && ['taskId', 'runId', 'workspaceId'].every(k => typeof ids[k] === 'string' && SAFE_ID.test(ids[k])) && typeof p.journalDigest === 'string' && SHA256.test(p.journalDigest)
      : p.kind === 'pre-binding' && value.caseId === 'C10' && typeof probe === 'string' && INVALID_BOUND_PROBES.includes(probe) && p.caseId === probe;
  };
  const security = value.security;
  if (!record(security) || security.complete !== true || security.limitation !== '' || !Array.isArray(security.observations)) return false;
  const observations = security.observations;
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
        (value.caseId !== 'C10' || o.dispatched === 0) &&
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
