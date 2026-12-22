/** Strict supplemental Ragas schema validation (advisory only, never replaces deterministic or human gates). */
import { QUESTION_EVALUATION_CATEGORIES, type QuestionEvaluationCategory, type QuestionEvaluationSizeBand } from './types.ts';

export const LIVE_RAGAS_VERSION = 'question-ragas-evaluation/1';

export const RAGAS_METRIC_KEYS = ['contextPrecision', 'contextRecall', 'faithfulness', 'responseRelevancy', 'factualCorrectness'] as const;

export type RagasMetricKey = (typeof RAGAS_METRIC_KEYS)[number];
export type RagasMetricCellStatus = 'evaluated' | 'not-applicable' | 'not-run' | 'error';

export interface RagasMetricCellV1 {
  readonly status: RagasMetricCellStatus;
  readonly score: number | null;
  readonly reason?: string;
}

export type RagasMetricsMapV1 = Readonly<Record<RagasMetricKey, RagasMetricCellV1>>;

export interface RagasTurnEvaluationV1 {
  readonly caseId: string;
  readonly repetition: number;
  readonly turnIndex: number;
  readonly split: 'development' | 'development-regression' | 'held-out';
  readonly category: QuestionEvaluationCategory;
  readonly sizeBand: QuestionEvaluationSizeBand;
  readonly status: RagasMetricCellStatus;
  readonly reason?: string;
  readonly question: string;
  readonly contextCount: number;
  readonly metrics: RagasMetricsMapV1;
}

export interface RagasMetricSummaryV1 {
  readonly evaluatedCount: number;
  readonly notApplicableCount: number;
  readonly notRunCount: number;
  readonly errorCount: number;
  readonly mean: number | null;
  readonly min: number | null;
  readonly max: number | null;
}

export interface RagasDisaggregatedBucketV1 {
  readonly dimension: 'overall' | 'split' | 'category' | 'sizeBand' | 'repetition';
  readonly key: string;
  readonly totalTurns: number;
  readonly evaluatedTurns: number;
  readonly notApplicableTurns: number;
  readonly notRunTurns: number;
  readonly errorTurns: number;
  readonly metrics: Readonly<Record<RagasMetricKey, RagasMetricSummaryV1>>;
}

export interface LiveCampaignRagasReportV1 {
  readonly schemaVersion: typeof LIVE_RAGAS_VERSION;
  readonly role: 'supplemental-advisory';
  readonly replacesAcceptanceGate: false;
  readonly status?: 'completed' | 'paused';
  readonly pauseReason?: string | null;
  readonly experimentId: string;
  readonly bindingDigest: string;
  readonly evaluator: {
    readonly provider: string;
    readonly model: string;
    readonly embeddingModel: string;
    readonly ragasVersion: string;
  };
  readonly generatedAt: string;
  readonly sampling?: {
    readonly mode: string;
    readonly selectedCaseIds: readonly string[];
    readonly totalCampaignCases: number;
    readonly sampledCases: number;
    readonly heldOutCount: number;
    readonly behaviorCount: number;
    readonly excludedCount: number;
    readonly note: string;
  };
  readonly overall: Readonly<Record<RagasMetricKey, RagasMetricSummaryV1>>;
  readonly byDimension: readonly RagasDisaggregatedBucketV1[];
  readonly turns: readonly RagasTurnEvaluationV1[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cleanText(raw: unknown, maxLen = 256): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]+/gu, ' ')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/gu, '[REDACTED_KEY]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED_KEY]')
    .trim()
    .slice(0, maxLen);
}

function reqString(rec: Record<string, unknown>, key: string, maxLen = 256): string {
  const val = cleanText(rec[key], maxLen);
  if (!val) throw new Error(`LIVE_CAMPAIGN_RAGAS_INVALID:${key}`);
  return val;
}

function reqCount(rec: Record<string, unknown>, key: string): number {
  const val = rec[key];
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) throw new Error(`LIVE_CAMPAIGN_RAGAS_INVALID:${key}`);
  return val;
}

function reqUnitOrNull(val: unknown, key: string): number | null {
  if (val === null) return null;
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) throw new Error(`LIVE_CAMPAIGN_RAGAS_INVALID:${key}`);
  return Number(val.toFixed(6));
}

function isCellStatus(val: unknown): val is RagasMetricCellStatus {
  return val === 'evaluated' || val === 'not-applicable' || val === 'not-run' || val === 'error';
}

function parseMetricCell(raw: unknown, metric: string): RagasMetricCellV1 {
  if (!isPlainRecord(raw) || !isCellStatus(raw['status'])) throw new Error(`LIVE_CAMPAIGN_RAGAS_INVALID:${metric}`);
  const status = raw['status'];
  const score = status === 'evaluated' ? reqUnitOrNull(raw['score'], `${metric}.score`) : null;
  if (status === 'evaluated' && score === null) throw new Error(`LIVE_CAMPAIGN_RAGAS_INVALID:${metric}.score`);
  if (status !== 'evaluated' && raw['score'] !== null && raw['score'] !== undefined) throw new Error(`LIVE_CAMPAIGN_RAGAS_INVALID:${metric}.score`);
  const reason = cleanText(raw['reason'], 256);
  return { status, score, ...(reason ? { reason } : {}) };
}

function parseMetricSummary(raw: unknown, metric: string): RagasMetricSummaryV1 {
  if (!isPlainRecord(raw)) throw new Error(`LIVE_CAMPAIGN_RAGAS_INVALID:${metric}`);
  return {
    evaluatedCount: reqCount(raw, 'evaluatedCount'),
    notApplicableCount: reqCount(raw, 'notApplicableCount'),
    notRunCount: reqCount(raw, 'notRunCount'),
    errorCount: reqCount(raw, 'errorCount'),
    mean: reqUnitOrNull(raw['mean'], `${metric}.mean`),
    min: reqUnitOrNull(raw['min'], `${metric}.min`),
    max: reqUnitOrNull(raw['max'], `${metric}.max`),
  };
}

function parseSummaryMap(raw: unknown): Readonly<Record<RagasMetricKey, RagasMetricSummaryV1>> {
  if (!isPlainRecord(raw)) throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:summary');
  return {
    contextPrecision: parseMetricSummary(raw['contextPrecision'], 'contextPrecision'),
    contextRecall: parseMetricSummary(raw['contextRecall'], 'contextRecall'),
    faithfulness: parseMetricSummary(raw['faithfulness'], 'faithfulness'),
    responseRelevancy: parseMetricSummary(raw['responseRelevancy'], 'responseRelevancy'),
    factualCorrectness: parseMetricSummary(raw['factualCorrectness'], 'factualCorrectness'),
  };
}

function parseTurnEvaluation(raw: unknown): RagasTurnEvaluationV1 {
  if (!isPlainRecord(raw) || !isCellStatus(raw['status']) || !isPlainRecord(raw['metrics'])) {
    throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:turn');
  }
  const split = raw['split'];
  const category = raw['category'];
  const sizeBand = raw['sizeBand'];
  if (
    (split !== 'development' && split !== 'development-regression' && split !== 'held-out') ||
    typeof category !== 'string' ||
    !QUESTION_EVALUATION_CATEGORIES.some(c => c === category) ||
    (sizeBand !== 'small' && sizeBand !== 'medium' && sizeBand !== 'large')
  ) {
    throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:turn-meta');
  }
  const m = raw['metrics'];
  const metrics: RagasMetricsMapV1 = {
    contextPrecision: parseMetricCell(m['contextPrecision'], 'contextPrecision'),
    contextRecall: parseMetricCell(m['contextRecall'], 'contextRecall'),
    faithfulness: parseMetricCell(m['faithfulness'], 'faithfulness'),
    responseRelevancy: parseMetricCell(m['responseRelevancy'], 'responseRelevancy'),
    factualCorrectness: parseMetricCell(m['factualCorrectness'], 'factualCorrectness'),
  };
  const reason = cleanText(raw['reason'], 256);
  return {
    caseId: reqString(raw, 'caseId', 128),
    repetition: reqCount(raw, 'repetition'),
    turnIndex: reqCount(raw, 'turnIndex'),
    split,
    category: category as QuestionEvaluationCategory,
    sizeBand,
    status: raw['status'],
    ...(reason ? { reason } : {}),
    question: cleanText(raw['question'], 2048),
    contextCount: reqCount(raw, 'contextCount'),
    metrics,
  };
}

export function parseRagasReportInput(raw: unknown, expected?: { readonly experimentId: string; readonly bindingDigest: string }): LiveCampaignRagasReportV1 {
  if (!isPlainRecord(raw)) throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:root');
  if (raw['schemaVersion'] !== LIVE_RAGAS_VERSION || raw['role'] !== 'supplemental-advisory' || raw['replacesAcceptanceGate'] !== false) {
    throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:header');
  }
  const experimentId = reqString(raw, 'experimentId', 128);
  const bindingDigest = reqString(raw, 'bindingDigest', 128);
  if (expected && (experimentId !== expected.experimentId || bindingDigest !== expected.bindingDigest)) {
    throw new Error('LIVE_CAMPAIGN_RAGAS_BINDING_MISMATCH');
  }
  if (!isPlainRecord(raw['evaluator']) || !Array.isArray(raw['byDimension']) || !Array.isArray(raw['turns'])) {
    throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:sections');
  }
  const ev = raw['evaluator'];
  const byDimension: RagasDisaggregatedBucketV1[] = raw['byDimension'].map(bucket => {
    if (!isPlainRecord(bucket)) throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:bucket');
    const dim = bucket['dimension'];
    if (dim !== 'overall' && dim !== 'split' && dim !== 'category' && dim !== 'sizeBand' && dim !== 'repetition') {
      throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:bucket.dimension');
    }
    return {
      dimension: dim,
      key: reqString(bucket, 'key', 128),
      totalTurns: reqCount(bucket, 'totalTurns'),
      evaluatedTurns: reqCount(bucket, 'evaluatedTurns'),
      notApplicableTurns: reqCount(bucket, 'notApplicableTurns'),
      notRunTurns: reqCount(bucket, 'notRunTurns'),
      errorTurns: reqCount(bucket, 'errorTurns'),
      metrics: parseSummaryMap(bucket['metrics']),
    };
  });
  const statusRaw = raw['status'];
  const status = statusRaw === 'completed' || statusRaw === 'paused' ? statusRaw : undefined;
  const pauseReasonRaw = raw['pauseReason'];
  const pauseReason = typeof pauseReasonRaw === 'string' ? cleanText(pauseReasonRaw, 256) : pauseReasonRaw === null ? null : undefined;
  let sampling: LiveCampaignRagasReportV1['sampling'];
  if (raw['sampling'] !== undefined) {
    const sp = raw['sampling'];
    if (!isPlainRecord(sp) || !Array.isArray(sp['selectedCaseIds'])) {
      throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:sampling');
    }
    const rawIds: readonly unknown[] = sp['selectedCaseIds'];
    sampling = {
      mode: reqString(sp, 'mode', 64),
      selectedCaseIds: rawIds.map(id => {
        const s = cleanText(id, 128);
        if (!s) throw new Error('LIVE_CAMPAIGN_RAGAS_INVALID:sampling.selectedCaseIds');
        return s;
      }),
      totalCampaignCases: reqCount(sp, 'totalCampaignCases'),
      sampledCases: reqCount(sp, 'sampledCases'),
      heldOutCount: reqCount(sp, 'heldOutCount'),
      behaviorCount: reqCount(sp, 'behaviorCount'),
      excludedCount: reqCount(sp, 'excludedCount'),
      note: reqString(sp, 'note', 512),
    };
  }
  return {
    schemaVersion: LIVE_RAGAS_VERSION,
    role: 'supplemental-advisory',
    replacesAcceptanceGate: false,
    ...(status ? { status } : {}),
    ...(pauseReason !== undefined ? { pauseReason } : {}),
    experimentId,
    bindingDigest,
    evaluator: {
      provider: reqString(ev, 'provider', 64),
      model: reqString(ev, 'model', 128),
      embeddingModel: reqString(ev, 'embeddingModel', 128),
      ragasVersion: reqString(ev, 'ragasVersion', 64),
    },
    generatedAt: reqString(raw, 'generatedAt', 64),
    ...(sampling ? { sampling } : {}),
    overall: parseSummaryMap(raw['overall']),
    byDimension,
    turns: raw['turns'].map(parseTurnEvaluation),
  };
}
