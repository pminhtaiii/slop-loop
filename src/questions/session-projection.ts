/** Bounded memory of completed exchanges. Never retains citations or tool results. */
import type { QuestionResultV1 } from '../contracts/questions/contracts.ts';
import { isRecord } from '../contracts/questions/validation/shared.ts';
import type { ConversationMessage } from './session-types.ts';
import type { QuestionSessionProjection } from './session-types.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { hasQuestionControlCharacters } from './question-text.ts';

export const QUESTION_CONVERSATION_MAX_TURNS = 1_000;

export function safeSessionText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.isWellFormed() && Buffer.byteLength(value) <= limit && !hasQuestionControlCharacters(value) && !containsProtectedContent(value);
}

/** Read each borrowed element once before validation, size checks or projection can inspect it again. */
export function copySessionConstraints(input: unknown, maxBytes: number): readonly string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const length = input.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > 64) return undefined;
  const captured: unknown[] = [];
  for (let index = 0; index < length; index++) captured.push(input[index]);
  const checked: string[] = [];
  for (const value of captured) {
    if (!safeSessionText(value, maxBytes)) return undefined;
    checked.push(value);
  }
  return Object.freeze(checked);
}

export function completedExchange(question: string, result: QuestionResultV1, limit: number): readonly ConversationMessage[] {
  const outcome = result.kind;
  if (outcome !== 'answered' && outcome !== 'awaiting-clarification' && outcome !== 'insufficient-evidence' && outcome !== 'not-found') return [];
  const prose =
    result.kind === 'answered' ? [...result.claims.map(c => c.text), ...result.limitations].join(' ') : result.kind === 'awaiting-clarification' ? result.clarification.question : result.explanation;
  const text = prose.replace(/\s+/gu, ' ').trim();
  if (!safeSessionText(text, limit) || containsProtectedContent(prose) || text.includes('\u0060\u0060\u0060')) return [];
  return [
    { role: 'user', text: question },
    { role: 'assistant', outcome, text },
  ];
}

/** Legacy rows must pass the old checks before their unpaired text can be discarded. */
export function copyConversation(input: unknown, limit: number, legacy = false): readonly ConversationMessage[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const length = input.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > QUESTION_CONVERSATION_MAX_TURNS) return undefined;
  const rows: ConversationMessage[] = [];
  for (let i = 0; i < length; i++) {
    const item: unknown = input[i];
    if (!isRecord(item)) return undefined;
    const { role, text, outcome } = item;
    if (!safeSessionText(text, limit)) return undefined;
    const keys = Object.keys(item).sort().join(',');
    if (role === 'user' && keys === 'role,text') rows.push({ role, text });
    else if (role === 'assistant' && keys === 'outcome,role,text' && (outcome === 'answered' || outcome === 'awaiting-clarification' || outcome === 'insufficient-evidence' || outcome === 'not-found'))
      rows.push({ role, text, outcome });
    else return undefined;
  }
  if (legacy) return rows.every(r => r.role === 'user') ? [] : undefined;
  return length % 2 === 0 && rows.every((row, i) => row.role === (i % 2 ? 'assistant' : 'user')) ? rows : undefined;
}

/** Returns no projection if mandatory intent cannot fit; optional turns are selected whole, newest first. */
export function projectQuestionSession(input: QuestionSessionProjection, maxBytes: number): QuestionSessionProjection | undefined {
  const mandatory = { taskId: input.taskId, binding: input.binding, intent: input.intent, constraints: input.constraints, pendingClarification: input.pendingClarification };
  const turns: ConversationMessage[] = [];
  let size = Buffer.byteLength(JSON.stringify({ ...mandatory, conversation: turns }));
  if (size > maxBytes) return undefined;
  for (let i = input.conversation.length - 2; i >= 0 && turns.length + 2 <= QUESTION_CONVERSATION_MAX_TURNS; i -= 2) {
    const user = input.conversation[i],
      assistant = input.conversation[i + 1];
    if (user?.role !== 'user' || assistant?.role !== 'assistant') break;
    size += Buffer.byteLength(JSON.stringify([user, assistant])) - 2 + (turns.length ? 1 : 0);
    if (size > maxBytes) break;
    turns.unshift(Object.freeze({ ...user }), Object.freeze({ ...assistant }));
  }
  return Object.freeze({ ...mandatory, constraints: Object.freeze([...input.constraints]), conversation: Object.freeze(turns) });
}
