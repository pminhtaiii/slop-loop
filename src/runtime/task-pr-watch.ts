import { handoff } from './task-pr-handoff.ts';
import { settle, report, withdraw } from './task-pr-feedback.ts';
/** Trusted host owns the polling window. The browser supplies only a command and a version. */
import { randomUUID } from 'node:crypto';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { digest, type TaskLocation } from './task-state.ts';
import { timing, currentPolicy } from './task-pr-policy.ts';
import { inventory, type PullIdentity } from './task-pr-github.ts';
import { assess } from './task-pr-checks.ts';
import { githubHost } from './task-publication-cli.ts';
import { fresh, restore, transition, watchName, type WatchRecord } from './task-pr-store.ts';
import { investigate, expired, decisionKeys, type Decision } from './task-pr-investigate.ts';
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
      if (watches.get(library) === active) startWatch(library, options, identity);
    }).catch(() => undefined),
  );
}

export function startWatch(library: ProjectLibrary, options: ProjectOptions, identity: PullIdentity, mode?: WatchRecord['mode']): void {
  const restarting = mode === undefined;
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
  let failures = 0;
  let initialized = false;
  let needsJournal = !restarting;
  const retryLimit = 3;
  const prepared: RepairSession = {};
  let cancel: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  function binding(record: WatchRecord) {
    return library.taskReceipt(key, identity.taskId, record.binding);
  }
  function monitoring(record: WatchRecord) {
    return record.mode === 'monitor' || !!settings?.monitorOnly;
  }
  function held(record: WatchRecord) {
    return record.readOnly || !record.supervisedTip;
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
      automaticHandoff: record.mode === 'automatic' && !!settings?.handoff && !monitoring(record) && !record.followUp && !held(record) && phase === 'active',
      localOnly: terminal && !record.followUp && record.ready?.localOnly === true,
      repair: record.owner === owner ? record.repair : undefined,
      history: record.history.map(({ event, at }) => ({ event, at })),
      canRepair: !monitoring(record) && !!settings?.repair && !!settings.reconcile && record.owner === owner && !held(record) && record.rounds < 3 && phase === 'active',
      windowMs: record.windowMs,
      readOnly: record.readOnly,
      tipChanged: !record.supervisedTip,
      binding: binding(record),
      rounds: record.rounds,
      followUp: record.followUp,
      operation: record.operation?.status,
    };
  }
  async function observe(record: WatchRecord, decision?: Decision, includeReady = false) {
    const at = now();
    const previous = record.observation;
    if (!record.accepted || !record.declines) {
      const prior = decisionKeys(previous);
      record.declines ??= prior.declines;
      record.accepted ??= prior.accepted;
    }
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
        if (data.status === 'superseded') {
          delete record.supervisedTip;
          record.declines = [];
          record.accepted = [];
        }
        if (data.status === 'complete') {
          const tip = digest([data.head, data.baseTip]);
          const push = record.operation;
          // Only a pending Studio push may advance the approved head without an explicit resume.
          const successor =
            push?.kind === 'push' &&
            push.status === 'pending' &&
            push.head === data.head &&
            record.successor?.commit === data.head &&
            record.supervisedTip === digest([record.successor.parent, data.baseTip]);
          if (tip !== record.supervisedTip) {
            record.accepted = [];
            if (!successor) delete record.supervisedTip;
          }
          const target = { ...identity.target, baseTip: data.baseTip };
          const policy = currentPolicy(settings?.ownerPolicy?.(identity.projectId, structuredClone(target)), target);
          next = investigate(
            data,
            assess(data, policy),
            identity,
            monitoring(record) ? { ...settings, monitorOnly: true } : settings,
            previous,
            record.supervisedTip && now() < record.started + record.windowMs ? decision : undefined,
            { declines: record.declines, accepted: record.accepted },
          );
          if (data.findings) Object.assign(record, decisionKeys(next));
          next.draft = data.draft;
          next.mergeable = data.mergeable;
        } else next = { status: data.status };
        const operation = record.operation;
        if (operation?.status === 'pending' && data.status !== 'superseded') {
          const outcome = await settings?.reconcile?.(structuredClone(identity), structuredClone(operation));
          operation.status = outcome === 'confirmed' && (operation.kind !== 'push' || (data.status === 'complete' && data.head === operation.head)) ? 'confirmed' : 'ambiguous';
          if (operation.kind === 'push' && operation.status === 'confirmed' && record.supervisedTip && data.status === 'complete') record.supervisedTip = digest([data.head, data.baseTip]);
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
      record.observation = next;
      withdraw(record, true);
      record.phase = 'expired';
      note('expired');
      return;
    }
    if (next.status === 'ended' || next.status === 'handoff') record.phase = next.status;
    if (previous.head !== next.head || previous.baseTip !== next.baseTip || previous.status !== next.status) note(String(next.status));
    record.observation = next;
    withdraw(record, !record.supervisedTip || monitoring(record));
    report(record);
  }
  async function executeCommand(record: WatchRecord, action: Command | Decision | RepairCommand, checkpoint: (record: WatchRecord) => Promise<void>): Promise<'stale' | 'handled' | 'refresh'> {
    if ('repair' in action) {
      // A later host restriction must reach repair's guard to retire any pending approval.
      if (
        record.mode === 'monitor' ||
        binding(record) !== action.binding ||
        record.owner !== owner ||
        held(record) ||
        (action.repair === 'repair-preview' ? record.phase !== 'active' : record.phase !== 'approval' || !record.repair)
      ) {
        return 'stale';
      }
      await repair(record, action, options, observe, checkpoint, prepared, () => !closed);
      return 'handled';
    }
    if ('resolution' in action) {
      if (monitoring(record) || record.phase !== 'active' || held(record) || record.owner !== owner) {
        return 'stale';
      }
      await observe(record, action);
      return 'handled';
    }
    const { intent } = action;
    if (
      binding(record) !== action.binding ||
      record.phase === 'ended' ||
      record.phase === 'ambiguous' ||
      (intent === 'watch-stop' && record.phase !== 'active') ||
      (intent === 'watch-follow-up' && record.phase !== 'handoff') ||
      (intent === 'watch-resume' && !(record.phase === 'active' && (held(record) || failures > 0)) && !['stopped', 'expired', 'approval', 'rejected'].includes(record.phase))
    ) {
      return 'stale';
    }
    if (intent !== 'watch-stop' && settings?.taskHold?.(identity.taskId)) {
      return 'stale';
    }
    delete prepared.candidate;
    delete record.repair;
    record.history.push({ event: intent, at: now() });
    record.readOnly = true;
    if (intent === 'watch-stop') {
      withdraw(record, true);
      record.phase = 'stopped';
      return 'handled';
    }
    if (intent === 'watch-follow-up') {
      withdraw(record, true);
      record.followUp = true;
    }
    record.started = now();
    record.windowMs = windowMs;
    record.phase = 'active';
    return 'refresh';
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
        if ((action === 'initial' && restarting) || failures > 0) record.readOnly = true;

        if (typeof action !== 'string') {
          const verdict = await executeCommand(record, action, checkpoint);
          if (verdict === 'stale') {
            stale = true;
            return;
          }
          if (verdict === 'handled') return closed ? undefined : record;
        }
        const prior = record.observation;
        record.owner = owner;
        await observe(record, undefined, record.ready?.status === 'pending');
        const permitted = () =>
          !closed &&
          record.phase === 'active' &&
          !held(record) &&
          !monitoring(record) &&
          !settings?.taskHold?.(identity.taskId) &&
          options.taskSetup !== false &&
          !!options.localDelivery?.permitted() &&
          now() < record.started + record.windowMs;
        if (typeof action === 'string' && record.ready?.status !== 'pending')
          await settle(
            record,
            settings?.conversations,
            () => action === 'poll' && permitted(),
            checkpoint,
            () => observe(record),
          );
        if ((settings?.handoff || record.ready?.status === 'pending') && (typeof action === 'string' || record.followUp))
          await handoff(record, settings ?? {}, permitted, checkpoint, ready => observe(record, undefined, ready));
        // Only fresh, complete evidence on explicit resume releases the restart hold.
        if (typeof action !== 'string' && record.phase === 'active') {
          const { head, baseTip } = record.observation;
          if (typeof head === 'string' && typeof baseTip === 'string' && (record.supervisedTip || (prior.head === head && prior.baseTip === baseTip))) {
            record.supervisedTip = digest([head, baseTip]);
            record.readOnly = false;
          }
        }
        return closed ? undefined : record;
      });
      if (!saved) return { ...summary, status: 'held' };
      if (stale) return { status: 'stale' };
      cancel?.();
      if (!closed && saved.owner === owner && saved.phase === 'active') cancel = (settings?.schedule ?? schedule)(poll, Math.max(1, Math.min(intervalMs, saved.started + saved.windowMs - now())));
      failures = 0;
      initialized = true;
      return present(saved);
    } catch {
      retry();
      return { ...summary, status: 'held' };
    }
  }
  // Only retry observation. A failed command may already have checkpointed an effect.
  function retry() {
    cancel?.();
    if (!closed && ++failures <= retryLimit) cancel = (settings?.schedule ?? schedule)(poll, intervalMs);
  }
  function poll() {
    pending ??= (initialized ? update('poll') : initialize())
      .catch(retry)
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
      if (command) return update(command);
      // An explicit read can recover a blocked first checkpoint after scheduled retries end.
      if (!closed && !initialized && failures > retryLimit) await poll();
      const record = await transition(options.directory, identity, async () => undefined).catch(() => undefined);
      if (failures && record?.phase === 'active') return { ...summary, status: 'held', readOnly: true, binding: binding(record) };
      return record ? present(record) : { ...summary, status: 'held' };
    },
  });
  async function initialize() {
    // Publish the durable identity before any remote observation can be interrupted.
    if (needsJournal) {
      const saved = await transition(options.directory, identity, async existing => (existing ? undefined : fresh(identity, now(), windowMs, mode)));
      if (!saved) return;
      needsJournal = false;
    }
    await update('initial');
  }
  void poll();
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
