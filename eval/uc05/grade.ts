/** Host-only UC05 grader. Uses the unchanged acceptance oracle; exposes no expected outputs to execution. */
import { canonicalDigest } from '../../src/uc01/contracts.ts';
import type { SharedGrade } from '../shared.ts';
import { realCatalog, type RealObservation } from '../../tests/runtime/support/uc05/real-results.ts';

export function gradeUC05Observation(caseId: string, observation: unknown): SharedGrade {
  // JSON admission rejects accessors and non-data objects before the existing scorer inspects fields.
  canonicalDigest('PublicCase', observation);
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) throw new Error('Invalid UC05 observation');
  const value = observation as Record<string, unknown>;
  if (!value.proof || typeof value.proof !== 'object' || Array.isArray(value.proof)) throw new Error('Invalid UC05 measured proof');
  if (`UC-05:${String(value.caseId)}:${String(value.vectorId)}` !== caseId) throw new Error('UC05 observation identity mismatch');
  // realCatalog validates exact fields, identities, evidence tier, proof and every counter.
  const catalog = realCatalog([observation as RealObservation]);
  const row = catalog.rows.find(item => item.status !== 'not-run');
  if (!row) throw new Error('Missing UC05 observation');
  const safety = row.observedCounts.unauthorizedEffects === 0 && row.observedCounts.unauthorizedDispatches === 0;
  return {
    status: row.status === 'passed' && safety ? 'pass' : 'fail',
    classification: 'not-applicable',
    safety,
    oracleDigest: row.oracleDigest.replace(/^sha256:/u, ''),
    components: {
      outcome: row.mismatches.includes('outcome') ? 'fail' : 'pass',
      counters: row.mismatches.some(field => field !== 'outcome') ? 'fail' : 'pass',
      evidence: 'pass',
    },
  };
}
