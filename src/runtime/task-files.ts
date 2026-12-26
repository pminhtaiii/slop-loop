/** Only host-owned files are materialized. A runner receives savedFiles(input), never a checkout path. */
import { readdir, mkdir, writeFile, lstat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { savedFiles, type ProjectSnapshot } from './project-snapshot.ts';
import { readRegular } from './project-source.ts';
import { directoryId, ensure } from './task-state.ts';

export async function populate(workspace: string, input: ProjectSnapshot): Promise<void> {
  for (const [path, text] of Object.entries(savedFiles(input))) {
    const dest = join(workspace, path);
    await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
    await directoryId(dirname(dest), true);
    const mode = input.modes?.working[path] ?? input.modes?.untracked[path];
    await writeFile(dest, text, { flag: 'wx', mode: mode === '100755' ? 0o700 : 0o600, flush: true });
  }
}

/** Compare the worktree itself, including untracked paths. Git status could invoke repository filters. */
export async function changedFiles(workspace: string, input: ProjectSnapshot): Promise<number> {
  const expected = new Map(Object.entries(savedFiles(input)));
  const queue = [''];
  let changed = 0,
    budget = 20000;
  for (const dir of queue) {
    const full = join(workspace, dir);
    await directoryId(full, true);
    for (const child of await readdir(full, { withFileTypes: true })) {
      ensure(--budget >= 0);
      const path = dir ? dir + '/' + child.name : child.name;
      if (path === '.git') continue;
      if (child.isDirectory()) {
        queue.push(path);
        continue;
      }
      ensure(child.isFile());
      const bytes = await readRegular(workspace, path);
      ensure(bytes);
      const prior = expected.get(path);
      const executable = process.platform !== 'win32' && !!((await lstat(join(workspace, path))).mode & 0o100);
      const mode = input.modes?.working[path] ?? input.modes?.untracked[path];
      if (prior === undefined || !bytes.equals(Buffer.from(prior)) || (process.platform !== 'win32' && executable !== (mode === '100755'))) changed++;
      expected.delete(path);
    }
  }
  return changed + expected.size;
}
