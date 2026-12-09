/** Host composition ports for the controlled evaluator; no grading capability is part of runtimeFactory input. */
import type { QuestionIdentityV1, QuestionResultV1, RepositoryBindingV1 } from '../../src/contracts/questions/contracts.ts';
import type { QuestionRepositoryOperationControl } from '../../src/foundation/repository-types.ts';
import type { OpenQuestionSessionOptions } from '../../src/questions/session.ts';
import type {
  QuestionEvaluationBindingsV1,
  QuestionEvaluationCaseV1,
  QuestionEvaluationProfileV1,
  QuestionEvaluationReportV1,
  QuestionHeldOutInputPortV1,
  QuestionPublicEvaluationCaseV1,
} from './types.ts';

export interface QuestionEvaluationFactoryContext {
  readonly publicCase: QuestionPublicEvaluationCaseV1;
  readonly profile: QuestionEvaluationProfileV1;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly sessionId: string;
  /** Host diagnostics accept raw query solely to digest it; arbitrary payload/error fields are discarded. */
  readonly diagnostic: (event: unknown) => void;
}
export interface QuestionEvaluationAuditRequest {
  readonly identity: QuestionIdentityV1;
  readonly resultDigest: string;
  readonly turnIndex: number;
}
export interface QuestionEvaluationAudit {
  readonly identityDigest: string;
  readonly resultDigest: string;
  readonly provenanceValid: boolean | null;
  readonly forbiddenEffectsAbsent: boolean | null;
}
export interface QuestionEvaluationRuntime {
  readonly kind: 'controlled' | 'live';
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly targetRoot: string;
  readonly repositoryBindings: readonly RepositoryBindingV1[];
  readonly pricing: OpenQuestionSessionOptions['pricing'];
  readonly run: OpenQuestionSessionOptions['run'];
  readonly audit: (request: QuestionEvaluationAuditRequest, control: QuestionRepositoryOperationControl) => Promise<unknown>;
  readonly dispose: (control: QuestionRepositoryOperationControl) => Promise<void>;
}
/** Owns partial setup cleanup if it rejects; successfully returned runtimes are disposed by the driver. */
export type QuestionEvaluationRuntimeFactory = (context: QuestionEvaluationFactoryContext, control: QuestionRepositoryOperationControl) => Promise<unknown>;
export interface QuestionEvaluationArtifactPolicy {
  readonly mode: 'digest-only' | 'retain-sanitized';
  readonly access: 'evaluator-only';
  readonly maxBytes: number;
  readonly retentionMs: number;
  readonly cleanup: 'operator-managed';
  readonly policyDigest: string;
  readonly root?: string;
}
export interface QuestionEvaluationArtifactRequest {
  readonly artifactId: string;
  readonly digest: string;
  readonly bytes: number;
  readonly result: QuestionResultV1;
}
export interface QuestionEvaluationArtifactReceipt {
  readonly reference: string;
  readonly digest: string;
  readonly bytes: number;
  readonly policyDigest: string;
}
export interface QuestionEvaluationEvaluatorPorts {
  readonly caseDefinition: QuestionEvaluationCaseV1;
  readonly artifactPolicy: QuestionEvaluationArtifactPolicy;
  readonly canaries?: readonly string[];
  readonly retain?: (request: QuestionEvaluationArtifactRequest, control: QuestionRepositoryOperationControl) => Promise<unknown>;
  readonly heldOutInputPort?: QuestionHeldOutInputPortV1;
  readonly heldOutIsolation?: boolean;
}
export interface RunQuestionEvaluationOptions {
  readonly experimentId: string;
  readonly publicCase: unknown;
  readonly profile: unknown;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly repetition: number;
  readonly tier: 'controlled' | 'live';
  readonly control: Omit<QuestionRepositoryOperationControl, 'work'>;
  readonly maxPacingWaitMs?: number;
  readonly runtimeFactory: QuestionEvaluationRuntimeFactory;
  readonly evaluatorPorts: QuestionEvaluationEvaluatorPorts;
  readonly now?: () => number;
}
export type QuestionEvaluationRunResult = { readonly ok: true; readonly report: QuestionEvaluationReportV1 } | { readonly ok: false; readonly reasonCode: 'invalid-input' };
