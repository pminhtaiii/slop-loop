/** The runtime serializes boundary requests. A failed save poisons this session even if the owner catches its rejection. */
import { savedFiles } from './project-snapshot.ts';
import type { TaskRun, TaskEvents, Boundary, Delta } from './task-host.ts';
import { save, type TaskContext, type Progress } from './task-save.ts';
import { ensure } from './task-state.ts';
import { candidate } from './task-delta.ts';

export async function execute(ctx: TaskContext, run: TaskRun, start: Progress): Promise<Progress> {
  const interval = ctx.host.maxDirtyMs ?? 30000;
  ensure(Number.isSafeInteger(interval) && interval > 0 && interval <= 2147483647);
  let progress = start;
  let pending: Delta = {};
  let cancel: (() => void) | undefined;
  let tail = Promise.resolve(),
    closed = false,
    stopped = false,
    paused = false;
  function enqueue(action: () => Promise<void>) {
    const next = tail.then(async () => {
      ensure(!stopped && !paused);
      await action();
    });
    tail = next.catch(() => {
      stopped = true;
    });
    return next;
  }
  function flush(event: Boundary, delta: Delta = {}) {
    const batch = structuredClone(delta);
    return enqueue(async () => {
      cancel?.();
      cancel = undefined;
      progress = await save(ctx, run, progress, event, { ...pending, ...batch });
      paused = progress.paused === true;
      pending = {};
    });
  }
  function schedule() {
    const onTimer = async () => {
      if (!closed && cancel) await flush('interval');
    };
    if (ctx.host.schedule) return ctx.host.schedule(interval, onTimer);
    const handle = setTimeout(() => {
      void onTimer().catch(() => {
        stopped = true;
      });
    }, interval);
    return () => clearTimeout(handle);
  }
  const events: TaskEvents = {
    stage(delta) {
      ensure(!closed);
      const copy = structuredClone(delta);
      return enqueue(async () => {
        const next = { ...pending, ...copy };
        candidate(progress.input, run.scope, next);
        ensure(ctx.host.released === true && run.authorize('batch', next) === true);
        pending = next;
        cancel ??= schedule();
      });
    },
    batch(delta) {
      ensure(!closed);
      return flush('batch', delta);
    },
    before(action) {
      ensure(!closed && ['destructive', 'retry', 'approval', 'handoff'].includes(action));
      return flush(action);
    },
    verified() {
      ensure(!closed);
      return flush('verification');
    },
    requestCheckpoint() {
      ensure(!closed);
      return flush('requested');
    },
  };
  try {
    await run.run({ files: savedFiles(start.input), events });
    closed = true;
    await tail;
    ensure(!stopped);
    if (!paused) await flush('handoff');
    return progress;
  } finally {
    closed = true;
    await tail;
    cancel?.();
  }
}
