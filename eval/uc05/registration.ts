/** Bind the UC05 public dataset to the shared runner without supplying implicit execution. */
import { canonicalDigest, type Json } from '../../src/uc01/contracts.ts';
import { registerEvaluation, SHARED_EVALUATION_VERSION, type RegisteredEvaluation, type SharedExecutionContextV2 } from '../shared.ts';
import { UC05_DATASET_ID, UC05_DATASET_VERSION, uc05EvaluationCases } from './catalog.ts';
import { listUc05CaseFixtures } from '../../tests/runtime/support/uc05/fixtures.ts';
import { gradeUC05Observation } from './grade.ts';

export interface UC05EvaluationAdapter {
  readonly version: string;
  readonly provenance: 'mock' | 'real';
  readonly execute: (payload: Json, context: SharedExecutionContextV2) => Promise<unknown>;
}

/** Mock provenance establishes controlled conformance only; shared V2 owns real-execution admission. */
export function registerUC05Evaluation(adapter?: UC05EvaluationAdapter): RegisteredEvaluation {
  const cases = uc05EvaluationCases();
  const byId = new Map(cases.map(item => [item.caseId, item]));
  const execute = adapter?.execute.bind(adapter);
  const oracleDigests = Object.fromEntries(listUc05CaseFixtures().flatMap(f => f.oracle.vectors.map(v => [`UC-05:${f.caseId}:${v.id}`, f.oracle.digest.replace(/^sha256:/u, '')])));
  return registerEvaluation(
    {
      contractVersion: SHARED_EVALUATION_VERSION,
      ucId: 'UC-05',
      datasetId: UC05_DATASET_ID,
      datasetVersion: UC05_DATASET_VERSION,
      adapterVersion: adapter?.version ?? 'unavailable',
      graderVersion: 'uc05-canonical-vector-v1',
      provenance: adapter?.provenance ?? 'mock',
      cases,
    },
    execute
      ? {
          execute: async (payload, context) => {
            const record = byId.get(context.caseId);
            if (!record || canonicalDigest('PublicCase', payload) !== record.caseDigest) throw new Error('Invalid UC05 driver input');
            // Snapshot immediately after adapter completion so a retained mutable result cannot alter the judgment.
            const observation: unknown = await execute(payload, context);
            canonicalDigest('PublicCase', observation);
            return structuredClone(observation);
          },
          grade: async (caseId, observation) => gradeUC05Observation(caseId, observation),
        }
      : undefined,
    oracleDigests,
  );
}
