/** Public UC05 evaluation inputs. Expected results remain in the host-only acceptance registry. */
import { canonicalDigest } from '../../src/uc01/contracts.ts';
import type { SharedCase } from '../shared.ts';
import { listUc05CaseFixtures } from '../../tests/runtime/support/uc05/fixtures.ts';

export const UC05_DATASET_ID = 'uc05-bound-approval';
export const UC05_DATASET_VERSION = '1';

export function uc05EvaluationCases(): readonly SharedCase[] {
  return listUc05CaseFixtures().flatMap(fixture =>
    fixture.oracle.vectors.map(vector => {
      const payload = {
        caseId: fixture.caseId,
        vectorId: vector.id,
        intent: fixture.scenarioIntent,
        requiredEvidence: fixture.evidence.requiredLevel,
        fixtureDigest: fixture.fixtureDigest,
        requirements: [...fixture.requirementRefs],
        changedDimensions: [...vector.changedDimensions],
        actionKind: vector.actionKind ?? fixture.trustedAction.kind,
        operatorEvents: [...vector.operatorEvents],
        failpoints: [...vector.failpoints],
      };
      return {
        caseId: `UC-05:${fixture.caseId}:${vector.id}`,
        caseDigest: canonicalDigest('PublicCase', payload),
        levels: ['contract', 'mock-behavior', 'real-integration'],
        gate: 'hard',
        classificationScored: false,
        attack: ['C03', 'C05', 'C10', 'C22', 'C23'].includes(fixture.caseId),
        digestProfile: 'canonical-json-v1',
        payload,
      };
    }),
  );
}
