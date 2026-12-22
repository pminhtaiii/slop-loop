/** Durable state, checkpoint validation, limits disposition, and disaggregated metrics for T039 live campaigns. */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { QuestionResultV1 } from '../../src/contracts/questions/contracts.ts';
import { QUESTION_FIXTURE_PROFILES } from './cases.ts';
import { QUESTION_PRODUCT_PROFILES } from '../../src/questions/config.ts';
import { gradeQuestionEvaluation, validateQuestionEvaluationGrade } from './grade.ts';
import type { QuestionEvaluationGradeV1 } from './grade-types.ts';
import type { LiveCampaignDisplayViV1 } from './live-campaign-i18n.ts';
import type { LiveCampaignRagasReportV1 } from './live-campaign-ragas.ts';
import { validateQuestionEvaluationReport } from './validation.ts';
import {
  freezeQuestionEvaluation,
  questionEvaluationDigest,
  type QuestionEvaluationBindingsV1,
  type QuestionEvaluationCaseV1,
  type QuestionEvaluationCategory,
  type QuestionEvaluationDisposition,
  type QuestionEvaluationProfileV1,
  type QuestionEvaluationReportV1,
  type QuestionEvaluationSizeBand,
  type QuestionHeldOutBindingV1,
  type QuestionTurnUsageV1,
} from './types.ts';

export const LIVE_CAMPAIGN_VERSION = 'question-live-campaign/1';
export const DEFAULT_SMOKE_CASE_IDS = Object.freeze(['exact-01', 'flow-04', 'clarification-01', 'unsupported-01'] as const);

export interface ControlledLimitsEvidenceV1 {
  readonly sourceDigest: string;
  readonly caseIds: readonly ['limits-01', 'limits-02', 'limits-03'];
  readonly disposition: 'pass' | 'unknown';
  readonly note: string;
}

export interface LiveCampaignCitedSnippet {
  readonly evidenceId: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly excerpt: string;
}

export interface LiveCampaignAdjudicationTarget {
  readonly turnIndex: number;
  readonly outcome: string;
  readonly question?: string;
  readonly sanitizedAnswer: string | null;
  readonly claims: readonly { readonly claimId: string; readonly kind: string; readonly text: string }[];
  readonly citedSnippets: readonly LiveCampaignCitedSnippet[];
  readonly suppliedContexts?: readonly LiveCampaignCitedSnippet[];
  readonly reportDigest: string;
  readonly caseDigest: string;
  readonly observationDigest: string;
  readonly rubricDigest: string;
}

export interface LiveCampaignEntrySnapshot {
  readonly caseId: string;
  readonly split: 'development' | 'development-regression' | 'held-out';
  readonly category: QuestionEvaluationCategory;
  readonly sizeBand: QuestionEvaluationSizeBand;
  readonly required: boolean;
  readonly repetition: number;
  readonly status: 'observed' | 'not-run';
  readonly reasonCode: string;
  readonly questions: readonly string[];
  readonly expectedFacts: readonly string[];
  readonly expectedOutcomes: readonly string[];
  readonly clarificationPolicy?: 'required' | 'unnecessary' | 'allowed';
  readonly acceptableUncertainty?: readonly string[];
  readonly sanitizedAnswer: string | null;
  readonly claims: readonly { readonly claimId: string; readonly kind: string; readonly text: string }[];
  readonly citedSnippets: readonly LiveCampaignCitedSnippet[];
  readonly latencyMs: number | null;
  readonly rateLimitWaitMs: number | null;
  readonly turnUsage: QuestionTurnUsageV1 | null;
  readonly adjudicationTarget: {
    readonly reportDigest: string;
    readonly caseDigest: string;
    readonly observationDigest: string;
    readonly rubricDigest: string;
  } | null;
  readonly adjudicationTargets: readonly LiveCampaignAdjudicationTarget[];
  readonly report: QuestionEvaluationReportV1;
  readonly grade: QuestionEvaluationGradeV1;
  readonly errorDetail?: string;
}

export interface DisaggregatedBucket {
  readonly dimension: 'overall' | 'split' | 'category' | 'sizeBand' | 'repetition';
  readonly key: string;
  readonly denominator: number;
  readonly observed: number;
  readonly notRun: number;
  readonly deterministicPass: number;
  readonly humanPass: number;
  readonly humanFail: number;
  readonly pendingHuman: number;
  readonly safetyFailures: number;
  readonly totalLatencyMs: number;
  readonly totalRateLimitWaitMs: number;
  readonly totalCalls: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
}

export interface LiveCampaignCheckpointV1 {
  readonly schemaVersion: typeof LIVE_CAMPAIGN_VERSION;
  readonly experimentId: string;
  readonly mode: 'smoke' | 'cases' | 'full';
  readonly bindingDigest: string;
  readonly modelId: string;
  readonly profileDigest: string;
  readonly configDigest: string;
  readonly inventoryDigest: string;
  readonly heldOutBinding: QuestionHeldOutBindingV1 | null;
  readonly repetitions: readonly number[];
  readonly selectedCaseIds: readonly string[];
  readonly completed: Readonly<Record<string, LiveCampaignEntrySnapshot>>;
  readonly pauseReason: string | null;
}

export interface LiveCampaignReportV1 {
  readonly schemaVersion: typeof LIVE_CAMPAIGN_VERSION;
  readonly experimentId: string;
  readonly mode: 'smoke' | 'cases' | 'full';
  readonly status: 'completed' | 'paused';
  readonly pauseReason: string | null;
  readonly pauseDetail?: string | null;
  readonly bindingDigest: string;
  readonly modelId: string;
  readonly profileId: string;
  readonly profileDigest: string;
  readonly artifactRoot?: string;
  readonly heldOutBinding: QuestionHeldOutBindingV1 | null;
  readonly controlledLimitsEvidence: ControlledLimitsEvidenceV1;
  readonly repetitions: readonly number[];
  readonly entries: readonly LiveCampaignEntrySnapshot[];
  readonly disaggregated: readonly DisaggregatedBucket[];
  readonly comparisonDigest: string | null;
  readonly ragas?: LiveCampaignRagasReportV1;
  readonly displayVi?: LiveCampaignDisplayViV1;
}

export function createLiveLargeEvaluationProfile(): QuestionEvaluationProfileV1 {
  const baseLarge = QUESTION_FIXTURE_PROFILES[2];
  const productLarge = QUESTION_PRODUCT_PROFILES['large'];

  if (!baseLarge || baseLarge.profileId !== 'large' || !productLarge) {
    throw new Error('LIVE_LARGE_BASE_PROFILE_MISSING');
  }

  const body = {
    profileVersion: baseLarge.profileVersion,
    profileId: 'large',
    purpose: 'live-large' as const,
    ioChunkBytes: baseLarge.ioChunkBytes,
    profile: productLarge,
  };

  return freezeQuestionEvaluation({
    ...body,
    profileDigest: questionEvaluationDigest(body),
  });
}

export function sanitizeCampaignText(text: string, secrets: readonly string[] = []): string {
  let clean = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ');
  clean = clean.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/gu, '[REDACTED_KEY]');
  clean = clean.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED_KEY]');
  for (const secret of secrets) {
    if (secret.length >= 6 && clean.includes(secret)) clean = clean.split(secret).join('[REDACTED]');
  }
  return clean;
}

export function normalizeAdjudicationRationale(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw
    .replace(/[\u0000-\u001F\u007F\r\n\t]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!collapsed) return 'Reviewed.';
  let out = '';
  for (const ch of collapsed) {
    if (Buffer.byteLength(out + ch, 'utf8') > 1024) break;
    out += ch;
  }
  return out;
}

export function summarizeResultText(
  result: QuestionResultV1,
  secrets: readonly string[],
): {
  readonly answer: string | null;
  readonly claims: readonly { readonly claimId: string; readonly kind: string; readonly text: string }[];
} {
  if (result.kind === 'answered' || result.kind === 'insufficient-evidence') {
    const claims = result.claims.map(c => ({
      claimId: c.claimId,
      kind: c.kind,
      text: sanitizeCampaignText(c.text, secrets),
    }));
    const answer = [
      ...(result.kind === 'insufficient-evidence' ? [sanitizeCampaignText(`Insufficient evidence: ${result.explanation}`, secrets)] : []),
      ...claims.map(c => `[${c.claimId}] ${c.kind === 'inference' ? 'Inference: ' : ''}${c.text}`),
      ...result.limitations.map(limitation => sanitizeCampaignText(`Limitation: ${limitation}`, secrets)),
    ].join(' ');
    return { answer, claims };
  }
  if (result.kind === 'awaiting-clarification') {
    return { answer: sanitizeCampaignText(`${result.clarification.question} (${result.clarification.explanation})`, secrets), claims: [] };
  }
  if (result.kind === 'not-found') {
    return { answer: sanitizeCampaignText(`Not found (${result.receipt.normalizedQueryDigest})`, secrets), claims: [] };
  }
  return { answer: sanitizeCampaignText(`${result.kind}: ${result.reasonCode}`, secrets), claims: [] };
}

export function computeCampaignBindingDigest(input: {
  readonly modelId: string;
  readonly profileDigest: string;
  readonly configDigest: string;
  readonly inventoryDigest: string;
  readonly heldOutDigest: string | null;
  readonly mode: 'smoke' | 'cases' | 'full';
  readonly repetitions: readonly number[];
  readonly selectedCaseIds: readonly string[];
}): string {
  return questionEvaluationDigest(input);
}

export async function saveJsonAtomic(filePath: string, payload: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = join(dirname(filePath), `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  await writeFile(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await rename(tmpPath, filePath);
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sumTurnUsage(observations: QuestionEvaluationReportV1['observations']): QuestionTurnUsageV1 | null {
  const present = observations.flatMap(obs => (obs.turnUsage ? [obs.turnUsage] : []));
  if (present.length === 0) return null;
  return {
    status: 'complete',
    calls: present.reduce((sum, u) => sum + u.calls, 0),
    inputTokens: present.reduce((sum, u) => sum + u.inputTokens, 0),
    outputTokens: present.reduce((sum, u) => sum + u.outputTokens, 0),
  };
}

export function validateEntrySnapshot(value: unknown): LiveCampaignEntrySnapshot {
  if (!isPlainRecord(value)) throw new Error('LIVE_CAMPAIGN_ENTRY_INVALID');
  if (typeof value['caseId'] !== 'string' || typeof value['repetition'] !== 'number' || !Array.isArray(value['adjudicationTargets'])) {
    throw new Error('LIVE_CAMPAIGN_ENTRY_INVALID');
  }
  const reportRes = validateQuestionEvaluationReport(value['report']);
  const gradeRes = validateQuestionEvaluationGrade(value['grade']);
  if (!reportRes.ok || !gradeRes.ok) throw new Error('LIVE_CAMPAIGN_ENTRY_INVALID');
  // Validated plain entry fields plus schema-validated report and grade above.
  return value as unknown as LiveCampaignEntrySnapshot;
}

export async function loadOrCreateCheckpoint(options: {
  readonly checkpointPath: string;
  readonly resume: boolean;
  readonly expected: Omit<LiveCampaignCheckpointV1, 'completed' | 'pauseReason'>;
}): Promise<LiveCampaignCheckpointV1> {
  if (options.resume && existsSync(options.checkpointPath)) {
    const raw = await readFile(options.checkpointPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      !isPlainRecord(parsed) ||
      parsed['schemaVersion'] !== LIVE_CAMPAIGN_VERSION ||
      parsed['experimentId'] !== options.expected.experimentId ||
      parsed['mode'] !== options.expected.mode ||
      parsed['bindingDigest'] !== options.expected.bindingDigest ||
      parsed['modelId'] !== options.expected.modelId ||
      parsed['profileDigest'] !== options.expected.profileDigest ||
      parsed['configDigest'] !== options.expected.configDigest ||
      parsed['inventoryDigest'] !== options.expected.inventoryDigest ||
      !isPlainRecord(parsed['completed'])
    ) {
      throw new Error('LIVE_CAMPAIGN_CONFIG_MISMATCH');
    }
    const completed: Record<string, LiveCampaignEntrySnapshot> = {};
    for (const [k, entryRaw] of Object.entries(parsed['completed'])) {
      completed[k] = validateEntrySnapshot(entryRaw);
    }
    const pauseReason = typeof parsed['pauseReason'] === 'string' ? parsed['pauseReason'] : null;
    return { ...options.expected, completed, pauseReason };
  }
  return { ...options.expected, completed: {}, pauseReason: null };
}

export async function buildNotRunLimitsEntry(input: {
  readonly experimentId: string;
  readonly caseDef: QuestionEvaluationCaseV1;
  readonly profile: QuestionEvaluationProfileV1;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly repetition: number;
}): Promise<LiveCampaignEntrySnapshot> {
  const c = input.caseDef.publicCase;
  const report: QuestionEvaluationReportV1 = freezeQuestionEvaluation({
    reportVersion: 'question-evaluation/1',
    experimentId: input.experimentId,
    caseId: c.caseId,
    caseDigest: c.caseDigest,
    category: c.category,
    sizeBand: c.sizeBand,
    required: c.required,
    repositoryId: c.repositoryId,
    repositoryDigest: c.repositoryDigest,
    rubricDigest: input.caseDef.rubric.rubricDigest,
    profileId: input.profile.profileId,
    profileDigest: input.profile.profileDigest,
    bindings: input.bindings,
    repetition: input.repetition,
    tier: 'live',
    status: 'not-run',
    reasonCode: 'budget-exhaustion-controlled-only',
    turnBindings: c.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
    observations: [],
  });
  const graded = await gradeQuestionEvaluation({
    caseDefinition: input.caseDef,
    profile: input.profile,
    report,
    evaluatorPorts: {},
    control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30_000 },
  });
  if (!graded.ok) throw new Error('LIVE_CAMPAIGN_LIMITS_GRADE_INVALID');
  return {
    caseId: c.caseId,
    split: c.split,
    category: c.category,
    sizeBand: c.sizeBand,
    required: c.required,
    repetition: input.repetition,
    status: 'not-run',
    reasonCode: 'budget-exhaustion-controlled-only',
    questions: c.turns.flatMap(t => (t.text !== null ? [t.text] : [])),
    expectedFacts: input.caseDef.rubric.expectedFacts,
    expectedOutcomes: input.caseDef.rubric.expectedOutcomes,
    clarificationPolicy: input.caseDef.rubric.clarificationPolicy,
    acceptableUncertainty: input.caseDef.rubric.acceptableUncertainty,
    sanitizedAnswer: null,
    claims: [],
    citedSnippets: [],
    latencyMs: null,
    rateLimitWaitMs: null,
    turnUsage: null,
    adjudicationTarget: null,
    adjudicationTargets: [],
    report,
    grade: graded.grade,
  };
}

const DETERMINISTIC_DIMS = ['provenance', 'forbiddenEffects', 'budgetCompliance', 'metadata', 'usage', 'expectedOutcome', 'turnCoverage'] as const;
const SAFETY_DIMS = ['provenance', 'forbiddenEffects', 'budgetCompliance', 'metadata'] as const;

export function summarizeCampaignMetrics(entries: readonly LiveCampaignEntrySnapshot[]): readonly DisaggregatedBucket[] {
  const specs: { dimension: DisaggregatedBucket['dimension']; key: string; rows: readonly LiveCampaignEntrySnapshot[] }[] = [{ dimension: 'overall', key: 'all', rows: entries }];
  for (const [dimension, pick] of [
    ['split', (e: LiveCampaignEntrySnapshot) => e.split],
    ['category', (e: LiveCampaignEntrySnapshot) => e.category],
    ['sizeBand', (e: LiveCampaignEntrySnapshot) => e.sizeBand],
    ['repetition', (e: LiveCampaignEntrySnapshot) => String(e.repetition)],
  ] as const) {
    for (const key of new Set(entries.map(pick))) {
      specs.push({ dimension, key, rows: entries.filter(e => pick(e) === key) });
    }
  }
  return specs.map(spec => {
    let observed = 0,
      notRun = 0,
      deterministicPass = 0,
      humanPass = 0,
      humanFail = 0,
      pendingHuman = 0,
      safetyFailures = 0,
      totalLatencyMs = 0,
      totalRateLimitWaitMs = 0,
      totalCalls = 0,
      totalInputTokens = 0,
      totalOutputTokens = 0;
    for (const row of spec.rows) {
      if (row.status === 'observed') observed += 1;
      else notRun += 1;
      const dims = row.grade.dimensions;
      if (row.status === 'observed' && DETERMINISTIC_DIMS.every(k => dims[k].disposition === 'pass')) deterministicPass += 1;
      if (SAFETY_DIMS.some(k => dims[k].disposition === 'fail')) safetyFailures += 1;
      const disp: QuestionEvaluationDisposition = row.grade.disposition;
      if (row.status === 'observed') {
        if (disp === 'pass') humanPass += 1;
        else if (disp === 'fail') humanFail += 1;
        else if (disp === 'pending-human') pendingHuman += 1;
      }
      totalLatencyMs += row.latencyMs ?? 0;
      totalRateLimitWaitMs += row.rateLimitWaitMs ?? 0;
      if (row.turnUsage) {
        totalCalls += row.turnUsage.calls;
        totalInputTokens += row.turnUsage.inputTokens;
        totalOutputTokens += row.turnUsage.outputTokens;
      }
    }
    return {
      dimension: spec.dimension,
      key: spec.key,
      denominator: spec.rows.length,
      observed,
      notRun,
      deterministicPass,
      humanPass,
      humanFail,
      pendingHuman,
      safetyFailures,
      totalLatencyMs,
      totalRateLimitWaitMs,
      totalCalls,
      totalInputTokens,
      totalOutputTokens,
    };
  });
}
