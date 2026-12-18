import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Phase = 'baseline' | 'verification';
type Operation = 'resumed' | 'workspace_setup' | 'workspace_ready' | 'workspace_failed' | `${Phase}_${number}_${'preparing' | 'pass' | 'fail' | 'error' | 'not-run' | 'timeout'}`;
const observers = new AsyncLocalStorage<{ send: (operation: Operation) => void; baseline: number; verification: number }>();

/** The observer follows one admitted request only. Closing a browser never cancels the graph. */
export function withRepairProgress<T>(req: IncomingMessage, res: ServerResponse, run: (admit: (id: string) => void) => T, experiment?: string): T {
  if (req.headers['x-studio-progress'] !== '1') return run(() => undefined);
  let id = experiment;
  function send(operation?: Operation) {
    if (!id || res.destroyed || res.headersSent) return;
    try {
      res.writeEarlyHints({ link: `</api/experiments/${encodeURIComponent(id)}>; rel="status"`, 'x-experiment-id': id, ...(operation ? { 'x-repair-operation': operation } : {}) });
    } catch {
      // A closed or invalid progress channel must never change the repair outcome.
      id = undefined;
    }
  }
  return observers.run({ send, baseline: 0, verification: 0 }, () =>
    run(value => {
      id = value;
      send();
    }),
  );
}
export function observeRepair(operation: Operation): void {
  observers.getStore()?.send(operation);
}
export function beginCheck(phase: Phase): ((outcome: 'pass' | 'fail' | 'timeout' | 'error' | 'not-run') => void) | undefined {
  const observer = observers.getStore();
  if (!observer) return;
  const index = ++observer[phase];
  observer.send(`${phase}_${index}_preparing`);
  return (outcome: 'pass' | 'fail' | 'timeout' | 'error' | 'not-run') => observer.send(`${phase}_${index}_${outcome}`);
}
