/** Only admitted host policy may spend for wording. Provider output cannot change a row or a count. */
import { digest } from './task-state.ts';
import { validateCommentaryField, bindCommentaryUpdate } from './specialist-commentary.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';
import { journal, type Stream } from './task-activity-journal.ts';

const verbs = {
  investigate: [
    ['tracing', 'checking', 'investigating'],
    ['đang kiểm tra', 'đang phân tích'],
  ],
  edit: [
    ['updating', 'adjusting', 'changing'],
    ['đang cập nhật', 'đang điều chỉnh'],
  ],
  test: [
    ['testing', 'retesting', 'checking', 'adding tests for'],
    ['đang kiểm thử', 'đang kiểm thử lại'],
  ],
  combine: [['combining changes to', 'integrating changes to'], ['đang tích hợp thay đổi cho']],
  repair: [
    ['correcting', 'fixing', 'adjusting'],
    ['đang sửa', 'đang điều chỉnh'],
  ],
  review: [
    ['reviewing', 'examining'],
    ['đang đánh giá', 'đang xem xét'],
  ],
} as const;
export interface WordingInput {
  readonly locale: 'en' | 'vi';
  readonly subject: string;
  readonly actions: readonly (keyof typeof verbs)[];
}
type Usage = { status: 'observed'; inputTokens: number; outputTokens: number } | { status: 'uncertain' };
const limits = Object.freeze({ maxInputTokens: 256, maxOutputTokens: 48, timeoutMs: 450 });
export interface WordingPolicy {
  readonly enabled: boolean;
  /** Reserve within all remaining host limits, including time. Unknown effects consume the allowance. */
  reserve(request: { readonly taskId: string; readonly operation: string; readonly limits: typeof limits }): { settle(usage: Usage): void } | undefined;
  /** An isolated, tool-free model adapter. Return only text and measured token counts. */
  generate(input: WordingInput, signal: AbortSignal): Promise<unknown>;
}
// Restrict clauses to current activity verbs and the exact approved subject. Denylists miss invented outcomes.
function grounded(text: string, { locale, subject, actions }: WordingInput) {
  if (text.length > 128 || !text.isWellFormed()) return false;
  const i = locale === 'vi' ? 1 : 0;
  const line = text
    .toLowerCase()
    .replace(/\.$/u, '')
    .replace(i ? /^tôi /u : /^i(?:'m|’m| am) /u, '');
  const [a, b] = actions;
  if (!a) return false;
  const and = i ? ' và ' : ' and ';
  return verbs[a][i].some(first => {
    const phrase = first + ' ' + subject.toLowerCase();
    if (!b || a === b) return line === phrase;
    if (a === 'edit' && b === 'test' && line === phrase + and + (i ? 'thêm kiểm thử' : 'adding tests')) return true;
    return verbs[b][i].some(second => line === first + and + second + ' ' + subject.toLowerCase() || line === phrase + and + second + ' ' + subject.toLowerCase());
  });
}
export function commentary(raw: unknown, input: WordingInput | undefined, runId: string, turn: number): string | undefined {
  if (!input) return;
  const checked = validateCommentaryField(raw);
  if (!checked.ok || !grounded(checked.value.text, input)) return;
  const action = input.actions[0];
  return bindCommentaryUpdate({
    eventId: runId + ':' + turn,
    runId,
    role: action === 'review' ? 'reviewer' : action === 'investigate' ? 'investigator' : action === 'combine' ? 'runtime' : 'coder',
    turn,
    transition: 'assignment_start',
    parsed: checked.value,
    required: false,
  })?.text;
}
function usage(value: unknown): Usage {
  if (isObj(value) && only(value, ['text', 'inputTokens', 'outputTokens'])) {
    const { inputTokens, outputTokens } = value;
    if (
      typeof inputTokens === 'number' &&
      Number.isSafeInteger(inputTokens) &&
      inputTokens > 0 &&
      inputTokens <= limits.maxInputTokens &&
      typeof outputTokens === 'number' &&
      Number.isSafeInteger(outputTokens) &&
      outputTokens > 0 &&
      outputTokens <= limits.maxOutputTokens
    )
      return { status: 'observed', inputTokens, outputTokens };
  }
  return { status: 'uncertain' };
}
async function generate(stream: Stream, plan: string, version: number, input: WordingInput, policy: WordingPolicy) {
  if (policy.enabled !== true || typeof policy.generate !== 'function' || typeof policy.reserve !== 'function') return;
  const operation = digest([stream.run, plan, version, input]);
  const claimed = journal(stream, false, db => {
    db.exec('CREATE TABLE IF NOT EXISTS wording(operation TEXT PRIMARY KEY,status TEXT,input INTEGER,output INTEGER)');
    return db.prepare("INSERT OR IGNORE INTO wording SELECT ?, 'reserved', NULL, NULL FROM activity WHERE run=? AND plan=? AND version=?").run(operation, stream.run, plan, version).changes === 1;
  });
  if (!claimed) return;
  const lease = policy.reserve({ taskId: stream.location.taskId, operation, limits });
  if (!lease || typeof lease.settle !== 'function') return;
  const controller = new AbortController();
  let measured: Usage = { status: 'uncertain' };
  let text: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const expiry = new Promise<undefined>(resolve => {
      timer = setTimeout(() => {
        resolve(undefined);
        controller.abort();
      }, limits.timeoutMs);
    });
    const response = await Promise.race([expiry, policy.generate(structuredClone(input), controller.signal)]);
    measured = usage(response);
    if (measured.status === 'observed' && isObj(response)) text = commentary({ purpose: 'intention', text: response.text }, input, stream.run, version);
  } finally {
    clearTimeout(timer);
    lease.settle(measured);
    const result: Usage = measured;
    journal(stream, false, db => {
      db.prepare('UPDATE wording SET status=?,input=?,output=? WHERE operation=?').run(
        result.status,
        result.status === 'observed' ? result.inputTokens : null,
        result.status === 'observed' ? result.outputTokens : null,
        operation,
      );
      if (text) db.prepare('UPDATE activity SET wording=? WHERE run=? AND plan=? AND version=?').run(text, stream.run, plan, version);
    });
  }
}
export function requestWording(stream: Stream, plan: string, version: number, input: WordingInput, policy: WordingPolicy): void {
  // Only the last confirmed snapshot of the burst can claim the operation. The fallback is already visible.
  setTimeout(() => {
    void generate(stream, plan, version, input, policy).catch(() => undefined);
  }, 35).unref();
}
