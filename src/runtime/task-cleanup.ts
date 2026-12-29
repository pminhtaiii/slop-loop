/** All removal names come from the admitted task location. A transaction
 * deletes only the task's own refs and only at their expected targets. */
import { directRef } from './task-refs.ts';
import { lstatSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve, basename, dirname } from 'node:path';
import { readGit, readRegular } from './project-source.ts';
import { directoryId, ensure, type TaskLocation, type Setup } from './task-state.ts';
import { worktreeIdentity } from './task-admission.ts';
import type { Project } from './project-library.ts';

export interface Refs {
  baseline: string;
  checkpoint?: string;
  feature?: string;
}
export function exists(path: string): boolean {
  return !!lstatSync(path, { throwIfNoEntry: false });
}

export async function adminName(common: string, location: TaskLocation, setup: Setup): Promise<string> {
  return checkedAdmin(common, location.workspace, setup.intent.commit, setup.plan.entries, 'work');
}
export async function checkedAdmin(common: string, workspace: string, commit: string, expected: ReadonlyMap<string, string>, name: string): Promise<string> {
  const pointer = (await readRegular(workspace, '.git', 4096))?.toString().trim();
  ensure(pointer?.startsWith('gitdir: ') && pointer);
  const admin = resolve(workspace, pointer.slice(8));
  ensure(dirname(admin) === join(common, 'worktrees') && basename(admin).startsWith(name) && /^\d*$/u.test(basename(admin).slice(name.length)));
  await worktreeIdentity(common, workspace, commit);
  // Git resolves removal by path. A second registration could redirect removal to foreign metadata.
  const registrations = (await readGit(workspace, ['worktree', 'list', '--porcelain', '-z'])).toString().split('\0');
  const canonical = (path: string) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));
  ensure(registrations.filter(line => line.startsWith('worktree ') && canonical(line.slice(9)) === canonical(workspace)).length === 1);
  for (const name of await readdir(admin)) {
    if (name === 'logs' || name === 'refs') {
      const sub = join(admin, name);
      await directoryId(sub);
      for (const item of await readdir(sub)) ensure(name === 'logs' && item === 'HEAD' && (await readRegular(sub, item)));
    } else ensure(['HEAD', 'gitdir', 'commondir', 'index'].includes(name) && (await readRegular(admin, name, 8 * 1024 * 1024)));
  }
  // The detached index still describes the original saved baseline, even after private checkpoints.
  ensure(await readRegular(admin, 'index', 8 * 1024 * 1024));
  const entries = new Map(expected);
  for (const row of (await readGit(workspace, ['ls-files', '--stage', '-z'])).toString().split('\0')) {
    if (!row) continue;
    const [mode, path] = row.split('\t');
    ensure(path && entries.get(path) === mode && entries.delete(path));
  }
  ensure(!entries.size);
  return basename(admin);
}

export async function deletions(common: string, taskId: string, refs: Refs, allowGone: boolean): Promise<string[]> {
  const prefix = 'refs/studio/' + taskId;
  const commands: string[] = [];
  for (const dir of [prefix, 'logs/' + prefix]) if (exists(join(common, dir))) await directoryId(join(common, dir));
  for (const [name, id] of Object.entries(refs)) {
    ensure(['baseline', 'checkpoint', 'feature'].includes(name) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(id));
    const ref = prefix + '/' + name;
    const log = join(common, 'logs', ref);
    if (exists(log)) ensure(await readRegular(common, 'logs/' + ref, 8 * 1024 * 1024));
    const current = await directRef(common, ref);
    if (current) ensure(current === id);
    else {
      ensure(allowGone);
      continue;
    }
    commands.push('delete ' + ref + ' ' + id);
  }
  ensure(commands.length === Object.keys(refs).length || !commands.length);
  return commands;
}

export async function removeRefs(project: Project, commands: string[]): Promise<void> {
  if (commands.length) await readGit(project.root, ['update-ref', '--stdin', '--no-deref'], commands.join('\n') + '\n');
}
