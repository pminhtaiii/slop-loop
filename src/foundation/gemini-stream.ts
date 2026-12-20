import type { ModelProposal } from '../contracts/foundation/uc03.ts';
import { observePrefix, type eligibleTurn } from './specialist-preview.ts';

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// JSON.parse keeps the last duplicate. Scan complete JSON tokens before trusting a path.
export function ambiguous(text: string): boolean {
  const keys: Set<string>[] = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/gu)) {
    if (token === '{') keys.push(new Set());
    else if (token === '}') keys.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      if (keys.at(-1)?.has(key)) return true;
      keys.at(-1)?.add(key);
    }
  }
  return false;
}

type Stream = NonNullable<ReturnType<typeof eligibleTurn>>;

// Live Gemini reports cumulative counts. A final usage-only frame can repeat the stop totals.
function cumulativeUsage(value: unknown, prior: unknown, finished: boolean) {
  if (!object(value)) throw new Error('INVALID_USAGE');
  const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = value;
  if (typeof input !== 'number' || typeof output !== 'number' || typeof total !== 'number' || ![input, output, total].every(n => Number.isSafeInteger(n) && n >= 0) || total < input + output)
    throw new Error('INVALID_USAGE');
  if (object(prior)) {
    const previousOutput = Number(prior['completion_tokens']);
    const previousTotal = Number(prior['total_tokens']);
    if (input !== prior['prompt_tokens'] || output < previousOutput || total < previousTotal || (finished && (output !== previousOutput || total !== previousTotal)))
      throw new Error('CONFLICTING_USAGE');
  }
  return value;
}

/** Reassemble the single assistant answer for the ordinary finish, usage and proposal validators. */
export async function readGemini(response: Response, turn: Stream, limit: number, timeout: number, live = false): Promise<string> {
  let content = '',
    pending = '';
  let usage: unknown, finish: unknown, id: unknown;
  let done = false,
    invalid = false;
  let settledUsage = false;
  const observe = observePrefix(turn.role, turn.publish, live);
  function frame(data: string) {
    if (done) throw new Error('TRAILING_FRAME');
    if (data === '[DONE]') {
      done = true;
      return;
    }
    const raw: unknown = JSON.parse(data);
    if (!object(raw) || ambiguous(data) || raw['model'] !== turn.request.modelId || !Array.isArray(raw['choices'])) throw new Error('INVALID_FRAME');
    if (raw['id'] !== undefined) {
      if (id !== undefined && raw['id'] !== id) throw new Error('IDENTITY_DRIFT');
      id = raw['id'];
    }
    const metadata = raw['x_groq'];
    if (turn.request.modelId.startsWith('openai/') && object(metadata) && metadata['usage'] != null) {
      const duplicate = metadata['usage'];
      if (raw['usage'] != null) cumulativeUsage(duplicate, raw['usage'], true);
      else raw['usage'] = duplicate;
    }
    if (raw['usage'] != null) {
      if (!live && usage !== undefined) throw new Error('DUPLICATE_USAGE');
      usage = live ? cumulativeUsage(raw['usage'], usage, settledUsage) : raw['usage'];
    }
    const choices = raw['choices'];
    if (!choices.length && raw['usage'] != null && finish != null) {
      settledUsage = true;
      return;
    }
    const choice: unknown = choices[0];
    if (choices.length !== 1 || !object(choice) || choice['index'] !== 0 || finish != null) throw new Error('INVALID_CHOICE');
    finish = choice['finish_reason'];
    if (finish != null && raw['usage'] != null) settledUsage = true;
    const delta = choice['delta'];
    if (!object(delta) || (delta['role'] !== undefined && delta['role'] !== 'assistant') || delta['tool_calls'] != null || delta['function_call'] != null || delta['refusal'] != null) {
      invalid = true;
      turn.publish('');
      return;
    }
    const part = delta['content'];
    if (part == null || invalid) return;
    if (typeof part !== 'string') throw new Error('INVALID_DELTA');
    content += part;
    // Reviewer streams have a bounded response and a separate configured UTF-8 output limit.
    if (turn.role !== 'reviewer' && content.length > 65536) throw new Error('OVERSIZE');
    if (finish == null) observe(content);
  }
  await boundedBody(response, limit, timeout, chunk => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, end).trimEnd();
      pending = pending.slice(end + 1);
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) throw new Error('INVALID_SSE');
      frame(line.slice(5).trimStart());
    }
  });
  if (live && !settledUsage) throw new Error('MISSING_FINAL_USAGE');
  if (pending.trim() || !done) throw new Error('INCOMPLETE_STREAM');
  return JSON.stringify({ model: turn.request.modelId, id, usage, choices: [{ finish_reason: invalid ? 'invalid' : finish, message: { role: 'assistant', content } }] });
}

export async function boundedBody(response: Response, limit: number, timeoutMs: number, receive?: (chunk: string) => void): Promise<string> {
  if (!response.body) throw new Error('BODY_MISSING');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('BODY_TIMEOUT')), timeoutMs);
  });
  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), expired]);
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new Error('BODY_TOO_LARGE');
      const decoded = decoder.decode(chunk.value, { stream: true });
      if (receive) receive(decoded);
      else text += decoded;
    }
    return text + decoder.decode();
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  }
}

/** Only the compatible profile may separate reviewer prose. Never pass raw control payloads on as commentary. */
export function separateCommentary(proposal: ModelProposal, turn: Stream): ModelProposal {
  // parseMessage already established one valid JSON object.
  const fields = JSON.parse(proposal.content) as Record<string, unknown>;
  if (!Object.hasOwn(fields, 'commentary')) return proposal;
  const note = fields['commentary'];
  const unsafe =
    !object(note) ||
    typeof note['text'] !== 'string' ||
    /[<>\x00-\x1f]|(?:^|\s)(?:---|\+\+\+|@@|Bearer\s|Basic\s)|(?:api[_-]?key|password|authorization|token|secret)\s*[:=]|(?:AIza|sk-|gsk_)[\w-]{8,}|private.reasoning|tool.arguments/iu.test(
      note['text'],
    );
  if (!unsafe && !ambiguous(proposal.content)) {
    if (turn.role !== 'reviewer') return proposal;
    turn.review = note;
  } else turn.publish('');
  delete fields['commentary'];
  return { ...proposal, content: JSON.stringify(fields) };
}
