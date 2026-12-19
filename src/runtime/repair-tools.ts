import { AsyncLocalStorage } from 'node:async_hooks';

const scopes = new AsyncLocalStorage<{ next: number; send: (hint: string) => void }>();

export function observeTools<T>(send: (hint: string) => void, run: () => T): T {
  return scopes.run({ next: 0, send }, run);
}

export const toolLabels = {
  'read-file': 'Reading file',
  'list-dir': 'Listing directory',
  'search-code': 'Searching code',
  'run-command': 'Running command',
  'run-check': 'Running check',
  'inspect-diff': 'Inspecting diff',
  'apply-patch': 'Applying patch',
} as const;
type Operation = keyof typeof toolLabels;
type ToolEvent = Readonly<{ role: 'coder' | 'runtime'; invocation: number; operation: Operation; phase: 'start' | 'end' | 'error'; at: number }>;
function knownOperation(name: string): name is Operation {
  return Object.hasOwn(toolLabels, name);
}

/** Observe dispatch after guard admission, independently of optional telemetry. */
export function observeInvocation<T>(name: string, execute: () => Promise<T>, role: 'runtime' | 'coder'): Promise<T> {
  const scope = scopes.getStore();
  if (!scope || !knownOperation(name)) return execute();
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

export function toolEvent(raw: unknown): ToolEvent | undefined {
  if (typeof raw !== 'string') return;
  const parts = /^([1-9]\d{0,8}):(coder|runtime):([a-z-]+):(start|end|error):(\d{13})$/.exec(raw);
  if (!parts || (parts[2] !== 'runtime' && parts[2] !== 'coder') || !parts[3] || !knownOperation(parts[3]) || (parts[4] !== 'start' && parts[4] !== 'end' && parts[4] !== 'error')) return;
  return { role: parts[2], invocation: Number(parts[1]), operation: parts[3], phase: parts[4], at: Number(parts[5]) };
}
