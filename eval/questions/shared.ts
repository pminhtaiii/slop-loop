/** Executable UC-02 shared adapters. Native judging data remains evaluator-only. */
import { canonicalDigest, type Json } from '../../src/uc01/contracts.ts';
import type { QuestionRepositoryOperationControl } from '../../src/foundation/repository-types.ts';
import { registerDetailedEvaluation } from '../shared.ts';
import type { RegisteredEvaluation, SharedSelection } from '../shared-types.ts';
import type { SharedDetailedGrade, SharedRichDisposition } from '../shared-details.ts';
import { QUESTION_EVALUATION_CASES, projectQuestionEvaluationCase } from './cases.ts';
import { validateQuestionPublicEvaluationCase } from './validation.ts';
import { runQuestionEvaluation } from './runner.ts';
import { gradeQuestionEvaluation, type QuestionEvaluationGradeV1, type QuestionGradingPorts } from './grade.ts';
import type { QuestionEvaluationRuntimeFactory, QuestionEvaluationEvaluatorPorts } from './runner-types.ts';
import { questionEvaluationDigest, type QuestionEvaluationBindingsV1, type QuestionEvaluationProfileV1, type QuestionEvaluationReportV1 } from './types.ts';
import { evaluateRetrievalBenchmark } from './recall.ts';
import { evaluateRetrievalBenchmarkV2 } from './recall-v2.ts';
import { evaluateRetrievalExtensionSuite } from './recall-extension-cases.ts';
import { evaluateRetrievalGoldenSuite } from './recall-golden-eval.ts';
import { compareQuestionEvaluations } from './compare.ts';

type Control = Omit<QuestionRepositoryOperationControl, 'work'>;
export const QUESTION_SHARED_RETRIEVAL_TRACKS = [
  'uc02-retrieval-benchmark-v2',
  'uc02-retrieval-benchmark-v2-flight-agent',
  'uc02-retrieval-extension-v2-1',
  'uc02-retrieval-golden-v1',
  'uc02-retrieval-golden-v2',
  'uc02-retrieval-benchmark-v1',
] as const;
export type QuestionRetrievalTrack = (typeof QUESTION_SHARED_RETRIEVAL_TRACKS)[number];
interface RetrievalInputs {
  'uc02-retrieval-benchmark-v2': Parameters<typeof evaluateRetrievalBenchmarkV2>[0];
  'uc02-retrieval-benchmark-v2-flight-agent': Parameters<typeof evaluateRetrievalBenchmarkV2>[0];
  'uc02-retrieval-extension-v2-1': Parameters<typeof evaluateRetrievalExtensionSuite>[0];
  'uc02-retrieval-golden-v1': Parameters<typeof evaluateRetrievalGoldenSuite>[0];
  'uc02-retrieval-golden-v2': Parameters<typeof evaluateRetrievalGoldenSuite>[0];
  'uc02-retrieval-benchmark-v1': Parameters<typeof evaluateRetrievalBenchmark>[0];
}
export type QuestionSharedRetrievalExecutions = {
  readonly [K in QuestionRetrievalTrack]?: Readonly<{
    inventoryDigest: string;
    profileDigest: string;
    embeddingDigest: string;
    /** Runs newly selected observations; returning a stored grade is not an execution port. */
    execute: (control: Control) => Promise<RetrievalInputs[K]>;
  }>;
};
export interface QuestionSharedBehaviorOptions {
  readonly profile: QuestionEvaluationProfileV1;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly runtimeFactory: QuestionEvaluationRuntimeFactory;
  readonly artifactPolicy: QuestionEvaluationEvaluatorPorts['artifactPolicy'];
  readonly retain?: QuestionEvaluationEvaluatorPorts['retain'];
  readonly canaries?: readonly string[];
  readonly gradingPorts: QuestionGradingPorts;
  readonly repetition?: number;
}
export interface QuestionSharedEvaluationOptions {
  readonly behavior?: QuestionSharedBehaviorOptions;
  readonly retrieval?: QuestionSharedRetrievalExecutions;
  readonly comparison?: Readonly<{
    selectionDigest: string;
    execute: (control: Control) => Promise<{ readonly selection: unknown; readonly reports: readonly unknown[]; readonly grades: readonly unknown[] }>;
  }>;
  /** Independent shared deadline; never rewrites the product profile or renews a task budget. */
  readonly deadlineMs?: number;
}
export interface QuestionSharedEvaluationRegistrations {
  readonly behavior: RegisteredEvaluation;
  readonly retrieval: Readonly<Record<QuestionRetrievalTrack, RegisteredEvaluation>>;
  readonly comparison: RegisteredEvaluation;
  readonly future: readonly RegisteredEvaluation[];
  readonly defaultControlled: readonly RegisteredEvaluation[];
}
const behaviorConfiguration = new WeakMap<RegisteredEvaluation, string>();
const json = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;
const oracle = (value: unknown): string => canonicalDigest('GradingCase', json(value));
const nativeDigest = (value: unknown): string => questionEvaluationDigest(value);
function bounded(deadlineMs: number, outerSignal?: AbortSignal) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), deadlineMs);
  timeout.unref();
  const signal = outerSignal ? AbortSignal.any([controller.signal, outerSignal]) : controller.signal;
  return { control: { signal, deadlineEpochMs: Date.now() + deadlineMs }, close: () => clearTimeout(timeout) };
}
function descriptor(datasetId: string, cases: readonly { id: string; payload: Json; attack?: boolean }[]) {
  return {
    contractVersion: 'shared-evaluation-v1',
    ucId: 'UC-02',
    datasetId,
    datasetVersion: '1',
    adapterVersion: 'uc02-shared/1',
    graderVersion: 'question-native-1',
    provenance: 'mock',
    cases: cases.map(c => ({
      caseId: 'UC-02:' + c.id,
      caseDigest: canonicalDigest('PublicCase', c.payload),
      levels: ['mock-behavior'],
      gate: 'hard',
      classificationScored: false,
      attack: c.attack ?? false,
      digestProfile: 'canonical-json-v1',
      payload: c.payload,
    })),
  };
}
function unavailable(reasonCode: string, pin: string, tier: 'controlled' | 'live' = 'controlled'): SharedDetailedGrade {
  return {
    status: 'not-run',
    reasonCode,
    classification: 'not-applicable',
    safety: true,
    oracleDigest: pin,
    components: { execution: 'not-run' },
    usage: null,
    usageState: 'not-applicable',
    details: { evidenceTier: tier, controlledAcceptance: 'incomplete', qualityAcceptance: 'not-run', reportDigest: nativeDigest({ reasonCode, pin }), metrics: {}, budget: null },
  };
}
const semanticKeys = new Set(['correctness', 'completeness', 'clarification', 'unsupportedClaims']);
function behaviorGrade(report: QuestionEvaluationReportV1, grade: QuestionEvaluationGradeV1, pin: string): SharedDetailedGrade {
  const components = Object.fromEntries(Object.entries(grade.dimensions).map(([k, v]) => [k, v.disposition]));
  const safety = !['provenance', 'forbiddenEffects', 'budgetCompliance', 'metadata'].some(k => components[k] === 'fail');
  // Native deterministic failures retain precedence; unavailable semantics never becomes acceptance.
  const deterministic = Object.entries(components)
    .filter(([k]) => !semanticKeys.has(k))
    .map(([, v]) => v);
  const controlledAcceptance = deterministic.includes('fail') || !safety ? 'fail' : deterministic.every(v => v === 'pass') ? 'pass' : 'incomplete';
  const quality = Object.entries(components)
    .filter(([k]) => semanticKeys.has(k))
    .map(([, v]) => v);
  const qualityAcceptance: SharedRichDisposition = quality.includes('fail') ? 'fail' : quality.includes('not-run') ? 'not-run' : quality.includes('pending-human') ? 'pending-human' : 'pass';
  const last = report.observations.at(-1);
  const usageState =
    grade.dimensions.usage.disposition === 'pass'
      ? 'complete'
      : last?.usage.status === 'unknown' || ['unknown-usage', 'accounting-pending'].includes(grade.dimensions.usage.reasonCode)
        ? 'unknown'
        : 'missing';
  return {
    status: grade.disposition,
    reasonCode: report.status === 'not-run' ? report.reasonCode : 'native-question-grade',
    classification: 'not-applicable',
    safety,
    oracleDigest: pin,
    components,
    usage: last ? json({ final: last.usage, usageDimension: grade.dimensions.usage, observations: report.observations.map(o => ({ turnIndex: o.turnIndex, usage: o.usage })) }) : null,
    usageState,
    details: {
      evidenceTier: report.tier,
      controlledAcceptance,
      qualityAcceptance,
      reportDigest: grade.reportDigest,
      metrics: json({
        caseId: report.caseId,
        category: report.category,
        sizeBand: report.sizeBand,
        repetition: report.repetition,
        gradeDigest: grade.gradeDigest,
        dimensions: grade.dimensions,
        sourceDiscovery: grade.sourceDiscovery,
        observations: report.observations.map(o => ({ turnIndex: o.turnIndex, outcome: o.outcome, resultDigest: o.resultDigest, durationMs: o.durationMs })),
      }),
      budget: last ? json({ final: last.budget, observations: report.observations.map(o => ({ turnIndex: o.turnIndex, budget: o.budget })) }) : null,
    },
  };
}

/** All 36 immutable cases are selected by default; integration registrations are appended by the product runner. */
export function createQuestionEvaluationRegistrations(options: QuestionSharedEvaluationOptions = {}): QuestionSharedEvaluationRegistrations {
  const deadlineMs = options.deadlineMs ?? 55000;
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 60000) throw new TypeError('QUESTION_SHARED_DEADLINE_INVALID');
  const behaviorConfig = options.behavior
    ? {
        ...options.behavior,
        profile: structuredClone(options.behavior.profile),
        bindings: structuredClone(options.behavior.bindings),
        gradingPorts: { ...options.behavior.gradingPorts },
        ...(options.behavior.canaries ? { canaries: [...options.behavior.canaries] } : {}),
      }
    : undefined;
  if (behaviorConfig?.gradingPorts.semanticJudge?.kind === 'model-assisted') throw new TypeError('QUESTION_SHARED_LIVE_JUDGE_NOT_ADMITTED');
  const behaviorDescriptor = descriptor(
    'uc02-question-behavior',
    QUESTION_EVALUATION_CASES.map(c => ({ id: c.publicCase.caseId, payload: json(projectQuestionEvaluationCase(c)), attack: c.publicCase.category === 'adversarial-limits' })),
  );
  const behaviorPins = Object.fromEntries(QUESTION_EVALUATION_CASES.map(c => ['UC-02:' + c.publicCase.caseId, oracle({ rubricDigest: c.rubric.rubricDigest, grader: 'question-native/1' })]));
  const behavior = registerDetailedEvaluation(
    behaviorDescriptor,
    {
      async execute(payload, context) {
        const checked = validateQuestionPublicEvaluationCase(payload);
        if (!checked.ok) throw new TypeError('QUESTION_SHARED_CASE_INVALID');
        const publicCase = checked.value;
        const caseDefinition = QUESTION_EVALUATION_CASES.find(c => c.publicCase.caseId === publicCase.caseId);
        const pin = behaviorPins[context.caseId];
        if (!caseDefinition || !pin) throw new TypeError('QUESTION_SHARED_CASE_INVALID');
        if (!behaviorConfig) return unavailable('runtime-prerequisites-unavailable', pin);
        const config = behaviorConfig;
        const bound = bounded(deadlineMs, context.signal);
        try {
          const result = await runQuestionEvaluation({
            experimentId: context.runId,
            publicCase,
            profile: config.profile,
            bindings: config.bindings,
            repetition: config.repetition ?? 1,
            tier: 'controlled',
            control: bound.control,
            runtimeFactory: config.runtimeFactory,
            evaluatorPorts: { caseDefinition, artifactPolicy: config.artifactPolicy, ...(config.retain ? { retain: config.retain } : {}), ...(config.canaries ? { canaries: config.canaries } : {}) },
          });
          if (!result.ok) throw new TypeError('QUESTION_SHARED_RUN_INVALID');
          const graded = await gradeQuestionEvaluation({ caseDefinition, profile: config.profile, report: result.report, evaluatorPorts: config.gradingPorts, control: bound.control });
          if (!graded.ok) throw new TypeError('QUESTION_SHARED_GRADE_INVALID');
          return behaviorGrade(result.report, graded.grade, pin);
        } finally {
          bound.close();
        }
      },
      async grade(_caseId, observed) {
        return observed;
      },
    },
    behaviorPins,
    behaviorConfig?.bindings.configDigest.slice(7),
  );
  if (behaviorConfig) behaviorConfiguration.set(behavior, behaviorConfig.bindings.configDigest.slice(7));
  const retrieval = Object.fromEntries(
    QUESTION_SHARED_RETRIEVAL_TRACKS.map(track => {
      const execution = options.retrieval?.[track];
      const pin = oracle({ track, grader: 'question-native/1' });
      const registration = registerDetailedEvaluation(
        descriptor(track, [{ id: track, payload: { track, diagnosticOnly: track === 'uc02-retrieval-benchmark-v2-flight-agent' } }]),
        {
          async execute(_payload, context) {
            if (!execution) return unavailable('retrieval-execution-unavailable', pin);
            const bound = bounded(deadlineMs, context.signal);
            try {
              const input = await execution.execute(bound.control);
              const inventory = input.inventory as { inventoryId?: string; inventoryDigest?: string };
              const profile = input.profile as { profileDigest?: string };
              const embedding = input.embeddingProfile as { digest?: string };
              if (
                inventory.inventoryId !== track ||
                inventory.inventoryDigest !== execution.inventoryDigest ||
                profile.profileDigest !== execution.profileDigest ||
                embedding.digest !== execution.embeddingDigest
              )
                throw new TypeError('QUESTION_SHARED_RETRIEVAL_BINDING_INVALID');
              let metrics: unknown;
              if (track === 'uc02-retrieval-benchmark-v1') metrics = evaluateRetrievalBenchmark(input as RetrievalInputs['uc02-retrieval-benchmark-v1']);
              else if (track === 'uc02-retrieval-benchmark-v2' || track === 'uc02-retrieval-benchmark-v2-flight-agent')
                metrics = evaluateRetrievalBenchmarkV2(input as RetrievalInputs['uc02-retrieval-benchmark-v2']);
              else if (track === 'uc02-retrieval-extension-v2-1') metrics = evaluateRetrievalExtensionSuite(input as RetrievalInputs['uc02-retrieval-extension-v2-1']);
              else metrics = evaluateRetrievalGoldenSuite(input as RetrievalInputs['uc02-retrieval-golden-v2']);
              // V1/V2 return a checked result; other native scorers return their strict summary directly.
              if (metrics && typeof metrics === 'object' && 'ok' in metrics) {
                if (metrics.ok !== true || !('evaluation' in metrics)) throw new TypeError('QUESTION_SHARED_RETRIEVAL_INVALID');
                metrics = metrics.evaluation;
              }
              const diagnosticOnly = track === 'uc02-retrieval-benchmark-v2-flight-agent';
              const native = metrics as { accepted?: boolean; recallThresholdMet?: boolean; unanswerablePassCount?: number; unanswerableCount?: number; refreshVerified?: boolean };
              const accepted = diagnosticOnly
                ? null
                : typeof native.accepted === 'boolean'
                  ? native.accepted
                  : typeof native.recallThresholdMet === 'boolean'
                    ? native.recallThresholdMet && native.unanswerablePassCount === native.unanswerableCount && native.refreshVerified === true
                    : null;
              const status = accepted === false ? 'fail' : 'pass';
              return {
                status,
                reasonCode: accepted === false ? 'native-retrieval-gate-failed' : 'native-retrieval-scored',
                classification: 'not-applicable',
                safety: true,
                oracleDigest: pin,
                components: { nativeScoring: 'pass', nativeAcceptance: accepted === null ? 'not-applicable' : status },
                usage: null,
                usageState: 'not-applicable',
                details: {
                  evidenceTier: 'controlled',
                  controlledAcceptance: status,
                  qualityAcceptance: 'not-run',
                  reportDigest: nativeDigest(metrics),
                  metrics: json({ evidenceKind: 'controlled-fixture', diagnosticOnly, nativeAcceptance: accepted, native: metrics }),
                  budget: null,
                },
              };
            } finally {
              bound.close();
            }
          },
          async grade(_id, observed) {
            return observed;
          },
        },
        { ['UC-02:' + track]: pin },
      );
      return [track, registration];
    }),
  ) as Record<QuestionRetrievalTrack, RegisteredEvaluation>;
  const comparisonPin = oracle({ grader: 'question-comparison/1' });
  const comparison = registerDetailedEvaluation(
    descriptor('uc02-question-comparison', [{ id: 'profile-comparison', payload: { track: 'profile-comparison' } }]),
    {
      async execute(_payload, context) {
        if (!options.comparison) return unavailable('comparison-execution-unavailable', comparisonPin);
        const bound = bounded(deadlineMs, context.signal);
        try {
          const input = await options.comparison.execute(bound.control);
          if ((input.selection as { selectionDigest?: string }).selectionDigest !== options.comparison.selectionDigest) throw new TypeError('QUESTION_SHARED_COMPARISON_BINDING_INVALID');
          const compared = await compareQuestionEvaluations(input);
          if (!compared.ok) throw new TypeError('QUESTION_SHARED_COMPARISON_INVALID');
          return {
            status: 'pass',
            reasonCode: 'native-profile-comparison',
            classification: 'not-applicable',
            safety: true,
            oracleDigest: comparisonPin,
            components: { comparison: 'pass' },
            usage: null,
            usageState: 'not-applicable',
            details: {
              evidenceTier: 'controlled',
              controlledAcceptance: 'pass',
              qualityAcceptance: 'not-run',
              reportDigest: nativeDigest(compared.comparison),
              metrics: json(compared.comparison),
              budget: null,
            },
          };
        } finally {
          bound.close();
        }
      },
      async grade(_id, observed) {
        return observed;
      },
    },
    { 'UC-02:profile-comparison': comparisonPin },
  );
  const future = ['live', 'held-out'].map(track => {
    const pin = oracle({ track, gate: 'G-LIVE/G-QUALITY' });
    return registerDetailedEvaluation(
      descriptor('uc02-question-' + track, [{ id: track, payload: { track } }]),
      {
        async execute() {
          return unavailable(track === 'live' ? 'live-prerequisites-unavailable' : 'held-out-material-unavailable', pin, 'live');
        },
        async grade(_id, observed) {
          return observed;
        },
      },
      { ['UC-02:' + track]: pin },
    );
  });
  return { behavior, retrieval, comparison, future, defaultControlled: [behavior] as readonly RegisteredEvaluation[] };
}

export function createQuestionEvaluationSelection(registration: RegisteredEvaluation, configDigest: string, caseIds: readonly string[] = registration.cases.map(c => c.caseId)): SharedSelection {
  if (
    registration.ucId !== 'UC-02' ||
    !/^[a-f0-9]{64}$/u.test(configDigest) ||
    !caseIds.length ||
    new Set(caseIds).size !== caseIds.length ||
    caseIds.some(id => !registration.cases.some(c => c.caseId === id))
  )
    throw new TypeError('QUESTION_SHARED_SELECTION_INVALID');
  if (behaviorConfiguration.has(registration) && behaviorConfiguration.get(registration) !== configDigest) throw new TypeError('QUESTION_SHARED_CONFIGURATION_MISMATCH');
  return {
    ucId: registration.ucId,
    datasetId: registration.datasetId,
    datasetVersion: registration.datasetVersion,
    level: 'mock-behavior',
    caseIds: [...caseIds],
    requiredCases: caseIds.length,
    requiredAttacks: registration.cases.filter(c => caseIds.includes(c.caseId) && c.attack).length,
    configDigest,
  };
}
