/** Studio writes only to an owned, local files-backend Git repository.
 * Reject indirection and executable configuration before issuing any write. */
import { lstatSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { readdir } from 'node:fs/promises';
import { readGit, readRegular, type Checkout } from './project-source.ts';
import { directoryId, ensure } from './task-state.ts';

function present(path: string) {
  return !!lstatSync(path, { throwIfNoEntry: false });
}

async function commonDirectory(project: Checkout) {
  const marker = join(project.root, '.git');
  if (marker === project.admin) {
    ensure(!present(join(marker, 'commondir')));
    return marker;
  }
  const common = dirname(dirname(project.admin));
  ensure(dirname(project.admin) === join(common, 'worktrees') && (await readRegular(project.admin, 'commondir', 1024))?.toString().trim().replaceAll('\\', '/') === '../..');
  await directoryId(common);
  return common;
}

const safeConfig =
  /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|longpaths|autocrlf|eol|safecrlf|precomposeunicode|protecthfs|protectntfs)|extensions\.objectformat|user\.(?:name|email)|remote\..+\.(?:url|fetch|pushurl)|branch\..+\.(?:remote|merge|rebase|gh-merge-base|vscode-merge-base))$/iu;

export async function shallowRepository(project: Checkout): Promise<boolean> {
  return present(join(await commonDirectory(project), 'shallow'));
}

export async function admitRepository(project: Checkout): Promise<string> {
  const common = await inspectRepository(project);
  ensure(!present(join(common, 'shallow')));
  return common;
}

/** Check Git metadata for history inspection only. Workspace writes still require admitRepository. */
export async function inspectRepository(project: Checkout): Promise<string> {
  const { root, admin } = project;
  await directoryId(root);
  await directoryId(admin);
  const common = await commonDirectory(project);
  for (const name of ['MERGE_HEAD', 'REBASE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'index.lock', 'config.worktree']) ensure(!present(join(admin, name)));
  for (const name of [
    'objects',
    'refs',
    'refs/studio',
    'refs/heads',
    'refs/heads/studio',
    'logs/refs/heads',
    'logs/refs/heads/studio',
    'worktrees',
    'logs',
    'logs/refs',
    'logs/refs/studio',
    'objects/info',
    'objects/pack',
  ]) {
    const path = join(common, name);
    if (present(path)) await directoryId(path);
  }
  for (const name of ['objects/info/alternates', 'objects/info/http-alternates', 'info/grafts', 'config.worktree', 'config.lock']) ensure(!present(join(common, name)));
  for (const item of await readdir(join(common, 'objects'), { withFileTypes: true })) ensure(item.isDirectory() && /^(?:[a-f0-9]{2}|info|pack)$/u.test(item.name));
  if (present(join(common, 'packed-refs'))) ensure(await readRegular(common, 'packed-refs', 8 * 1024 * 1024));
  ensure(await readRegular(common, 'config'));
  const keys = (await readGit(root, ['config', '--local', '--no-includes', '--name-only', '-z', '--list'])).toString().split('\0');
  ensure(keys.every(key => !key || safeConfig.test(key)));
  return common;
}

export async function vacantTask(common: string, taskId: string, workspace: string): Promise<void> {
  for (const dir of ['refs', 'logs/refs']) ensure(!present(join(common, dir, 'studio', taskId)));
  ensure(!(await readdir(workspace)).length);
}

/** Verify both directions of the worktree association before reading its index or trusting recovery. */
export async function worktreeIdentity(common: string, workspace: string, commit: string): Promise<string> {
  const marker = join(workspace, '.git');
  const pointer = (await readRegular(workspace, '.git', 4096))?.toString().trim();
  ensure(pointer?.startsWith('gitdir: ') && pointer);
  const admin = resolve(workspace, pointer.slice(8));
  ensure(dirname(admin) === join(common, 'worktrees'));
  const id = await directoryId(admin);
  const back = (await readRegular(admin, 'gitdir', 4096))?.toString().trim();
  ensure(back && resolve(admin, back) === marker);
  const relative = (await readRegular(admin, 'commondir', 1024))?.toString().trim();
  ensure(relative && resolve(admin, relative) === common);
  ensure((await readRegular(admin, 'HEAD', 128))?.toString().trim() === commit);
  ensure(!present(join(admin, 'config.worktree')));
  return id;
}
