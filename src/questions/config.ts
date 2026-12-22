/** Product task-profile admission, independent from evaluator inventories. */
import type { QuestionBudgetProfileV1 } from '../contracts/questions/contracts.ts';
import { createHash } from 'node:crypto';
import { validateQuestionBudgetProfile } from '../contracts/questions/validation.ts';

export interface QuestionProductProfile {
  readonly profileId: string;
  readonly profile: QuestionBudgetProfileV1;
  readonly configDigest: string;
}
export const QUESTION_PRODUCT_CONFIG_VERSION = 'question-product-config/1';
export const QUESTION_DEFAULT_PROFILE_ID = 'large';

function productProfile(limits: readonly [number, number, number, number, number, number, number, number], maxIndexDeadlineMs = 120000): QuestionBudgetProfileV1 {
  const [maxToolCalls, maxModelCalls, maxScannedFiles, maxScannedBytes, maxReturnedBytes, maxBillableTokensTask, maxCostMicrosTask, maxElapsedMsTask] = limits;
  return Object.freeze({
    schemaVersion: 'question-budget/1',
    runtime: Object.freeze({
      maxToolCalls,
      maxModelCalls,
      maxScannedFiles,
      maxScannedBytes,
      maxReturnedBytes,
      maxBillableTokensTask,
      maxCostMicrosTask,
      maxElapsedMsTask,
      maxInputTokensPerCall: 16000,
      maxOutputTokensPerCall: 2000,
      maxClarificationRounds: 3,
      maxConversationBytes: 16384,
      maxFinalBytes: 16384,
    }),
    repository: Object.freeze({ maxFileBytes: 1048576, maxSpanBytes: 8192, maxSpanLines: 120, maxPageEntries: 50, maxSearchHits: 20, maxQueryBytes: 256, maxPathBytes: 1024 }),
    retrieval: Object.freeze({
      maxFiles: 2000,
      maxChunks: 20000,
      maxVectorDimensions: 384,
      maxBatchSize: 32,
      maxConcurrentIndexWriters: 1,
      maxConcurrentRetrievalWorkers: 1,
      maxIndexDiskBytes: 536870912,
      maxSqliteCacheBytes: 33554432,
      maxWorkerMemoryBytes: 1073741824,
      maxExactScanVectors: 20000,
      maxIndexDeadlineMs,
      maxRetrievalDeadlineMs: 10000,
    }),
  });
}

export const QUESTION_PRODUCT_PROFILES: Readonly<Record<string, QuestionBudgetProfileV1>> = Object.freeze({
  small: productProfile([12, 16, 100, 2097152, 32768, 32000, 100000, 30000]),
  medium: productProfile([36, 48, 500, 16777216, 98304, 128000, 500000, 120000]),
  large: productProfile([72, 96, 2000, 67108864, 262144, 384000, 1500000, 1500000], 1200000),
});

/** Selects a complete host profile only at new-task admission; callers pin the returned digest for continuation. */
export function selectQuestionProductProfile(
  id: unknown = QUESTION_DEFAULT_PROFILE_ID,
  profiles: Readonly<Record<string, QuestionBudgetProfileV1>> = QUESTION_PRODUCT_PROFILES,
): { readonly ok: true; readonly value: QuestionProductProfile } | { readonly ok: false; readonly reasonCode: 'invalid-config' } {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(id) || !Object.hasOwn(profiles, id)) return { ok: false, reasonCode: 'invalid-config' };
  const checked = validateQuestionBudgetProfile(profiles[id]);
  if (!checked.ok) return { ok: false, reasonCode: 'invalid-config' };
  const configDigest =
    'sha256:' +
    createHash('sha256')
      .update(JSON.stringify({ version: QUESTION_PRODUCT_CONFIG_VERSION, profileId: id, profile: checked.value }))
      .digest('hex');
  return Object.freeze({ ok: true, value: Object.freeze({ profileId: id, profile: checked.value, configDigest }) });
}
