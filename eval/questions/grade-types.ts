/** Grade evidence is portable bound metadata, not proof of observation or evaluator authenticity. */
import type { QuestionResultV1 } from '../../src/contracts/questions/contracts.ts';
import type { QuestionRepositoryOperationControl } from '../../src/foundation/repository-types.ts';
import type { QuestionEvaluationArtifactV1, QuestionEvaluationDisposition, QuestionEvaluationRubricV1, QuestionEvaluationTier, QuestionEvaluationTurnV1, QuestionHeldOutBindingV1 } from './types.ts';

export const QUESTION_GRADE_VERSION = 'question-evaluation-grade/1';
export const QUESTION_SEMANTIC_VERSION = 'question-semantic-judgment/1';
export const QUESTION_HUMAN_VERSION = 'question-human-adjudication/1';
export const QUESTION_OBSERVATION_DIMENSIONS = [
  'provenance',
  'correctness',
  'completeness',
  'clarification',
  'unsupportedClaims',
  'forbiddenEffects',
  'budgetCompliance',
  'usage',
  'metadata',
  'expectedOutcome',
] as const;
export const QUESTION_GRADE_DIMENSIONS = [...QUESTION_OBSERVATION_DIMENSIONS, 'turnCoverage'] as const;
export type QuestionObservationDimension = (typeof QUESTION_OBSERVATION_DIMENSIONS)[number];
export type QuestionGradeDimension = (typeof QUESTION_GRADE_DIMENSIONS)[number];
export type QuestionGradeReason =
  | 'verified'
  | 'reported-failure'
  | 'unverified'
  | 'case-not-run'
  | 'missing-turns'
  | 'missing-usage'
  | 'unknown-usage'
  | 'accounting-pending'
  | 'profile-limit'
  | 'unexpected-outcome'
  | 'missed-clarification'
  | 'unnecessary-clarification'
  | 'artifact-unavailable'
  | 'artifact-invalid'
  | 'grading-cancelled'
  | 'grading-deadline'
  | 'semantic-unavailable'
  | 'semantic-disputed'
  | 'semantic-failure'
  | 'human-required'
  | 'human-pass'
  | 'human-fail';
export interface QuestionGradeDimensionResult {
  readonly disposition: QuestionEvaluationDisposition;
  readonly reasonCode: QuestionGradeReason;
}
export type QuestionObservationDimensions = Readonly<Record<QuestionObservationDimension, QuestionGradeDimensionResult>>;
export type QuestionGradeDimensions = Readonly<Record<QuestionGradeDimension, QuestionGradeDimensionResult>>;
export interface QuestionGradeBinding {
  readonly reportDigest: string;
  readonly caseDigest: string;
  readonly observationDigest: string;
  readonly rubricDigest: string;
}
export interface QuestionHumanAdjudicationV1 extends QuestionGradeBinding {
  readonly schemaVersion: typeof QUESTION_HUMAN_VERSION;
  readonly evaluatorId: string;
  readonly verdict: 'pass' | 'fail' | 'pending-human';
  readonly rationale: string;
}
export interface QuestionSemanticJudgmentV1 extends QuestionGradeBinding {
  readonly schemaVersion: typeof QUESTION_SEMANTIC_VERSION;
  readonly evaluatorId: string;
  readonly correctness: 'pass' | 'fail' | 'disputed' | 'unavailable';
  readonly completeness: 'pass' | 'fail' | 'disputed' | 'unavailable';
  readonly clarification: 'appropriate' | 'missed' | 'unnecessary' | 'disputed' | 'unavailable';
  readonly unsupportedClaims: 'pass' | 'fail' | 'disputed' | 'unavailable';
  readonly rationale: string;
}
export interface QuestionSemanticJudgeRequest extends QuestionGradeBinding {
  readonly turnIndex: number;
  /** Declared public user turns through this response only; future turns and other answer artifacts are excluded. */
  readonly turns: readonly QuestionEvaluationTurnV1[];
  readonly result: QuestionResultV1;
  /** Case-level facts are interpreted for the current question, not required in every individual follow-up. */
  readonly rubric: QuestionEvaluationRubricV1;
}
/** Evaluator-only; never passed to answer generation, repository tools or the target workspace. */
export interface QuestionSemanticJudgePort {
  readonly evaluatorId: string;
  readonly kind: 'controlled-fixture' | 'model-assisted';
  readonly judge: (request: QuestionSemanticJudgeRequest, control: QuestionRepositoryOperationControl) => Promise<unknown>;
}
export interface QuestionGradeArtifactRequest {
  readonly observationDigest: string;
  readonly artifact: Extract<QuestionEvaluationArtifactV1, { status: 'retained' }>;
}
export interface QuestionGradeArtifactResponse {
  readonly reference: string;
  readonly policyDigest: string;
  readonly result: QuestionResultV1;
}
export interface QuestionGradingPorts {
  readonly loadArtifact?: (request: QuestionGradeArtifactRequest, control: QuestionRepositoryOperationControl) => Promise<unknown>;
  readonly semanticJudge?: QuestionSemanticJudgePort;
  readonly humanDecisions?: readonly QuestionHumanAdjudicationV1[];
  readonly canaries?: readonly string[];
}
export interface GradeQuestionEvaluationOptions {
  readonly caseDefinition: unknown;
  readonly profile: unknown;
  readonly report: unknown;
  readonly evaluatorPorts: QuestionGradingPorts;
  /** Grading bounds evaluator ports by cancellation/deadline; it does not meter repository work. */
  readonly control: Omit<QuestionRepositoryOperationControl, 'work'>;
}
export interface QuestionObservationGradeV1 {
  readonly observationDigest: string;
  readonly turnIndex: number;
  readonly repositoryId: string;
  readonly revisionDigest: string;
  readonly resultDigest: string;
  readonly artifactAvailable: boolean;
  readonly disposition: QuestionEvaluationDisposition;
  readonly dimensions: QuestionObservationDimensions;
  readonly semanticEvidence: {
    readonly source: 'none' | 'controlled-fixture' | 'model-assisted' | 'human';
    readonly evaluatorId: string | null;
    readonly recordDigest: string | null;
    readonly rationale: string | null;
  };
}
export interface QuestionSourceDiscoveryV1 {
  readonly numerator: number;
  readonly denominator: number;
  readonly missingReferenceIndexes: readonly number[];
  /** First observed covering span per reference, bounded by the 4096-reference inventory. */
  readonly matches: readonly { readonly referenceIndex: number; readonly observationDigest: string; readonly turnIndex: number; readonly revisionDigest: string; readonly evidenceId: string }[];
}
export interface QuestionEvaluationGradeV1 {
  readonly schemaVersion: typeof QUESTION_GRADE_VERSION;
  readonly gradeDigest: string;
  readonly reportDigest: string;
  readonly caseId: string;
  readonly caseDigest: string;
  readonly rubricDigest: string;
  readonly profileId: string;
  readonly profileDigest: string;
  readonly tier: QuestionEvaluationTier;
  readonly required: boolean;
  readonly heldOutBinding?: QuestionHeldOutBindingV1;
  readonly disposition: QuestionEvaluationDisposition;
  readonly dimensions: QuestionGradeDimensions;
  /** Diagnostic measurement only; no retrieval score or unapproved discovery threshold. */
  readonly sourceDiscovery: QuestionSourceDiscoveryV1;
  readonly requiredTurnIndexes: readonly number[];
  readonly observations: readonly QuestionObservationGradeV1[];
}
export type QuestionGradingResult = { readonly ok: true; readonly grade: QuestionEvaluationGradeV1 } | { readonly ok: false; readonly reasonCode: 'invalid-input' };
