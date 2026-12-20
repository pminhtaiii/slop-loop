import type { ServerResponse } from 'node:http';
import { publicSnapshot, type PreviewRole } from '../foundation/specialist-preview.ts';

interface Preview {
  readonly runId: string;
  readonly experimentId: string;
  readonly eventId: string;
  readonly role: PreviewRole;
  readonly assignment: number;
  readonly turn: number;
  readonly revision: number;
  readonly text: string;
}

export function previewOf(update: Record<string, unknown>, experimentId: string, runId: string): Preview | undefined {
  const { role, assignment, turn, revision, eventId, text } = update;
  if (role !== 'investigator' && role !== 'coder' && role !== 'reviewer') return;
  if (typeof text !== 'string' || (text && !publicSnapshot(role, text))) return;
  if (typeof assignment !== 'number' || typeof turn !== 'number' || typeof revision !== 'number' || ![assignment, turn, revision].every(n => Number.isSafeInteger(n) && n > 0)) return;
  if (eventId !== runId + ':preview:' + assignment + ':' + turn + ':' + role) return;
  return { runId, experimentId, eventId, role, assignment, turn, revision, text };
}

interface Reader {
  readonly res: ServerResponse;
  runSent?: boolean;
  readonly nonce?: string | undefined;
  pending?: string | undefined;
  readonly blocked?: string | undefined;
}

interface Channel {
  readonly activityId: string;
  readonly workflow: string;
  readonly subscribers: Set<Reader>;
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
      prior.turn > value.turn ||
      (prior.turn === value.turn && (prior.eventId !== value.eventId || prior.revision >= value.revision || prior.closed)))
  )
    return;
  const { text, ...identity } = value;
  current.set(entry, { ...identity, closed: !text });
  for (const sub of entry.subscribers) {
    const { res, nonce } = sub;
    if (!nonce || sub.blocked === value.eventId || res.destroyed || res.writableEnded || res.writableNeedDrain) continue;
    const frame = 'event: preview\ndata: ' + JSON.stringify({ ...value, kind: 'specialist', nonce, activityId: entry.activityId, cursor: entry.events.length }) + '\n\n';
    if (Buffer.byteLength(frame) > 4096) continue;
    const scheduled = !!sub.pending;
    sub.pending = frame;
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
        res.write(latest);
      });
  }
}
