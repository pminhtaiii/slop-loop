import { observeTools } from './repair-tools.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Phase = 'baseline' | 'verification';
type Outcome = 'pass' | 'fail' | 'error' | 'timeout' | 'not-run';
type Operation = `patch_${number}_applied` | 'resumed' | 'workspace_setup' | 'workspace_ready' | 'workspace_failed' | `${Phase}_${number}_${'preparing' | 'validating' | Outcome}`;
const observers = new AsyncLocalStorage<{ send: (operation: Operation) => void; baseline: number; verification: number; patch: number }>();

/** The observer follows one admitted request only. Closing a browser never cancels the graph. */
export function withRepairProgress<T>(req: IncomingMessage, res: ServerResponse, run: (admit: (id: string) => void) => T, experiment?: string): T {
  if (req.headers['x-studio-progress'] !== '1') return run(() => undefined);
  let id = experiment;
  function send(operation?: Operation, tool?: string) {
    if (!id || res.destroyed || res.headersSent) return;
    try {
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
  return observeTools(
    tool => send(undefined, tool),
    () =>
      observeOperations(send, () =>
        run(value => {
          id = value;
          send();
        }),
      ),
  );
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
