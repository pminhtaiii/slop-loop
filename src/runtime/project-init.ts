/** Format a newly claimed, empty files-backend repository. All names are created exclusively. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readGit } from './project-source.ts';

export async function initializeEmpty(admin: string): Promise<void> {
  for (const dir of ['objects', 'refs', 'refs/heads', 'refs/tags']) await mkdir(join(admin, dir), { mode: 0o700 });
  const options = { mode: 0o600, flag: 'wx', flush: true };
  const config = '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfilemode = ' + (process.platform !== 'win32') + '\n' + (process.platform === 'win32' ? '\tignorecase = true\n' : '');
  await writeFile(join(admin, 'config'), config, options);
  // Publish HEAD last. Incomplete repositories cannot pass inspection.
  await writeFile(join(admin, 'HEAD'), 'ref: refs/heads/main\n', options);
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
