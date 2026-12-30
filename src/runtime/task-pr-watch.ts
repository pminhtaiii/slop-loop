/** Trusted host owns the watch. HTTP consumers can only inspect its last observation. */
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import type { TaskLocation } from './task-state.ts';
import { timing, currentPolicy } from './task-pr-policy.ts';
import { inventory, type PullIdentity } from './task-pr-github.ts';
import { assess } from './task-pr-checks.ts';
import { githubHost } from './task-publication-cli.ts';
import { persist, watchName } from './task-pr-store.ts';

interface Watch {
  readonly identity: PullIdentity;
  read(): Promise<Record<string, unknown>>;
  close(): void;
}
const watches = new WeakMap<ProjectLibrary, Map<string, Watch>>();
function schedule(callback: () => Promise<void>, ms: number) {
  const timer = setTimeout(() => void callback(), ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export function startWatch(library: ProjectLibrary, options: ProjectOptions, identity: PullIdentity): void {
  const active = watches.get(library) ?? new Map<string, Watch>();
  watches.set(library, active);
  const key = watchName(identity);
  if (active.has(key)) return;
  const settings = options.watch;
  const { intervalMs, windowMs } = timing(settings);
  const now = settings?.now ?? Date.now;
  const started = now(),
    until = started + windowMs;
  const host = options.publication ?? githubHost;
  const summary = { intervalMs, windowMs, url: identity.url };
  let view: Record<string, unknown> = { ...summary, status: 'watching' };
  let closed = false;
  let cancel: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  function close() {
    closed = true;
    cancel?.();
  }
  async function observe() {
    if (closed) return;
    try {
      let next: Record<string, unknown> = { status: 'held' };
      if (now() < until && options.taskSetup !== false && options.localDelivery?.permitted()) {
        const data = await inventory(host, identity);
        if (data.status === 'complete') {
          const target = { ...identity.target, baseTip: data.baseTip };
          const policy = currentPolicy(settings?.ownerPolicy?.(identity.projectId, target), target);
          next = assess(data, policy);
        } else next = { status: data.status };
      }
      if (closed) return;
      if (now() >= until) next = { status: 'expired' };
      const updated = { ...summary, ...next };
      await persist(options.directory, identity, started, updated);
      view = updated;
      if (next.status === 'expired' || next.status === 'ended') close();
    } catch {
      view = { ...summary, status: now() >= until ? 'expired' : 'held' };
    }
    if (!closed && now() < until) cancel = (settings?.schedule ?? schedule)(poll, Math.min(intervalMs, until - now()));
  }
  function poll() {
    pending ??= observe().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  active.set(key, {
    identity,
    close,
    async read() {
      await pending;
      return view;
    },
  });
  void poll();
}

export function closeWatches(library: ProjectLibrary): void {
  for (const watch of watches.get(library)?.values() ?? []) watch.close();
  watches.delete(library);
}

export async function watchStatus(library: ProjectLibrary, location: TaskLocation): Promise<Record<string, unknown>> {
  const matches = [...(watches.get(library)?.values() ?? [])].filter(({ identity }) => identity.owner === location.owner && identity.taskId === location.taskId);
  return matches.at(-1)?.read() ?? { status: 'unavailable' };
}
