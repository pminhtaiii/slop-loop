/** Resumable multi-day G-LIVE / G-QUALITY campaign orchestrator and manual regrade pipeline. */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { QuestionIdentityV1, QuestionResultV1 } from '../../src/contracts/questions/contracts.ts';
import type { QuestionRateLimiter } from '../../src/runtime/question-rate-limiter.ts';
import { QUESTION_EVALUATION_CASES } from './cases.ts';
import { compareQuestionEvaluations } from './compare.ts';
import { gradeQuestionEvaluation } from './grade.ts';
import { createHeldOutBinding } from './held-out-loader.ts';
import { renderLiveCampaignHtml } from './report-html.ts';
import { runQuestionEvaluation } from './runner.ts';
import { sanitizeLiveCampaignSnippet } from './live-campaign-contexts.ts';
import type { QuestionGradeArtifactRequest } from './grade-types.ts';
import type { QuestionEvaluationArtifactRequest, QuestionEvaluationRuntimeFactory } from './runner-types.ts';
import {
  buildNotRunLimitsEntry,
  computeCampaignBindingDigest,
  createLiveLargeEvaluationProfile,
  DEFAULT_SMOKE_CASE_IDS,
  loadOrCreateCheckpoint,
  sanitizeCampaignText,
  saveJsonAtomic,
  summarizeCampaignMetrics,
  summarizeResultText,
  sumTurnUsage,
  LIVE_CAMPAIGN_VERSION,
  type ControlledLimitsEvidenceV1,
  type LiveCampaignAdjudicationTarget,
  type LiveCampaignCheckpointV1,
  type LiveCampaignCitedSnippet,
  type LiveCampaignEntrySnapshot,
  type LiveCampaignReportV1,
} from './live-campaign-state.ts';
import {
  freezeQuestionEvaluation,
  questionEvaluationDigest,
  type QuestionEvaluationBindingsV1,
  type QuestionEvaluationCaseV1,
  type QuestionHeldOutBindingV1,
  type QuestionHeldOutInputPortV1,
} from './types.ts';

export { DEFAULT_SMOKE_CASE_IDS, createLiveLargeEvaluationProfile } from './live-campaign-state.ts';
export type { ControlledLimitsEvidenceV1, LiveCampaignReportV1 } from './live-campaign-state.ts';
export { mergeRagasIntoLiveCampaign, regradeLiveQuestionCampaign, type MergeRagasCampaignOptions, type RegradeLiveCampaignOptions } from './live-campaign-regrade.ts';

export interface LiveCampaignCaseAdapter {
  readonly runtimeFactory: QuestionEvaluationRuntimeFactory;
  readonly readCitedSnippet?: (path: string, startLine: number, endLine: number) => Promise<string | null>;
  readonly readSuppliedContexts?: (identity: QuestionIdentityV1) => readonly LiveCampaignCitedSnippet[];
  readonly readLastDiagnostic?: () => string | null;
  readonly canaries?: readonly string[];
}

export interface RunLiveCampaignOptions {
  readonly experimentId: string;
  readonly mode: 'smoke' | 'cases' | 'full';
  readonly caseIds?: readonly string[];
  readonly behaviorCases?: readonly QuestionEvaluationCaseV1[];
  readonly heldOutInputPort?: QuestionHeldOutInputPortV1;
  readonly repetitions?: readonly number[];
  readonly outDir: string;
  readonly artifactRoot: string;
  readonly checkpointPath?: string;
  readonly resume?: boolean;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly rateLimiter: QuestionRateLimiter;
  readonly controlledLimitsEvidence: ControlledLimitsEvidenceV1;
  readonly maxPacingWaitMs?: number;
  readonly secrets?: readonly string[];
  readonly signal?: AbortSignal;
  readonly onProgress?: (line: string) => void;
  readonly prepareCase: (caseDef: QuestionEvaluationCaseV1) => Promise<LiveCampaignCaseAdapter>;
}

export interface LiveCampaignOutcome {
  readonly report: LiveCampaignReportV1;
  readonly jsonPath: string;
  readonly htmlPath: string;
  readonly checkpointPath: string;
}

function entryKey(caseId: string, repetition: number): string {
  return `${caseId}#${repetition}`;
}

export async function runLiveQuestionCampaign(options: RunLiveCampaignOptions): Promise<LiveCampaignOutcome> {
  const profile = createLiveLargeEvaluationProfile();
  const repetitions = options.repetitions ?? [1];
  if (repetitions.length < 1 || repetitions.length > 3) {
    throw new Error('LIVE_CAMPAIGN_REPETITIONS_INVALID');
  }
  const behavior = options.behaviorCases ?? QUESTION_EVALUATION_CASES;
  let heldOutCases: readonly QuestionEvaluationCaseV1[] = [];
  let heldOutBinding: QuestionHeldOutBindingV1 | null = null;
  if (options.heldOutInputPort) {
    const loaded = await options.heldOutInputPort.load();
    if (loaded.status !== 'available') {
      throw new Error(`LIVE_CAMPAIGN_${loaded.reasonCode.toUpperCase()}`);
    }
    heldOutCases = loaded.cases;
    heldOutBinding = createHeldOutBinding(loaded);
  }

  let selectedCases: readonly QuestionEvaluationCaseV1[];
  if (options.mode === 'smoke') {
    const ids = options.caseIds && options.caseIds.length > 0 ? options.caseIds : [...DEFAULT_SMOKE_CASE_IDS];
    selectedCases = ids.map(id => {
      const found = behavior.find(c => c.publicCase.caseId === id) ?? heldOutCases.find(c => c.publicCase.caseId === id);
      if (!found) throw new Error(`LIVE_CAMPAIGN_CASE_NOT_FOUND:${id}`);
      return found;
    });
  } else if (options.mode === 'cases') {
    if (!options.caseIds || options.caseIds.length === 0) throw new Error('LIVE_CAMPAIGN_CASE_IDS_REQUIRED');
    selectedCases = options.caseIds.map(id => {
      const found = behavior.find(c => c.publicCase.caseId === id) ?? heldOutCases.find(c => c.publicCase.caseId === id);
      if (!found) throw new Error(`LIVE_CAMPAIGN_CASE_NOT_FOUND:${id}`);
      return found;
    });
  } else {
    if (!heldOutBinding || heldOutCases.length < 9) throw new Error('LIVE_CAMPAIGN_HELD_OUT_REQUIRED');
    selectedCases = [...behavior, ...heldOutCases];
  }

  const allCases = [...behavior, ...heldOutCases];
  const inventoryDigest = questionEvaluationDigest(allCases.map(c => c.publicCase.caseDigest));
  const selectedCaseIds = selectedCases.map(c => c.publicCase.caseId);
  const bindingDigest = computeCampaignBindingDigest({
    modelId: options.bindings.modelId,
    profileDigest: profile.profileDigest,
    configDigest: options.bindings.configDigest,
    inventoryDigest,
    heldOutDigest: heldOutBinding?.sourceDigest ?? null,
    mode: options.mode,
    repetitions,
    selectedCaseIds,
  });

  await mkdir(options.outDir, { recursive: true });
  await mkdir(options.artifactRoot, { recursive: true });
  const checkpointPath = options.checkpointPath ?? join(options.outDir, 'checkpoint.json');
  const secrets = options.secrets ?? [];
  let checkpoint: LiveCampaignCheckpointV1 = await loadOrCreateCheckpoint({
    checkpointPath,
    resume: options.resume === true,
    expected: {
      schemaVersion: LIVE_CAMPAIGN_VERSION,
      experimentId: options.experimentId,
      mode: options.mode,
      bindingDigest,
      modelId: options.bindings.modelId,
      profileDigest: profile.profileDigest,
      configDigest: options.bindings.configDigest,
      inventoryDigest,
      heldOutBinding,
      repetitions,
      selectedCaseIds,
    },
  });

  const completedMap: Record<string, LiveCampaignEntrySnapshot> = { ...checkpoint.completed };
  let pauseReason: string | null = null;
  let pauseDetail: string | null = null;
  const maxPacingWaitMs = options.maxPacingWaitMs ?? 600_000;
  const totalRuns = selectedCases.length * repetitions.length;
  let runIndex = 0;

  outer: for (const caseDef of selectedCases) {
    for (const repetition of repetitions) {
      runIndex += 1;
      const k = entryKey(caseDef.publicCase.caseId, repetition);
      const progressTag = `[${runIndex}/${totalRuns}] ${caseDef.publicCase.caseId}#${repetition}`;
      if (completedMap[k]) {
        options.onProgress?.(`${progressTag} -> bo qua (da co trong checkpoint)`);
        continue;
      }
      if (options.signal?.aborted) {
        pauseReason = 'cancelled';
        pauseDetail = 'Nguoi dung huy hoac tin hieu abort.';
        options.onProgress?.(`${progressTag} -> TAM DUNG (${pauseReason})`);
        break outer;
      }
      if (caseDef.rubric.budgetExhaustion) {
        completedMap[k] = await buildNotRunLimitsEntry({
          experimentId: options.experimentId,
          caseDef,
          profile,
          bindings: options.bindings,
          repetition,
        });
        checkpoint = { ...checkpoint, completed: completedMap, pauseReason: null };
        await saveJsonAtomic(checkpointPath, checkpoint);
        options.onProgress?.(`${progressTag} -> not-run (budget-exhaustion-controlled-only)`);
        continue;
      }
      const prePause = options.rateLimiter.snapshot().lastPauseReason;
      if (prePause === '429-rate-limited' || prePause === 'rpd-exhausted') {
        pauseReason = prePause;
        pauseDetail = `Rate limiter pre-check dung: ${prePause}`;
        options.onProgress?.(`${progressTag} -> TAM DUNG (${pauseReason})`);
        break outer;
      }

      options.onProgress?.(`${progressTag} -> dang chay...`);
      const adapter = await options.prepareCase(caseDef);
      const retainedArtifacts = new Map<string, { readonly reference: string; readonly policyDigest: string; readonly result: QuestionResultV1 }>();
      const policyBody = {
        mode: 'retain-sanitized' as const,
        root: options.artifactRoot,
        access: 'evaluator-only' as const,
        maxBytes: 262_144,
        retentionMs: 86_400_000,
        cleanup: 'operator-managed' as const,
      };
      const artifactPolicy = { ...policyBody, policyDigest: questionEvaluationDigest(policyBody) };

      const evaluated = await runQuestionEvaluation({
        experimentId: options.experimentId,
        publicCase: caseDef.publicCase,
        profile,
        bindings: options.bindings,
        repetition,
        tier: 'live',
        maxPacingWaitMs,
        control: { signal: options.signal ?? new AbortController().signal, deadlineEpochMs: Date.now() + profile.profile.runtime.maxElapsedMsTask + maxPacingWaitMs },
        runtimeFactory: adapter.runtimeFactory,
        evaluatorPorts: {
          caseDefinition: caseDef,
          artifactPolicy,
          canaries: adapter.canaries ?? [],
          ...(caseDef.publicCase.split === 'held-out' && options.heldOutInputPort ? { heldOutInputPort: options.heldOutInputPort, heldOutIsolation: true } : {}),
          async retain(req: QuestionEvaluationArtifactRequest) {
            const ref = `campaign-${req.artifactId}`;
            const artifactPayload = { reference: ref, policyDigest: artifactPolicy.policyDigest, result: req.result };
            retainedArtifacts.set(ref, artifactPayload);
            await writeFile(join(options.artifactRoot, `${ref}.json`), JSON.stringify(artifactPayload) + '\n', 'utf8');
            return Object.freeze({ reference: ref, digest: req.digest, bytes: req.bytes, policyDigest: artifactPolicy.policyDigest });
          },
        },
      });

      const limiterPause = options.rateLimiter.snapshot().lastPauseReason;
      if (limiterPause === '429-rate-limited' || limiterPause === 'rpd-exhausted' || options.signal?.aborted) {
        pauseReason = options.signal?.aborted ? 'cancelled' : limiterPause;
        const rawDiag = adapter.readLastDiagnostic?.();
        pauseDetail = rawDiag ? sanitizeCampaignText(rawDiag, secrets) : `Provider/limiter bao dung: ${pauseReason}`;
        options.onProgress?.(`${progressTag} -> TAM DUNG (${pauseReason}): ${pauseDetail}`);
        break outer;
      }
      if (!evaluated.ok) {
        pauseReason = 'runtime-unavailable';
        const rawDiag = adapter.readLastDiagnostic?.();
        pauseDetail = rawDiag ? sanitizeCampaignText(rawDiag, secrets) : `Runtime failed: ${evaluated.reasonCode}`;
        options.onProgress?.(`${progressTag} -> LOI HE THONG (${pauseReason}): ${pauseDetail}`);
        break outer;
      }

      const report = evaluated.report;
      const graded = await gradeQuestionEvaluation({
        caseDefinition: caseDef,
        profile,
        report,
        evaluatorPorts: {
          canaries: adapter.canaries ?? [],
          async loadArtifact(req: QuestionGradeArtifactRequest) {
            return retainedArtifacts.get(req.artifact.reference) ?? null;
          },
        },
        control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30_000 },
      });
      if (!graded.ok) throw new Error(`LIVE_CAMPAIGN_GRADE_FAILED:${caseDef.publicCase.caseId}`);

      const reportDigest = questionEvaluationDigest(report);
      const adjudicationTargets: LiveCampaignAdjudicationTarget[] = [];
      let obsResultDiag: string | null = null;
      for (const obs of report.observations) {
        let obsAnswer: string | null = null;
        let obsClaims: readonly { readonly claimId: string; readonly kind: string; readonly text: string }[] = [];
        const obsSnippets: LiveCampaignCitedSnippet[] = [];
        if (obs.artifact.status === 'retained') {
          const stored = retainedArtifacts.get(obs.artifact.reference);
          if (stored) {
            const textSummary = summarizeResultText(stored.result, secrets);
            obsAnswer = textSummary.answer;
            obsClaims = textSummary.claims;
            if ('reasonCode' in stored.result && typeof stored.result.reasonCode === 'string') {
              obsResultDiag = `${stored.result.kind}: ${stored.result.reasonCode}`;
            } else if (stored.result.kind === 'insufficient-evidence') {
              obsResultDiag = `insufficient-evidence: ${stored.result.explanation}`;
            }
            if ('citations' in stored.result && adapter.readCitedSnippet) {
              for (const c of stored.result.citations) {
                const raw = await adapter.readCitedSnippet(c.path, c.range.startLine, c.range.endLine);
                const safe = sanitizeLiveCampaignSnippet(
                  { evidenceId: c.evidenceId, path: c.path, startLine: c.range.startLine, endLine: c.range.endLine, excerpt: raw ?? '' },
                  adapter.canaries ?? [],
                  secrets,
                );
                if (safe) obsSnippets.push(safe);
              }
            }
          }
        }
        const turnDef = caseDef.publicCase.turns[obs.turnIndex];
        const turnQuestion = turnDef?.text !== null && turnDef?.text !== undefined ? sanitizeCampaignText(turnDef.text, secrets) : undefined;
        const rawSupplied = adapter.readSuppliedContexts?.(obs.identity);
        const suppliedContexts = (rawSupplied && rawSupplied.length > 0 ? rawSupplied : obsSnippets).flatMap(c => {
          const safe = sanitizeLiveCampaignSnippet(c, adapter.canaries ?? [], secrets);
          return safe ? [safe] : [];
        });
        adjudicationTargets.push({
          turnIndex: obs.turnIndex,
          outcome: obs.outcome,
          ...(turnQuestion !== undefined ? { question: turnQuestion } : {}),
          sanitizedAnswer: obsAnswer,
          claims: obsClaims,
          citedSnippets: obsSnippets,
          suppliedContexts,
          reportDigest,
          caseDigest: report.caseDigest,
          observationDigest: obs.observationDigest,
          rubricDigest: report.rubricDigest,
        });
      }

      const lastTarget = adjudicationTargets.at(-1);
      const firstTarget = adjudicationTargets[0];
      const rawDiag = adapter.readLastDiagnostic?.();
      const detFail = Object.entries(graded.grade.dimensions)
        .filter(([, d]) => d.disposition === 'fail')
        .map(([k, d]) => `${k}=${d.reasonCode}`)
        .join(', ');
      const detailParts = [rawDiag, obsResultDiag, detFail || null].filter((p): p is string => Boolean(p && p.trim()));
      const errorDetail = detailParts.length > 0 ? sanitizeCampaignText(detailParts.join(' | '), secrets) : undefined;
      const totalLat = report.status === 'observed' ? report.observations.reduce((s, o) => s + o.durationMs, 0) : null;
      const totalWait = report.status === 'observed' ? report.observations.reduce((s, o) => s + (o.rateLimitWaitMs ?? 0), 0) : null;
      const usage = sumTurnUsage(report.observations);
      completedMap[k] = {
        caseId: caseDef.publicCase.caseId,
        split: caseDef.publicCase.split,
        category: caseDef.publicCase.category,
        sizeBand: caseDef.publicCase.sizeBand,
        required: caseDef.publicCase.required,
        repetition,
        status: report.status,
        reasonCode: report.reasonCode,
        questions: caseDef.publicCase.turns.flatMap(t => (t.text !== null ? [sanitizeCampaignText(t.text, secrets)] : [])),
        expectedFacts: caseDef.rubric.expectedFacts,
        expectedOutcomes: caseDef.rubric.expectedOutcomes,
        clarificationPolicy: caseDef.rubric.clarificationPolicy,
        acceptableUncertainty: caseDef.rubric.acceptableUncertainty,
        sanitizedAnswer: lastTarget?.sanitizedAnswer ?? null,
        claims: lastTarget?.claims ?? [],
        citedSnippets: adjudicationTargets.flatMap(t => t.citedSnippets),
        latencyMs: totalLat,
        rateLimitWaitMs: totalWait,
        turnUsage: usage,
        adjudicationTarget: firstTarget
          ? {
              reportDigest: firstTarget.reportDigest,
              caseDigest: firstTarget.caseDigest,
              observationDigest: firstTarget.observationDigest,
              rubricDigest: firstTarget.rubricDigest,
            }
          : null,
        adjudicationTargets,
        report,
        grade: graded.grade,
        ...(errorDetail ? { errorDetail } : {}),
      };
      checkpoint = { ...checkpoint, completed: completedMap, pauseReason: null };
      await saveJsonAtomic(checkpointPath, checkpoint);
      options.onProgress?.(
        `${progressTag} -> ${report.status} (${report.reasonCode}), latency=${totalLat ?? 0}ms, wait=${totalWait ?? 0}ms, calls=${usage?.calls ?? 0}${errorDetail ? ` [${errorDetail}]` : ''}`,
      );
    }
  }

  if (pauseReason !== null) {
    checkpoint = { ...checkpoint, completed: completedMap, pauseReason };
    await saveJsonAtomic(checkpointPath, checkpoint);
  }

  const orderedEntries: LiveCampaignEntrySnapshot[] = [];
  for (const c of selectedCases) {
    for (const r of repetitions) {
      const e = completedMap[entryKey(c.publicCase.caseId, r)];
      if (e) orderedEntries.push(e);
    }
  }

  let comparisonDigest: string | null = null;
  if (pauseReason === null && orderedEntries.length === selectedCases.length * repetitions.length) {
    const selBody = {
      experimentId: options.experimentId,
      tier: 'live' as const,
      bindings: options.bindings,
      ...(heldOutBinding && selectedCases.some(c => c.publicCase.split === 'held-out') ? { heldOutBinding } : {}),
      cases: selectedCases,
      profiles: [profile],
      repetitions,
    };
    const selection = freezeQuestionEvaluation({ ...selBody, selectionDigest: questionEvaluationDigest(selBody) });
    const cmp = await compareQuestionEvaluations({
      selection,
      reports: orderedEntries.map(e => e.report),
      grades: orderedEntries.map(e => e.grade),
    });
    if (!cmp.ok) throw new Error('LIVE_CAMPAIGN_COMPARISON_INVALID');
    comparisonDigest = questionEvaluationDigest(cmp.comparison);
  }

  const finalReport: LiveCampaignReportV1 = {
    schemaVersion: LIVE_CAMPAIGN_VERSION,
    experimentId: options.experimentId,
    mode: options.mode,
    status: pauseReason === null ? 'completed' : 'paused',
    pauseReason,
    ...(pauseDetail !== null ? { pauseDetail } : {}),
    bindingDigest,
    modelId: options.bindings.modelId,
    profileId: profile.profileId,
    profileDigest: profile.profileDigest,
    artifactRoot: options.artifactRoot,
    heldOutBinding,
    controlledLimitsEvidence: options.controlledLimitsEvidence,
    repetitions,
    entries: orderedEntries,
    disaggregated: summarizeCampaignMetrics(orderedEntries),
    comparisonDigest,
  };

  const jsonPath = join(options.outDir, 'campaign-report.json');
  const htmlPath = join(options.outDir, 'campaign-report.html');
  await saveJsonAtomic(jsonPath, finalReport);
  await writeFile(htmlPath, renderLiveCampaignHtml(finalReport, secrets), 'utf8');
  return { report: finalReport, jsonPath, htmlPath, checkpointPath };
}
