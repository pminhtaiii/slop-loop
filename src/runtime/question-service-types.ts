/** Read-only product host and durable lifecycle service boundary consumed by HTTP and evaluation. */
import type { QuestionBudgetProfileV1, RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import type { QuestionBudgetPricingV1 } from '../questions/budget.ts';
import type { QuestionSessionRunRequest } from '../questions/session-types.ts';
import type { QuestionInvestigationRun } from '../questions/graph-types.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';

export interface QuestionRuntimeHost {
  readonly repositoryIds: readonly string[];
  readonly providerId: string;
  readonly modelId: string;
  readonly pricing: QuestionBudgetPricingV1;
  readonly tier?: 'controlled' | 'host';
  binding(repositoryId: unknown): RepositoryBindingV1 | undefined;
  configurationDigest(profile: QuestionBudgetProfileV1): string;
  run(request: QuestionSessionRunRequest, control: QuestionRepositoryOperationControl, onRetrieval?: () => void): Promise<QuestionInvestigationRun>;
  close(): Promise<void>;
}
export type QuestionCommandKind = 'create-session' | 'start-task' | 'continue-task' | 'rebind' | 'switch-repository' | 'compact' | 'close' | 'cancel';
export interface QuestionCommand {
  readonly kind: QuestionCommandKind;
  readonly idempotencyKey: string;
  readonly sessionId?: string;
  readonly taskId?: string;
  readonly input: unknown;
}
export type QuestionServiceFailure = 'invalid-input' | 'not-found' | 'conflict' | 'busy' | 'blocked';
export type QuestionServiceResult<T = unknown> =
  { readonly ok: true; readonly value: T; readonly httpStatus?: 200 | 201 | 202 } | { readonly ok: false; readonly status: QuestionServiceFailure; readonly reasonCode: string };
export interface QuestionService {
  capabilities(): QuestionServiceResult;
  command(request: QuestionCommand): Promise<QuestionServiceResult>;
  listSessions(input: { readonly cursor?: string; readonly limit: number }): Promise<QuestionServiceResult>;
  session(sessionId: string): Promise<QuestionServiceResult>;
  task(sessionId: string, taskId: string, input: { readonly cursor?: string; readonly limit: number }): Promise<QuestionServiceResult>;
  operation(operationId: string, wait?: boolean, onRetrieval?: () => void): Promise<QuestionServiceResult>;
  /** Host supervision waits for accepted in-process work. This never resumes restored interrupted operations. */
  drain(): Promise<void>;
  close(): Promise<void>;
}
