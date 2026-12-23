import type { BoundCommentaryUpdate } from './specialist-commentary.ts';
import { observeTools } from './repair-tools.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const REPAIR_PROGRESS_TYPE = 'application/vnd.studio.repair-progress';
type RepairUpdate =
  | { specialistTurn: 'start' | 'interrupted'; role: string; runId: string; eventId: string; assignment: number; turn: number }
  | BoundCommentaryUpdate
  | { preview: true; role: string; runId: string; eventId: string; assignment: number; turn: number; revision: number; text: string };
const updates = new AsyncLocalStorage<(update: RepairUpdate) => void>();
const deferred = new WeakMap<ServerResponse, string[]>();

export function reportRepairUpdate(update: RepairUpdate): void {
  updates.getStore()?.(update);
}

/** Observe a same-process Studio repair through the same public projections as the HTTP transport. */
export function observeLocalRepair<T>(send: (event: { operation?: string; tool?: string; update?: RepairUpdate; admittedRefs?: unknown }) => void, run: () => T): T {
  return updates.run(
    update => send({ update, ...('evidenceRefs' in update ? { admittedRefs: update.evidenceRefs } : {}) }),
    () =>
      observeTools(
        tool => send({ tool }),
        () => observeOperations(operation => send({ operation }), run),
      ),
  );
}

/** Only an opted-in, already started progress response uses a status line before the final JSON. */
export function finishRepairProgress(res: ServerResponse, status: number, body: unknown): boolean {
  if (!res.headersSent || res.getHeader('content-type') !== REPAIR_PROGRESS_TYPE) return false;
  const pending = deferred.get(res);
  deferred.delete(res);
  res.end((pending?.join('') ?? '') + status + '\n' + JSON.stringify(body));
  return true;
}

type Phase = 'baseline' | 'verification';
type Outcome = 'pass' | 'fail' | 'error' | 'timeout' | 'not-run';
type Operation = `patch_${number}_applied` | 'resumed' | 'workspace_setup' | 'workspace_ready' | 'workspace_failed' | `${Phase}_${number}_${'preparing' | 'validating' | Outcome}`;
const observers = new AsyncLocalStorage<{ send: (operation: Operation) => void; baseline: number; verification: number; patch: number }>();

/** The observer follows one admitted request only. Closing a browser never cancels the graph. */
export function withRepairProgress<T>(req: IncomingMessage, res: ServerResponse, run: (admit: (id: string) => void) => T, experiment?: string): T {
  if (req.headers['x-studio-progress'] !== '1') return run(() => undefined);
  let id = experiment;
  const framed = req.headers['x-studio-milestones'] === '1';
  let streaming = false;
  let blocked = false;
  let displayed: string | undefined;
  function write(line: string) {
    if (res.write(line)) return;
    blocked = true;
    res.once('drain', () => {
      blocked = false;
      const pending = deferred.get(res);
      deferred.delete(res);
      if (pending && !res.destroyed && !res.writableEnded) write(pending.join(''));
    });
  }
  function send(operation?: Operation, tool?: string, update?: RepairUpdate) {
    if (!id || res.destroyed || res.writableEnded || (res.headersSent && !streaming)) return;
    if (update && 'specialistTurn' in update && req.headers['x-studio-turns'] !== '1') return;
    if (update && 'preview' in update && (req.headers['x-studio-previews'] !== '1' || (update.text && res.writableNeedDrain))) return;
    try {
      // Fetch transports cannot receive 103. Send their admission in the bounded body instead.
      if (streaming || update || (framed && req.headers['x-studio-framed-admission'] === '1')) {
        const preview = update && 'preview' in update ? update : undefined;
        const closing = preview && !preview.text && displayed === preview.eventId;
        if (blocked && !closing && !operation && !tool) return;
        // The tracker has already intersected these references with admitted evidence.
        const line = JSON.stringify({ id, operation, tool, update, admittedRefs: update && 'evidenceRefs' in update ? update.evidenceRefs : undefined }) + '\n';
        if (Buffer.byteLength(line) > 4096) return;
        if (preview) displayed = preview.text ? preview.eventId : undefined;
        if (blocked) {
          // Retain check and tool history up to Studio's activity budget, plus one visible draft closure.
          const pending = deferred.get(res) ?? [];
          if (closing || pending.length < 256) pending.push(line);
          deferred.set(res, pending);
          return;
        }
        if (!streaming) {
          res.setHeader('content-type', REPAIR_PROGRESS_TYPE);
          res.setHeader('cache-control', 'no-store');
          res.setHeader('x-content-type-options', 'nosniff');
          streaming = true;
        }
        write(line);
        return;
      }
      res.writeEarlyHints({
        link: `</api/experiments/${encodeURIComponent(id)}>; rel="status"`,
        'x-experiment-id': id,
        ...(tool ? { 'x-repair-tool': tool } : {}),
        ...(operation ? { 'x-repair-operation': operation } : {}),
      });
    } catch {
      // A closed or invalid progress channel must never change the repair outcome.
      id = undefined;
    }
  }
  const execute = () =>
    observeTools(
      tool => send(undefined, tool),
      () =>
        observeOperations(send, () =>
          run(value => {
            id = value;
            send();
          }),
        ),
    );
  return framed ? updates.run(update => send(undefined, undefined, update), execute) : execute();
}
/** Scope operation counters to one execution, including concurrent Studio requests. */
export function observeOperations<T>(send: (operation: Operation) => void, run: () => T): T {
  return observers.run({ send, baseline: 0, verification: 0, patch: 0 }, run);
}

export function patchSettled(): void {
  const observer = observers.getStore();
  if (observer) observer.send(`patch_${++observer.patch}_applied`);
}

export function observeRepair(operation: Operation): void {
  observers.getStore()?.send(operation);
}
export function beginCheck(phase: Phase): ((outcome: Outcome | 'validating') => void) | undefined {
  const observer = observers.getStore();
  if (!observer) return;
  const index = ++observer[phase];
  observer.send(`${phase}_${index}_preparing`);
  return outcome => observer.send(`${phase}_${index}_${outcome}`);
}
