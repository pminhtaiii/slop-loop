import { AsyncLocalStorage } from 'node:async_hooks';

const scopes = new AsyncLocalStorage<{ next: number; send: (hint: string) => void }>();

export function observeTools<T>(send: (hint: string) => void, run: () => T): T {
  return scopes.run({ next: 0, send }, run);
}

const operations = ['list-dir', 'read-file', 'search-code', 'run-check', 'apply-patch', 'run-command', 'inspect-diff'];

/** Observe dispatch after guard admission, independently of optional telemetry. */
export function observeInvocation<T>(name: string, execute: () => Promise<T>, role: 'runtime' | 'coder'): Promise<T> {
  const scope = scopes.getStore();
  if (!scope || !operations.includes(name)) return execute();
  const key = ++scope.next + ':' + role + ':' + name + ':';
  scope.send(key + 'start:' + Date.now());
  return settle();

  async function settle(): Promise<T> {
    let state = 'error';
    try {
      const value = await execute();
      state = 'end';
      return value;
    } finally {
      scope?.send(key + state + ':' + Date.now());
    }
  }
}

export function toolEvent(raw: unknown): Record<string, string | number> | undefined {
  if (typeof raw !== 'string') return;
  const parts = /^([1-9]\d{0,8}):(coder|runtime):([a-z-]+):(start|end|error):(\d{13})$/.exec(raw);
  if (!parts || !parts[2] || !parts[3] || !operations.includes(parts[3]) || !parts[4]) return;
  return { role: parts[2], invocation: Number(parts[1]), operation: parts[3], phase: parts[4], at: Number(parts[5]) };
}
