import { QuestionStoreError } from '../persistence/adapters/question-store.ts';
export function logQuestionInitializationFailure(error: unknown): void {
  const code = error instanceof QuestionStoreError ? error.message : 'INITIALIZATION_FAILED';
  process.stderr.write('[UC-02] initialize: ' + code + '\n');
}
export function logQuestionFailure(st: number, code: string, exp: boolean, task: boolean): void {
  // Upstream strings can contain arbitrary data, including credentials.
  const diagnostic = ['SERVICE_ERROR', 'GEMINI_API_KEY_MISSING', 'INVALID_UPSTREAM_RESPONSE', 'UPSTREAM_UNREACHABLE', 'OPERATION_TIMEOUT', 'SESSION_FORBIDDEN'].includes(code)
    ? code
    : exp
      ? 'SESSION_EXPIRED'
      : 'UPSTREAM_ERROR';
  process.stderr.write(`[UC-02] ${task ? 'task' : 'submission'} failed: status=${st} code=${diagnostic}\n`);
}
