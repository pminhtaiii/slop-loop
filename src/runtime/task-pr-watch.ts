import { handoff } from './task-pr-handoff.ts';
import { settle, report, withdraw } from './task-pr-feedback.ts';
/** Trusted host owns the polling window. The browser supplies only a command and a version. */
import { randomUUID } from 'node:crypto';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import type { TaskLocation } from './task-state.ts';
import { timing, currentPolicy } from './task-pr-policy.ts';
import { inventory, type PullIdentity } from './task-pr-github.ts';
import { assess } from './task-pr-checks.ts';
import { githubHost } from './task-publication-cli.ts';
import { fresh, restore, transition, watchName, type WatchRecord } from './task-pr-store.ts';
import { investigate, expired, type Decision } from './task-pr-investigate.ts';
import { repair, type RepairCommand, type RepairSession } from './task-pr-repair.ts';

interface Command {
  intent: 'watch-stop' | 'watch-resume' | 'watch-follow-up';
  binding: string;
}
interface Watch {
  readonly identity: PullIdentity;
  read(command?: Command | Decision | RepairCommand): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}
const watches = new WeakMap<ProjectLibrary, Map<string, Watch>>();
const restoring = new WeakMap<ProjectLibrary, Promise<void>>();
function schedule(callback: () => Promise<void>, ms: number) {
  const timer = setTimeout(() => void callback(), ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export function recoverWatches(library: ProjectLibrary, options: ProjectOptions, accept: (identity: PullIdentity) => Promise<boolean>): void {
  const active = new Map<string, Watch>();
  watches.set(library, active);
  restoring.set(
    library,
    restore(options.directory, accept, identity => {
      if (watches.get(library) === active) startWatch(library, options, identity, true);
    }).catch(() => undefined),
  );
}

export function startWatch(library: ProjectLibrary, options: ProjectOptions, identity: PullIdentity, restarting = false): void {
  const active = watches.get(library) ?? new Map<string, Watch>();
  watches.set(library, active);
  const key = watchName(identity);
  if (active.has(key)) return;
  const settings = options.watch;
  const { intervalMs, windowMs } = timing(settings);
  const now = settings?.now ?? Date.now;
  const owner = randomUUID();
  const host = options.publication ?? githubHost;
  const summary = { intervalMs, windowMs, url: identity.url };
  let closed = false;
  let unavailable = false;
  const prepared: RepairSession = {};
  let cancel: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  function binding(record: WatchRecord) {
    return library.taskReceipt(key, identity.taskId, record.binding);
  }
  function present(record: WatchRecord) {
    const phase = record.phase;
    const feedback = report(record);
    const terminal = phase === 'handoff' || (phase === 'ambiguous' && record.ready?.status === 'ambiguous');
    const observation = terminal
      ? { ...record.observation, status: phase, checkStatus: record.observation.status }
      : phase === 'active'
        ? record.observation
        : phase === 'expired'
          ? expired(record.observation)
          : { status: phase };
    return {
      ...summary,
      ...observation,
      ...feedback,
      promotion: record.followUp ? undefined : (record.ready?.status ?? (phase === 'handoff' ? 'external' : undefined)),
      automaticHandoff: !!settings?.handoff && !settings.monitorOnly && !record.followUp && !record.readOnly && phase === 'active',
      localOnly: terminal && !record.followUp && record.ready?.localOnly === true,
      repair: record.owner === owner ? record.repair : undefined,
      history: record.history.map(({ event, at }) => ({ event, at })),
      canRepair: !!settings?.repair && !!settings.reconcile && record.owner === owner && !record.readOnly && record.rounds < 3 && phase === 'active',
      windowMs: record.windowMs,
      readOnly: record.readOnly,
      binding: binding(record),
      rounds: record.rounds,
      followUp: record.followUp,
      operation: record.operation?.status,
    };
  }
  async function observe(record: WatchRecord, decision?: Decision, includeReady = false) {
    const at = now();
    const previous = record.observation;
    const note = (event: string) => record.history.push({ event, at, ...(typeof previous.head === 'string' ? { head: previous.head } : {}) });
    const hold = settings?.taskHold?.(identity.taskId);
    if (hold) {
      record.phase = hold;
      note(hold);
      return;
    }
    if (at >= record.started + record.windowMs) {
      record.phase = 'expired';
      note('expired');
      return;
    }
    let next: Record<string, unknown> = { status: 'held' };
    try {
      if (options.taskSetup !== false && options.localDelivery?.permitted()) {
        const data = await inventory(host, identity, record.followUp || includeReady);
        if (data.status === 'complete') {
          const target = { ...identity.target, baseTip: data.baseTip };
          const policy = currentPolicy(settings?.ownerPolicy?.(identity.projectId, target), target);
          next = investigate(data, assess(data, policy), identity, settings, previous, now() < record.started + record.windowMs ? decision : undefined);
          next.draft = data.draft;
          next.mergeable = data.mergeable;
        } else next = { status: data.status };
        const operation = record.operation;
        if (operation?.status === 'pending' && data.status !== 'superseded') {
          const outcome = await settings?.reconcile?.(identity, operation);
          operation.status = outcome === 'confirmed' && (operation.kind !== 'push' || (data.status === 'complete' && data.head === operation.head)) ? 'confirmed' : 'ambiguous';
          note(operation.status);
        }
      }
    } catch {
      next = { status: 'held' };
    }
    if (record.operation && record.operation.status !== 'confirmed') {
      record.phase = 'ambiguous';
      note('ambiguous');
      return;
    }
    if (now() >= record.started + record.windowMs) {
      if (next.head) record.observation = next;
      record.phase = 'expired';
      note('expired');
      return;
    }
    if (next.status === 'ended' || next.status === 'handoff') record.phase = next.status;
    if (previous.head !== next.head || previous.baseTip !== next.baseTip || previous.status !== next.status) note(String(next.status));
    record.observation = next;
    withdraw(record, settings?.monitorOnly === true);
    report(record);
  }
  async function update(action: 'initial' | 'poll' | Command | Decision | RepairCommand): Promise<Record<string, unknown>> {
    let stale = false;
    try {
      const saved = await transition(options.directory, identity, async (previous, checkpoint) => {
        if (closed) return;
        const record = previous;
        if (!record) return;
        if (action === 'poll' && (record.owner !== owner || record.phase !== 'active')) return;
        if (action === 'initial' && record.phase !== 'active') return;
        if (action === 'initial' && restarting) record.readOnly = true;
        if (typeof action !== 'string') {
          if ('repair' in action) {
            if (
              binding(record) !== action.binding ||
              record.owner !== owner ||
              record.readOnly ||
              (action.repair === 'repair-preview' ? record.phase !== 'active' : record.phase !== 'approval' || !record.repair)
            ) {
              stale = true;
              return;
            }
            await repair(record, action, options, observe, checkpoint, prepared, () => !closed);
            return record;
          }
          if ('resolution' in action) {
            if (record.phase !== 'active' || record.readOnly || record.owner !== owner) {
              stale = true;
              return;
            }
            await observe(record, action);
            return closed ? undefined : record;
          }
          const { intent } = action;
          if (
            binding(record) !== action.binding ||
            record.phase === 'ended' ||
            record.phase === 'ambiguous' ||
            (intent === 'watch-stop' && record.phase !== 'active') ||
            (intent === 'watch-follow-up' && record.phase !== 'handoff') ||
            (intent === 'watch-resume' && !(record.phase === 'active' && record.readOnly) && !['stopped', 'expired', 'approval', 'rejected'].includes(record.phase))
          ) {
            stale = true;
            return;
          }
          if (intent !== 'watch-stop' && settings?.taskHold?.(identity.taskId)) {
            stale = true;
            return;
          }
          delete prepared.candidate;
          delete record.repair;
          record.history.push({ event: intent, at: now() });
          record.readOnly = true;
          if (intent === 'watch-stop') {
            withdraw(record, true);
            record.phase = 'stopped';
            return record;
          }
          if (intent === 'watch-follow-up') {
            withdraw(record, true);
            record.followUp = true;
          }
          record.started = now();
          record.windowMs = windowMs;
          record.phase = 'active';
        }
        record.owner = owner;
        await observe(record, undefined, record.ready?.status === 'pending');
        const permitted = () =>
          !closed &&
          record.phase === 'active' &&
          !record.readOnly &&
          !settings?.monitorOnly &&
          !settings?.taskHold?.(identity.taskId) &&
          options.taskSetup !== false &&
          !!options.localDelivery?.permitted() &&
          now() < record.started + record.windowMs;
        if (typeof action === 'string' && record.ready?.status !== 'pending')
          await settle(
            record,
            settings?.conversations,
            () => action === 'poll' && !record.followUp && permitted(),
            checkpoint,
            () => observe(record),
          );
        if ((settings?.handoff || record.ready?.status === 'pending') && (typeof action === 'string' || record.followUp))
          await handoff(record, settings ?? {}, permitted, checkpoint, ready => observe(record, undefined, ready));
        // Only fresh, complete evidence on explicit resume releases the restart hold.
        if (typeof action !== 'string' && record.phase === 'active' && typeof record.observation.head === 'string') record.readOnly = false;
        return closed ? undefined : record;
      });
      if (!saved) return { ...summary, status: 'held' };
      if (stale) return { status: 'stale' };
      cancel?.();
      if (!closed && saved.owner === owner && saved.phase === 'active') cancel = (settings?.schedule ?? schedule)(poll, Math.max(1, Math.min(intervalMs, saved.started + saved.windowMs - now())));
      unavailable = false;
      return present(saved);
    } catch {
      unavailable = true;
      return { ...summary, status: 'held' };
    }
  }
  function poll() {
    pending ??= update('poll')
      .then(() => undefined)
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }
  active.set(key, {
    identity,
    async close() {
      closed = true;
      cancel?.();
      await pending;
    },
    async read(command) {
      await pending;
      if (unavailable) return { ...summary, status: 'held' };
      if (command) return update(command);
      const record = await transition(options.directory, identity, async () => undefined).catch(() => undefined);
      return record ? present(record) : { ...summary, status: 'held' };
    },
  });
  async function initialize() {
    // Publish the durable identity before any remote observation can be interrupted.
    if (!restarting) {
      const saved = await transition(options.directory, identity, async existing => (existing ? undefined : fresh(identity, now(), windowMs)));
      if (!saved) {
        unavailable = true;
        return;
      }
    }
    await update('initial');
  }
  pending = initialize()
    .catch(() => {
      unavailable = true;
    })
    .then(() => undefined)
    .finally(() => {
      pending = undefined;
    });
}

export async function closeWatches(library: ProjectLibrary): Promise<void> {
  const active = watches.get(library);
  watches.delete(library);
  await Promise.all([...(active?.values() ?? [])].map(w => w.close()));
}

export async function watchStatus(library: ProjectLibrary, location: TaskLocation, command?: Command | Decision | RepairCommand): Promise<Record<string, unknown>> {
  await restoring.get(library);
  const matches = [...(watches.get(library)?.values() ?? [])].filter(({ identity }) => identity.owner === location.owner && identity.taskId === location.taskId);
  return matches.at(-1)?.read(command) ?? { status: 'unavailable' };
}
