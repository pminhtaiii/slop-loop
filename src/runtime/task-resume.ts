import { continuation } from './task-parallel-resume.ts';
import { scheduledRun } from './task-schedule.ts';
import { exists } from './task-cleanup.ts';
import { publishRecord, syncDirectory } from './task-durable.ts';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { writeFile, readdir, unlink } from 'node:fs/promises';
import { digest, ensure } from './task-state.ts';
import { inspectHistory, type History } from './task-history.ts';
import { checkedPolicy } from './task-evidence.ts';
import { reproduce } from './task-gates.ts';
import { runAndVerify } from './task-runtime.ts';
import type { TaskContext } from './task-save.ts';
import { workflow, exhausted } from './task-journal.ts';
import { stableInput } from './project-capture.ts';
import type { ProjectOptions } from './project-library.ts';
import { IsolatedChecks } from './task-runner.ts';
import { readRegular } from './project-source.ts';
import { pendingApproval } from './task-commit.ts';

function interrupted(ctx: TaskContext, h: History) {
  return (h.event === 'admitted' || h.event === 'batch') && h.state.next === 'coder' && exists(join(ctx.location.folder, 'schedule.json'));
}

async function hold(ctx: TaskContext, h: History) {
  if (h.progress.paused) return h.state.approval?.status;
  if (h.state.budgets.some(b => b.reserved)) return 'settlement';
  if (exhausted(h.state.budgets)) return 'exhausted';
  const host = ctx.host.verification;
  if (h.event === 'handoff' && !(host instanceof IsolatedChecks)) return 'handoff';
  if (!ctx.host.released || !ctx.host.resume) return 'permission';
  const files = await readdir(ctx.location.folder);
  if (files.some(n => ['review.json', 'decision.claim', 'decision.json', 'verified.intent.json', 'verified.json', 'resume-' + h.operationId + '.json'].includes(n))) return 'claimed';
  if (host instanceof IsolatedChecks) {
    if (h.state.next !== 'checks' || files.includes('checks-started')) return 'verification';
    if (h.event === 'handoff') {
      const ready = await readRegular(ctx.location.folder, h.progress.sequence + '.checks-ready', 64);
      if (ready?.toString() !== h.operationId) return 'handoff';
    } else if (h.event !== 'batch') return 'verification';
  }
  if (h.verification !== Boolean(host) || h.verification !== files.includes('reproduction.json')) return 'verification';
  if (host) {
    if (h.event === 'verification' || h.event === 'retry') return 'verification';
    await reproduce(ctx, host, checkedPolicy(host), h.progress, false, h);
  }
  return undefined;
}

function revision(h: History) {
  return digest([h.verification, h.operationId, h.progress.sequence, h.progress.tree, h.state, h.scope]);
}

interface Recovery {
  readonly status: 'held' | 'recovered';
  readonly reason: string | undefined;
  readonly revision: string;
  readonly taskId: string;
  readonly sequence: number;
  readonly next: string;
  readonly budgets: History['state']['budgets'];
  readonly diverged?: boolean;
  readonly verification?: Awaited<ReturnType<typeof pendingApproval>>;
}
/** Thread inspection reads only the saved task. Classic Studio also compares current developer files. */
export async function recover(ctx: TaskContext, compareCheckout?: ProjectOptions): Promise<Recovery> {
  const { history: h, acknowledge } = await inspectHistory(ctx);
  if (interrupted(ctx, h)) {
    const { state } = await continuation(ctx, h);
    ensure(!exists(join(ctx.location.folder, 'continue-' + state.revision + '.json')));
    return { status: 'recovered', reason: undefined, revision: state.revision, taskId: ctx.location.taskId, sequence: h.progress.sequence, next: h.state.next, budgets: h.state.budgets };
  }
  if (compareCheckout) await acknowledge?.();
  const reason = await hold(ctx, h);
  const current = compareCheckout && (await stableInput(ctx.project, ctx.current, compareCheckout, ctx.setup.intent.start ? 'survey' : 'capture'));
  return {
    status: reason ? 'held' : 'recovered',
    reason,
    revision: revision(h),
    taskId: ctx.location.taskId,
    sequence: h.progress.sequence,
    next: h.state.next,
    budgets: h.state.budgets,
    ...(!compareCheckout && reason && { verification: await pendingApproval(ctx, h) }),
    ...(compareCheckout && { diverged: digest(current) !== (ctx.setup.intent.start?.checkout ?? digest(ctx.setup.intent.input)) }),
  };
}
export async function resume(ctx: TaskContext, requested: string): Promise<Awaited<ReturnType<typeof runAndVerify>> | { status: 'held'; reason: 'permission' }> {
  const { history: h } = await inspectHistory(ctx);
  if (interrupted(ctx, h)) {
    const { state, plan } = await continuation(ctx, h);
    ensure(state.revision === requested);
    const claim = 'continue-' + requested + '.json';
    await publishRecord(ctx.location.folder, claim, JSON.stringify({ requested }));
    const run = await ctx.host.admit(ctx.location.taskId, ctx.project.id, plan.approved);
    // Only an explicit refusal guarantees no effects. An exception retains the claim.
    if (run === undefined) {
      ensure((await readRegular(ctx.location.folder, claim))?.toString() === JSON.stringify({ requested }));
      await unlink(join(ctx.location.folder, claim));
      await syncDirectory(ctx.location.folder);
      return { status: 'held', reason: 'permission' };
    }
    ensure(run.authorize('resume', {}) && digest(run.scope) === digest(h.scope) && !run.state().budgets.some(b => b.reserved));
    if (h.event === 'batch') ensure(isDeepStrictEqual(workflow(run.state()), h.state));
    const { history: fresh, acknowledge } = await inspectHistory(ctx);
    ensure(revision(fresh) === revision(h) && ctx.host.released && (await ctx.current()));
    await acknowledge?.();
    return runAndVerify(ctx, scheduledRun(ctx, h.progress, run, plan, state), h.progress);
  }
  ensure(revision(h) === requested && !(await hold(ctx, h)));
  const { taskId, folder } = ctx.location;
  const run = await ctx.host.resume?.({ taskId, projectId: ctx.project.id, tree: h.progress.tree, operationId: h.operationId, state: structuredClone(h.state) });
  ensure(run && ctx.host.released === true);
  if (!isDeepStrictEqual(workflow(run.state()), h.state) || digest(run.scope) !== digest(h.scope) || run.authorize('resume', {}) !== true) return { status: 'held', reason: 'permission' };
  const { history: fresh, acknowledge } = await inspectHistory(ctx);
  ensure(revision(fresh) === requested && !(await hold(ctx, fresh)));
  await acknowledge?.();
  await writeFile(join(folder, 'resume-' + h.operationId + '.json'), requested, { flag: 'wx', flush: true, mode: 0o600 });
  return runAndVerify(ctx, run, h.progress);
}
