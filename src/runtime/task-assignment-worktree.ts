/** Git operations for a detached, private assignment checkout under the task lock. */
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { directoryId, ensure, digest } from './task-state.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { Delta } from './task-host.ts';
import { admitRepository, worktreeIdentity } from './task-admission.ts';
import { checkedAdmin, exists } from './task-cleanup.ts';
import { changedFiles, populate } from './task-files.ts';
import { applyDelta, candidate } from './task-delta.ts';
import { publishRecord } from './task-durable.ts';
import { baseline, indexBaseline, writeObjects } from './task-git.ts';
import { directRef } from './task-refs.ts';
import { readRegular, readGit } from './project-source.ts';
import { inventory } from './task-retirement.ts';

interface Names {
  readonly name: string;
  readonly workspace: string;
  readonly ref: string;
}
export function assignmentNames(folder: string, taskId: string, key: string): Names {
  ensure(/^[a-f0-9]{64}$/u.test(key));
  // Keep Git's linked checkout path short on Windows. The exclusive intent
  // detects collisions and the registration always carries the full digest.
  const name = 'a-' + key.slice(0, 10);
  return { name, workspace: join(folder, name), ref: 'refs/studio/' + taskId + '/assignment-' + key.slice(0, 16) };
}
async function checkPermission(ctx: TaskContext) {
  ensure(await ctx.current());
  ensure(ctx.host.released === true && ctx.host.assignment?.permitted() === true);
}
async function checkBase(ctx: TaskContext, base: Progress, common: string, tip: Progress = base) {
  const { intent } = ctx.setup;
  ensure((await directoryId(ctx.location.folder, true)) === intent.folderId);
  ensure((await admitRepository(ctx.project)) === common);
  ensure((await directRef(common, 'refs/studio/' + intent.taskId + '/checkpoint')) === tip.commit);
  if (base.commit !== tip.commit) await readGit(ctx.project.root, ['merge-base', '--is-ancestor', base.commit, tip.commit]);
  if (intent.start) ensure((await directRef(common, intent.start.branch)) === intent.input.head);
  ensure((await readGit(ctx.project.root, ['rev-parse', '--verify', base.commit + '^{tree}'])).toString().trim() === base.tree);
  await checkPermission(ctx);
}

export interface Checkout extends Names {
  readonly tip: () => Progress;
  readonly common: string;
  readonly input: ReturnType<typeof baseline>;
  readonly registration: Readonly<Record<'taskId' | 'run' | 'capture' | 'id' | 'revision' | 'base' | 'tree' | 'key' | 'workspaceId' | 'admin' | 'adminId', string>>;
}
export async function createCheckout(ctx: TaskContext, base: Progress, id: string, revision: string, tip: () => Progress = () => base): Promise<Checkout> {
  const { folder, taskId } = ctx.location;
  const capture = ctx.setup.intent.binding;
  const run = await readRegular(folder, 'run.json');
  ensure(run);
  const identity = { taskId, run: digest(run.toString()), capture, id, revision, base: base.commit, tree: base.tree };
  const key = digest(identity);
  const { workspace, name, ref } = assignmentNames(folder, taskId, key);
  const common = await admitRepository(ctx.project);
  await checkBase(ctx, base, common);
  ensure(!exists(workspace) && !exists(join(common, 'logs', ref)) && (await directRef(common, ref)) === undefined);
  await publishRecord(folder, name + '.intent.json', JSON.stringify(identity));
  await mkdir(workspace, { mode: 0o700 });
  const workspaceId = await directoryId(workspace, true);
  await checkPermission(ctx);
  await readGit(ctx.project.root, ['worktree', 'add', '--detach', '--no-checkout', workspace, base.commit]);
  const adminId = await worktreeIdentity(common, workspace, base.commit);
  ensure((await directoryId(workspace, true)) === workspaceId);
  await populate(workspace, base.input);
  const input = baseline(base.input, key);
  ensure(input.treeId === base.tree);
  await indexBaseline(workspace, { ...input, commit: base.commit });
  const admin = await checkedAdmin(common, workspace, base.commit, input.entries, name);
  ensure((await changedFiles(workspace, base.input)) === 0);
  const registration = { ...identity, key, workspaceId, admin, adminId };
  await checkPermission(ctx);
  await publishRecord(folder, name + '.registered.json', JSON.stringify(registration));
  return { common, registration, workspace, name, ref, input, tip };
}

export async function checkWriter(ctx: TaskContext, base: Progress, lease: Checkout): Promise<void> {
  const { workspace, name, ref, common, registration } = lease;
  const { workspaceId, admin, adminId } = registration;
  await checkBase(ctx, base, common, lease.tip());
  ensure((await readRegular(ctx.location.folder, name + '.registered.json'))?.toString() === JSON.stringify(registration));
  ensure((await directoryId(workspace, true)) === workspaceId && (await worktreeIdentity(common, workspace, base.commit)) === adminId);
  ensure((await checkedAdmin(common, workspace, base.commit, lease.input.entries, name)) === admin);
  ensure(!exists(join(common, 'logs', ref)) && (await directRef(common, ref)) === undefined);
}

export async function submit(ctx: TaskContext, base: Progress, lease: Checkout, paths: readonly string[], delta: Delta, revision: string): Promise<{ receipt: string; verify(): Promise<void> }> {
  const { workspace, name, ref, common, registration } = lease;
  const { folder } = ctx.location;
  const { admin } = registration;
  const input = candidate(base.input, paths, delta);
  const plan = baseline(input, revision, base.commit);
  ensure(plan.treeId !== base.tree);
  await checkWriter(ctx, base, lease);
  ensure((await changedFiles(workspace, base.input)) === 0);
  const binding = { key: registration.key, revision, paths, delta: digest(delta), tree: plan.treeId, commit: plan.commit };
  await publishRecord(folder, name + '.submission.json', JSON.stringify(binding));
  await applyDelta(workspace, base.input, delta);
  await checkWriter(ctx, base, lease);
  ensure((await changedFiles(workspace, input)) === 0);
  await writeObjects(ctx.project.root, plan);
  await checkPermission(ctx);
  await indexBaseline(workspace, plan);
  await readGit(workspace, ['update-ref', '--no-deref', 'HEAD', plan.commit, base.commit]);
  ensure((await checkedAdmin(common, workspace, plan.commit, plan.entries, name)) === admin);
  ensure((await changedFiles(workspace, input)) === 0);
  await checkPermission(ctx);
  await readGit(ctx.project.root, ['-c', 'core.logAllRefUpdates=false', 'update-ref', '--no-deref', ref, plan.commit, '0'.repeat(base.commit.length)]);
  ensure((await directRef(common, ref)) === plan.commit);
  const bytes = await readGit(workspace, ['cat-file', 'commit', plan.commit]);
  ensure(plan.objects.get(plan.commit)?.data.equals(bytes));
  const fingerprint = digest((await inventory(workspace, common, admin)).map(item => item.fingerprint).sort());
  const record = { binding, fingerprint, receipt: digest([registration, binding, fingerprint]) };
  await publishRecord(folder, name + '.complete.json', JSON.stringify(record));
  return {
    receipt: record.receipt,
    async verify() {
      await checkBase(ctx, base, common, lease.tip());
      for (const [suffix, value] of Object.entries({ registered: registration, submission: binding, complete: record })) {
        ensure((await readRegular(folder, name + '.' + suffix + '.json'))?.toString() === JSON.stringify(value));
      }
      ensure((await directRef(common, ref)) === binding.commit);
      ensure((await checkedAdmin(common, workspace, plan.commit, plan.entries, name)) === admin);
      ensure((await directoryId(workspace, true)) === registration.workspaceId);
      ensure(digest((await inventory(workspace, common, admin)).map(item => item.fingerprint).sort()) === fingerprint);
      ensure((await readGit(workspace, ['cat-file', 'commit', binding.commit])).equals(bytes));
      ensure((await readGit(workspace, ['rev-parse', '--verify', binding.commit + '^{tree}'])).toString().trim() === binding.tree);
    },
  };
}
