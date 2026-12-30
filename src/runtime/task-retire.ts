/** Only called with the exclusive task lock. Immutable journals and approvals
 * outlive scratch files. Delivery and discard never share approval authority. */
import { readDecision } from './task-decision.ts';
import { journal, pending, summary, type Retirement } from './task-summary.ts';
import { join } from 'node:path';
import type { Project } from './project-library.ts';
import type { TaskHost } from './task-host.ts';
import { restoreTask, type TaskPipeline } from './task-instruction.ts';
import type { TaskContext } from './task-save.ts';
import { readRegular } from './project-source.ts';
import { admitRepository } from './task-admission.ts';
import { changedFiles } from './task-files.ts';
import { reconcile } from './task-workspace.ts';
import { digest, directoryId, ensure, loadSetup, type TaskLocation } from './task-state.ts';
import { readHistory } from './task-history.ts';
import { readVerified } from './task-commit.ts';
import { adminName, exists, deletions, removeRefs, type Refs } from './task-cleanup.ts';
import { inventory, finishRemoval } from './task-retirement.ts';
import { confirmed, type RetirementHost } from './task-delivery.ts';
import { assignmentRetirement } from './task-assignment-receipt.ts';

interface Context {
  readonly localRetirement?: RetirementHost;
  readonly checkpoint?: () => void;
  readonly location: TaskLocation;
  readonly project: Project;
  readonly host: TaskHost | undefined;
  readonly pipeline?: TaskPipeline;
  current(): Promise<Project | undefined>;
}

async function inspect(ctx: Context) {
  const { location, project } = ctx;
  const { folder, workspace } = location;
  const setup = await loadSetup(location, project);
  const common = await admitRepository(project);
  ensure(await readRegular(folder, 'ready.json'));
  await reconcile(location, common, setup, 0);
  const refs: Refs = { baseline: setup.intent.commit };
  const active = exists(join(folder, 'run.json'));
  // Restore only the inspection context. Delivery still requires the separately configured retirement owner.
  let host = active && ctx.pipeline ? restoreTask(ctx.pipeline, location, project.id, setup) : ctx.host;
  if (active && !ctx.pipeline && !host) {
    // Only this retirement route can inspect a disabled live run. Keep all execution and delivery capabilities absent.
    const { taskId, owner } = location;
    const { binding, tree } = setup.intent;
    const marker = await readRegular(folder, 'live-owner.json', 4096);
    ensure(marker?.toString() === JSON.stringify({ taskId, owner, projectId: project.id, tree, binding }));
    ensure(!exists(join(folder, 'verified.json')));
    host = {
      released: false,
      async admit() {
        return undefined;
      },
    };
  }
  ensure(!active || host);
  const context = active && host ? { ...ctx, host, setup } : undefined;
  const h = context ? await readHistory(context) : undefined;
  if (h) refs.checkpoint = h.progress.commit;
  const hasVerified = exists(join(folder, 'verified.json'));
  ensure(hasVerified || !exists(join(folder, 'verified.intent.json')));
  ensure(!hasVerified || context);
  const verified = context && hasVerified ? await readVerified(context) : undefined;
  if (verified) refs.feature = verified.commit;
  const input = h?.progress.input ?? setup.intent.input;
  const admin = await adminName(common, location, setup);
  const approval = await readDecision(folder, location.owner);
  const assignments = await assignmentRetirement(location, common, setup.intent.binding, project);
  const revision = digest([setup.intent.binding, h?.operationId, verified?.receipt, approval, admin, refs, ...(assignments ? [assignments.binding] : [])]);
  return { admin, common, revision, verified, refs, setup, input, workspace, assignments, assignmentPolicy: host?.assignment };
}

function allowed(ctx: Context, plan: Retirement) {
  const policy = ctx.localRetirement ?? ctx.host?.retirement;
  ensure(plan.managed === !!policy);
  ensure(policy ? policy.released === true || policy.approved?.(ctx.location.taskId, plan.revision) === true : !plan.delivery);
}

async function prepare(ctx: Context, key: string, prior: Retirement | undefined, discard: string | undefined) {
  const { location, project, host } = ctx;
  const { taskId, folder, workspace } = location;
  const { revision, verified, refs, setup, input, common, admin, assignments, assignmentPolicy } = await inspect(ctx);
  if (discard !== undefined) ensure(discard === revision);
  const owner = ctx.localRetirement ?? host?.retirement;
  const delivery = prior ? prior.delivery : discard === undefined && verified && owner ? await confirmed(owner, taskId, verified.commit) : undefined;
  if (!prior && discard === undefined && !delivery) return { status: 'active' as const, revision };
  const verification = verified ? { commit: verified.commit, passed: verified.review.passed, failed: verified.review.failed, unrelated: verified.review.unrelated } : null;
  ensure(!assignments || assignmentPolicy?.permitted() === true);
  let plan: Retirement = { revision, admin, refs, delivery: delivery ?? null, verification, managed: !!owner, ...(assignments ? { assignments: assignments.binding } : {}) };
  if (prior) ensure(digest(prior) === digest(plan));
  allowed(ctx, plan);
  await deletions(common, taskId, refs, false);
  ensure((await ctx.current()) && (await directoryId(folder, true)) === setup.intent.folderId);
  ensure((await admitRepository(project)) === common);
  const entries = await inventory(workspace, common, admin);
  await reconcile(location, common, setup, 0);
  ensure((await adminName(common, location, setup)) === admin);
  ensure((await changedFiles(workspace, input)) === 0);
  if (!prior) {
    plan = { ...plan, inventory: entries.map(entry => entry.fingerprint) };
    await journal(folder, key, plan);
    ctx.checkpoint?.();
  }
  // The journal write can yield to an external writer. Verify the inventory again
  // and remove entries individually so a newly created file always survives.
  ensure((await ctx.current()) && (await directoryId(folder, true)) === setup.intent.folderId);
  ensure((await admitRepository(project)) === common);
  allowed(ctx, plan);
  await deletions(common, taskId, refs, false);
  if (assignments)
    await assignments.remove(() => {
      allowed(ctx, plan);
      ensure(assignmentPolicy?.permitted() === true);
    });
  await finishRemoval(
    workspace,
    common,
    admin,
    entries.map(entry => entry.fingerprint),
  );
  return { status: 'removed' as const, plan };
}

export async function retire(ctx: Context, discard?: string): Promise<Record<string, unknown>> {
  const { location, project } = ctx;
  const { taskId, folder, owner, workspace } = location;
  const folderId = await directoryId(folder, true);
  const key = digest([owner, folderId, taskId, project.identity, project.root]);
  const prior = await pending(folder, key);
  if (prior) {
    const result = await summary(folder, key, taskId, prior);
    if (result) return result;
  } else ensure(!exists(join(folder, 'retired.json')));
  if (exists(join(folder, 'delivery.json'))) ensure(ctx.localRetirement);
  let plan = prior;
  if (exists(workspace) && !prior?.inventory) {
    const result = await prepare(ctx, key, prior, discard);
    if (result.status === 'active') return result;
    plan = result.plan;
  }
  ensure(plan && (discard === undefined || discard === plan.revision));
  const common = await admitRepository(project);
  // The journal binds the confirmed receipt to this candidate and destination
  // before removal. Finalization still needs permission, not another network read.
  if (plan.delivery) ensure(plan.verification);
  allowed(ctx, plan);
  ensure((await ctx.current()) && (await directoryId(folder, true)) === folderId);
  ensure((await admitRepository(project)) === common);
  if (plan.assignments) {
    if (prior?.inventory && !exists(join(folder, 'assignments-retired.json'))) {
      await deletions(common, taskId, plan.refs, false);
      const setup = await loadSetup(location, project);
      const host = ctx.pipeline ? restoreTask(ctx.pipeline, location, project.id, setup) : ctx.host;
      const assignments = await assignmentRetirement(location, common, setup.intent.binding, project, true);
      ensure(assignments && assignments.binding === plan.assignments && (await ctx.current()));
      await assignments.remove(() => {
        allowed(ctx, prior);
        ensure(host?.assignment?.permitted() === true);
      });
    }
    ensure((await readRegular(folder, 'assignments-retired.json'))?.toString() === JSON.stringify({ binding: plan.assignments }));
  }
  if (prior?.inventory && (exists(workspace) || exists(join(common, 'worktrees', plan.admin)))) {
    await deletions(common, taskId, plan.refs, false);
    await finishRemoval(workspace, common, plan.admin, prior.inventory);
  }
  ensure(!exists(workspace) && !exists(join(common, 'worktrees', plan.admin)));
  const commands = await deletions(common, taskId, plan.refs, true);
  if (ctx.localRetirement) {
    ensure(await ctx.current());
    allowed(ctx, plan);
  }
  await removeRefs(project, commands);
  const result = await summary(folder, key, taskId, plan, true);
  ensure(result);
  return result;
}

/** Never turn a successfully committed repair into a failed repair if its delivery record is uncertain. */
export async function afterCommit<T extends { status: string }>(ctx: TaskContext, result: T): Promise<T> {
  if (result.status !== 'committed' || !ctx.host.retirement || ctx.setup.intent.start) return result;
  const retirement = await retire(ctx).catch(() => ({ status: 'held' }));
  return { ...result, retirement };
}
