/** Format a newly claimed, empty files-backend repository. All names are created exclusively. */
import { mkdir, opendir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { directoryId, ensure } from './task-state.ts';
import { readGit, readRegular } from './project-source.ts';

const config = '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfilemode = ' + (process.platform !== 'win32') + '\n' + (process.platform === 'win32' ? '\tignorecase = true\n' : '');
const layout = new Map<string, string | undefined>([
  ['objects', undefined],
  ['refs', undefined],
  ['refs/heads', undefined],
  ['refs/tags', undefined],
  ['config', config],
  ['HEAD', 'ref: refs/heads/main\n'],
]);

/** Accept only a prefix of the exclusive writes, with no unexpected descendants. */
export async function setupPrefix(admin: string): Promise<number> {
  const entries = new Set<string>();
  const parents = [''];
  for (const parent of parents) {
    for await (const entry of await opendir(join(admin, parent))) {
      const path = parent ? parent + '/' + entry.name : entry.name;
      ensure(layout.has(path));
      const data = layout.get(path);
      if (data === undefined) {
        await directoryId(join(admin, path), true);
        parents.push(path);
      } else ensure((await readRegular(admin, path, 1024))?.equals(Buffer.from(data)));
      entries.add(path);
    }
  }
  for (const name of [...layout.keys()].slice(0, entries.size)) ensure(entries.has(name));
  return entries.size;
}

export async function initializeEmpty(admin: string, completed = 0): Promise<void> {
  for (const [name, data] of [...layout].slice(completed)) {
    if (data === undefined) await mkdir(join(admin, name), { mode: 0o700 });
    else await writeFile(join(admin, name), data, { mode: 0o600, flag: 'wx', flush: true });
  }
}

/** Apply Git's native ignore rules without initializing anything in the selected directory. */
export async function untrackedBeforeSetup(root: string): Promise<Buffer> {
  const scratch = await mkdtemp(join(tmpdir(), 'studio-enumerate-'));
  try {
    await initializeEmpty(scratch);
    return await readGit(root, ['ls-files', '--others', '--exclude-standard', '-z'], undefined, scratch);
  } finally {
    await rm(scratch, { recursive: true });
  }
}
