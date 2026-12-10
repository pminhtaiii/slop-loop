/** Manual adjudication regrade pipeline extracted from live-campaign.ts. */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { QUESTION_EVALUATION_CASES } from './cases.ts';
import { compareQuestionEvaluations } from './compare.ts';
import { gradeQuestionEvaluation } from './grade.ts';
import { QUESTION_HUMAN_VERSION, type QuestionGradeArtifactRequest, type QuestionHumanAdjudicationV1 } from './grade-types.ts';
import { createHeldOutBinding } from './held-out-loader.ts';
import { parseDisplayViInput } from './live-campaign-i18n.ts';
import { parseRagasReportInput } from './live-campaign-ragas.ts';
import {
  createLiveLargeEvaluationProfile,
  isPlainRecord,
  LIVE_CAMPAIGN_VERSION,
  normalizeAdjudicationRationale,
  saveJsonAtomic,
  summarizeCampaignMetrics,
  validateEntrySnapshot,
  type ControlledLimitsEvidenceV1,
  type LiveCampaignEntrySnapshot,
  type LiveCampaignReportV1,
} from './live-campaign-state.ts';
import type { LiveCampaignOutcome } from './live-campaign.ts';
import { renderLiveCampaignHtml } from './report-html.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest, type QuestionEvaluationCaseV1, type QuestionHeldOutBindingV1, type QuestionHeldOutInputPortV1 } from './types.ts';

function parseString(rec: Record<string, unknown>, key: string): string {
  const val = rec[key];
  if (typeof val !== 'string' || val.trim().length === 0) throw new Error('LIVE_CAMPAIGN_REGRADE_INPUT_INVALID');
  return val;
}

function parseAdjudicationItem(item: unknown): QuestionHumanAdjudicationV1 {
  if (!isPlainRecord(item) || 'judge' in item || item['schemaVersion'] !== QUESTION_HUMAN_VERSION) {
    throw new Error('LIVE_CAMPAIGN_REGRADE_ADJUDICATION_INVALID');
  }
  const verdict = item['verdict'];
  if (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'pending-human') {
    throw new Error('LIVE_CAMPAIGN_REGRADE_ADJUDICATION_INVALID');
  }
  const sha = (key: string): string => {
    const v = item[key];
    if (typeof v !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(v)) throw new Error('LIVE_CAMPAIGN_REGRADE_ADJUDICATION_INVALID');
    return v;
  };
  const evaluatorId = typeof item['evaluatorId'] === 'string' && item['evaluatorId'].trim().length > 0 ? item['evaluatorId'] : 'human-reviewer-1';
  return {
    schemaVersion: QUESTION_HUMAN_VERSION,
    evaluatorId,
    reportDigest: sha('reportDigest'),
    caseDigest: sha('caseDigest'),
    observationDigest: sha('observationDigest'),
    rubricDigest: sha('rubricDigest'),
    verdict,
    rationale: normalizeAdjudicationRationale(item['rationale']),
  };
}

function parseCampaignInput(raw: unknown): Omit<LiveCampaignReportV1, 'entries'> & { readonly entries: readonly LiveCampaignEntrySnapshot[] } {
  if (!isPlainRecord(raw) || raw['schemaVersion'] !== LIVE_CAMPAIGN_VERSION || !Array.isArray(raw['entries']) || !Array.isArray(raw['repetitions'])) {
    throw new Error('LIVE_CAMPAIGN_REGRADE_INPUT_INVALID');
  }
  const mode = raw['mode'];
  const status = raw['status'];
  if ((mode !== 'smoke' && mode !== 'cases' && mode !== 'full') || (status !== 'completed' && status !== 'paused')) {
    throw new Error('LIVE_CAMPAIGN_REGRADE_INPUT_INVALID');
  }
  const repetitions = raw['repetitions'].filter((r): r is number => typeof r === 'number' && Number.isSafeInteger(r) && r >= 1);
  if (repetitions.length !== raw['repetitions'].length) throw new Error('LIVE_CAMPAIGN_REGRADE_INPUT_INVALID');
  const entries = raw['entries'].map(validateEntrySnapshot);
  const artifactRoot = typeof raw['artifactRoot'] === 'string' ? raw['artifactRoot'] : undefined;
  const heldOutBinding = (isPlainRecord(raw['heldOutBinding']) ? raw['heldOutBinding'] : null) as QuestionHeldOutBindingV1 | null;
  const controlledLimits = raw['controlledLimitsEvidence'];
  if (!isPlainRecord(controlledLimits)) throw new Error('LIVE_CAMPAIGN_REGRADE_INPUT_INVALID');
  const experimentId = parseString(raw, 'experimentId');
  const bindingDigest = parseString(raw, 'bindingDigest');
  const ragas = raw['ragas'] !== undefined ? parseRagasReportInput(raw['ragas'], { experimentId, bindingDigest }) : undefined;
  const displayVi = raw['displayVi'] !== undefined ? parseDisplayViInput(raw['displayVi'], { experimentId, bindingDigest }) : undefined;
  const pauseDetail = typeof raw['pauseDetail'] === 'string' ? raw['pauseDetail'] : raw['pauseDetail'] === null ? null : undefined;
  return {
    schemaVersion: LIVE_CAMPAIGN_VERSION,
    experimentId,
    mode,
    status,
    pauseReason: typeof raw['pauseReason'] === 'string' ? raw['pauseReason'] : null,
    ...(pauseDetail !== undefined ? { pauseDetail } : {}),
    bindingDigest,
    modelId: parseString(raw, 'modelId'),
    profileId: parseString(raw, 'profileId'),
    profileDigest: parseString(raw, 'profileDigest'),
    ...(artifactRoot ? { artifactRoot } : {}),
    heldOutBinding,
    controlledLimitsEvidence: controlledLimits as unknown as ControlledLimitsEvidenceV1,
    repetitions,
    entries,
    disaggregated: [],
    comparisonDigest: typeof raw['comparisonDigest'] === 'string' ? raw['comparisonDigest'] : null,
    ...(ragas ? { ragas } : {}),
    ...(displayVi ? { displayVi } : {}),
  };
}

export interface RegradeLiveCampaignOptions {
  readonly campaignJsonPath: string;
  readonly adjudicationsPath: string;
  readonly outDir: string;
  readonly ragasPath?: string;
  readonly translationsPath?: string;
  readonly artifactRoot?: string;
  readonly behaviorCases?: readonly QuestionEvaluationCaseV1[];
  readonly heldOutInputPort?: QuestionHeldOutInputPortV1;
  readonly secrets?: readonly string[];
}

export interface MergeRagasCampaignOptions {
  readonly campaignJsonPath: string;
  readonly ragasPath?: string;
  readonly translationsPath?: string;
  readonly outDir: string;
  readonly secrets?: readonly string[];
}

export async function mergeRagasIntoLiveCampaign(options: MergeRagasCampaignOptions): Promise<LiveCampaignOutcome> {
  if (!options.ragasPath && !options.translationsPath) {
    throw new Error('LIVE_CAMPAIGN_MERGE_INPUT_MISSING');
  }
  const rawCampaign: unknown = JSON.parse(await readFile(options.campaignJsonPath, 'utf8'));
  const campaignRaw = parseCampaignInput(rawCampaign);
  const expected = { experimentId: campaignRaw.experimentId, bindingDigest: campaignRaw.bindingDigest };
  const ragas = options.ragasPath ? parseRagasReportInput(JSON.parse(await readFile(options.ragasPath, 'utf8')), expected) : campaignRaw.ragas;
  const displayVi = options.translationsPath ? parseDisplayViInput(JSON.parse(await readFile(options.translationsPath, 'utf8')), expected) : campaignRaw.displayVi;
  const mergedReport: LiveCampaignReportV1 = {
    ...campaignRaw,
    disaggregated: summarizeCampaignMetrics(campaignRaw.entries),
    ...(ragas ? { ragas } : {}),
    ...(displayVi ? { displayVi } : {}),
  };
  await mkdir(options.outDir, { recursive: true });
  const jsonPath = join(options.outDir, 'campaign-report-ragas.json');
  const htmlPath = join(options.outDir, 'campaign-report-ragas.html');
  await saveJsonAtomic(jsonPath, mergedReport);
  await writeFile(htmlPath, renderLiveCampaignHtml(mergedReport, options.secrets ?? []), 'utf8');
  return { report: mergedReport, jsonPath, htmlPath, checkpointPath: join(options.outDir, 'checkpoint.json') };
}

export async function regradeLiveQuestionCampaign(options: RegradeLiveCampaignOptions): Promise<LiveCampaignOutcome> {
  const campaignRaw = parseCampaignInput(JSON.parse(await readFile(options.campaignJsonPath, 'utf8')));
  const rawAdj: unknown = JSON.parse(await readFile(options.adjudicationsPath, 'utf8'));
  if (!Array.isArray(rawAdj)) throw new Error('LIVE_CAMPAIGN_REGRADE_INPUT_INVALID');
  const behavior = options.behaviorCases ?? QUESTION_EVALUATION_CASES;
  const loadedHeldOut = options.heldOutInputPort ? await options.heldOutInputPort.load() : null;
  const heldOutCases = loadedHeldOut?.status === 'available' ? loadedHeldOut.cases : [];
  const heldOutBinding = loadedHeldOut?.status === 'available' ? createHeldOutBinding(loadedHeldOut) : campaignRaw.heldOutBinding;
  const profile = createLiveLargeEvaluationProfile();

  const normalizedAdjudications: QuestionHumanAdjudicationV1[] = rawAdj.map(parseAdjudicationItem);

  const artifactRoot = options.artifactRoot ?? campaignRaw.artifactRoot;
  const regradedEntries: LiveCampaignEntrySnapshot[] = [];
  const selectedCasesById = new Map<string, QuestionEvaluationCaseV1>();
  for (const entry of campaignRaw.entries) {
    const caseDef = behavior.find(c => c.publicCase.caseId === entry.caseId) ?? heldOutCases.find(c => c.publicCase.caseId === entry.caseId);
    if (!caseDef) throw new Error(`LIVE_CAMPAIGN_REGRADE_CASE_MISSING:${entry.caseId}`);
    selectedCasesById.set(entry.caseId, caseDef);
    const entryReportDigest = questionEvaluationDigest(entry.report);
    const obsDigests = new Set(entry.report.observations.map(o => o.observationDigest));
    const matchingHumans = normalizedAdjudications.filter(a => a.reportDigest === entryReportDigest && obsDigests.has(a.observationDigest));
    const graded = await gradeQuestionEvaluation({
      caseDefinition: caseDef,
      profile,
      report: entry.report,
      evaluatorPorts: {
        ...(matchingHumans.length > 0 ? { humanDecisions: matchingHumans } : {}),
        ...(entry.status === 'observed' && artifactRoot
          ? {
              async loadArtifact(req: QuestionGradeArtifactRequest) {
                const file = join(artifactRoot, `${req.artifact.reference}.json`);
                if (!existsSync(file)) return null;
                return JSON.parse(await readFile(file, 'utf8'));
              },
            }
          : {}),
      },
      control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30_000 },
    });
    if (!graded.ok) throw new Error(`LIVE_CAMPAIGN_REGRADE_GRADE_FAILED:${entry.caseId}`);
    regradedEntries.push({ ...entry, grade: graded.grade });
  }

  let comparisonDigest = campaignRaw.comparisonDigest;
  const firstObserved = regradedEntries[0]?.report;
  const selectedCases = Array.from(selectedCasesById.values());
  if (firstObserved && regradedEntries.length === selectedCases.length * campaignRaw.repetitions.length && (campaignRaw.repetitions.length === 2 || campaignRaw.repetitions.length === 3)) {
    const selBody = {
      experimentId: campaignRaw.experimentId,
      tier: 'live' as const,
      bindings: firstObserved.bindings,
      ...(heldOutBinding && selectedCases.some(c => c.publicCase.split === 'held-out') ? { heldOutBinding } : {}),
      cases: selectedCases,
      profiles: [profile],
      repetitions: campaignRaw.repetitions,
    };
    const selection = freezeQuestionEvaluation({ ...selBody, selectionDigest: questionEvaluationDigest(selBody) });
    const cmp = await compareQuestionEvaluations({
      selection,
      reports: regradedEntries.map(e => e.report),
      grades: regradedEntries.map(e => e.grade),
    });
    if (!cmp.ok) throw new Error('LIVE_CAMPAIGN_REGRADE_COMPARISON_INVALID');
    comparisonDigest = questionEvaluationDigest(cmp.comparison);
  }

  const expected = { experimentId: campaignRaw.experimentId, bindingDigest: campaignRaw.bindingDigest };
  const ragas = options.ragasPath ? parseRagasReportInput(JSON.parse(await readFile(options.ragasPath, 'utf8')), expected) : campaignRaw.ragas;
  const displayVi = options.translationsPath ? parseDisplayViInput(JSON.parse(await readFile(options.translationsPath, 'utf8')), expected) : campaignRaw.displayVi;

  const finalReport: LiveCampaignReportV1 = {
    ...campaignRaw,
    entries: regradedEntries,
    disaggregated: summarizeCampaignMetrics(regradedEntries),
    comparisonDigest,
    ...(ragas ? { ragas } : {}),
    ...(displayVi ? { displayVi } : {}),
  };
  await mkdir(options.outDir, { recursive: true });
  const jsonPath = join(options.outDir, 'campaign-report-final.json');
  const htmlPath = join(options.outDir, 'campaign-report-final.html');
  await saveJsonAtomic(jsonPath, finalReport);
  await writeFile(htmlPath, renderLiveCampaignHtml(finalReport, options.secrets ?? []), 'utf8');
  return { report: finalReport, jsonPath, htmlPath, checkpointPath: join(options.outDir, 'checkpoint.json') };
}
