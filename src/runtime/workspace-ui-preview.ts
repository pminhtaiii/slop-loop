import type { ServerResponse } from 'node:http';
import { publicSnapshot, type PreviewRole } from '../foundation/specialist-preview.ts';

interface Preview {
  readonly runId: string;
  readonly experimentId: string;
  readonly eventId: string;
  readonly role: PreviewRole | 'assistant';
  readonly assignment: number;
  readonly turn: number;
  readonly revision: number;
  readonly text: string;
}

export function previewOf(update: Record<string, unknown>, experimentId: string, runId: string): (Preview & { role: PreviewRole }) | undefined {
  const { role, assignment, turn, revision, eventId, text } = update;
  if (role !== 'investigator' && role !== 'coder' && role !== 'reviewer') return;
  if (typeof text !== 'string' || (text && !publicSnapshot(role, text))) return;
  if (typeof assignment !== 'number' || typeof turn !== 'number' || typeof revision !== 'number' || ![assignment, turn, revision].every(n => Number.isSafeInteger(n) && n > 0)) return;
  if (eventId !== runId + ':preview:' + assignment + ':' + turn + ':' + role) return;
  return { runId, experimentId, eventId, role, assignment, turn, revision, text };
}

export interface PreviewReader {
  readonly res: ServerResponse;
  runSent?: boolean;
  readonly nonce?: string | undefined;
  pending?: { frame: string; eventId: string } | undefined;
  displayed?: string | undefined;
  readonly blocked?: string | undefined;
}

interface Channel {
  readonly activityId: string;
  readonly workflow: string;
  readonly subscribers: Set<PreviewReader>;
  readonly events: readonly unknown[];
  readonly finishedAtMs: number | null;
}
const current = new WeakMap<Channel, Omit<Preview, 'text'> & { closed: boolean }>();
export function interruptedTurn(entry: Channel): string | undefined {
  return current.get(entry)?.eventId;
}

/** One pending snapshot per opted-in connection. Canonical writes always take priority. */
export function deliverPreview(entry: Channel | undefined, value: Preview): void {
  if (!entry || entry.finishedAtMs !== null || entry.workflow !== 'repair') return;
  const prior = current.get(entry);
  if (
    prior &&
    (prior.runId !== value.runId ||
      prior.experimentId !== value.experimentId ||
      (prior.role === 'assistant' && value.role !== 'assistant') ||
      (value.role !== 'assistant' && prior.turn > value.turn) ||
      (prior.turn === value.turn && (prior.eventId !== value.eventId || prior.revision >= value.revision || prior.closed)))
  )
    return;
  const { text, ...identity } = value;
  current.set(entry, { ...identity, closed: !text });
  for (const sub of entry.subscribers) {
    const { res, nonce } = sub;
    if (!nonce || sub.blocked === value.eventId || res.destroyed || res.writableEnded || (text && res.writableNeedDrain)) continue;
    const frame =
      'event: preview\ndata: ' + JSON.stringify({ ...value, kind: value.role === 'assistant' ? 'answer' : 'specialist', nonce, activityId: entry.activityId, cursor: entry.events.length }) + '\n\n';
    if (Buffer.byteLength(frame) > 4096) continue;
    if (!text) {
      sub.pending = undefined;
      if (sub.displayed !== value.eventId) continue;
      sub.displayed = undefined;
      const close = () => {
        if (entry.subscribers.has(sub) && !res.destroyed && !res.writableEnded && !sub.displayed) res.write(frame);
      };
      if (res.writableNeedDrain) res.once('drain', close);
      else close();
      continue;
    }
    const scheduled = !!sub.pending;
    sub.pending = { frame, eventId: value.eventId };
    if (!scheduled)
      queueMicrotask(() => {
        const latest = sub.pending;
        sub.pending = undefined;
        if (!latest || !entry.subscribers.has(sub) || res.destroyed || res.writableEnded || res.writableNeedDrain) return;
        // The projector checked the host assignment. Bind this connection before any draft.
        if (!sub.runSent) {
          const binding = { activityId: entry.activityId, experimentId: value.experimentId, runId: value.runId, nonce, cursor: entry.events.length };
          sub.runSent = true;
          if (!res.write('event: repair-run\ndata: ' + JSON.stringify(binding) + '\n\n')) return;
        }
        sub.displayed = latest.eventId;
        res.write(latest.frame);
      });
  }
}

export const completionClause = 'The repair is complete.';
export const verificationClause = 'Verification succeeded.';

export interface ControlledAnswer {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  produce(write: (clause: string) => void): Promise<void>;
}

/** Controlled host only. A failed or interrupted producer always yields to the canonical notice. */
export async function previewCompletion(entry: Channel | undefined, producer: ControlledAnswer, experimentId: string, runId: string, verified: boolean): Promise<void> {
  if (!entry || entry.workflow !== 'repair' || entry.finishedAtMs !== null) return;
  const prior = current.get(entry);
  if (prior && (prior.role === 'assistant' || prior.runId !== runId || prior.experimentId !== experimentId)) return;
  const deadline = AbortSignal.timeout(producer.timeoutMs ?? 5000);
  const signal = producer.signal ? AbortSignal.any([producer.signal, deadline]) : deadline;
  if (signal.aborted) return;
  const stop = Promise.withResolvers<undefined>();
  const abort = () => stop.resolve(undefined);
  signal.addEventListener('abort', abort, { once: true });
  let open = true,
    revision = 0;
  try {
    await Promise.race([
      stop.promise,
      producer.produce(clause => {
        if (!open || signal.aborted) return;
        if (revision === 0 ? clause !== completionClause : revision !== 1 || !verified || clause !== verificationClause) return;
        const text = revision === 0 ? clause : completionClause + ' ' + clause;
        deliverPreview(entry, { experimentId, runId, role: 'assistant', assignment: 0, turn: 0, eventId: experimentId + ':outcome:completed', revision: ++revision, text });
      }),
    ]);
  } catch {
    // A controlled stream failure cannot replace the confirmed repair result.
  } finally {
    open = false;
    signal.removeEventListener('abort', abort);
  }
}
