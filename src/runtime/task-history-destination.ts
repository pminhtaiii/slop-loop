import { constants } from 'node:fs';
import { open, readlink } from 'node:fs/promises';
import { join, toNamespacedPath } from 'node:path';
import type { Checkout } from './project-source.ts';
import { directoryId, ensure } from './task-state.ts';

type Destination = Pick<Checkout, 'root' | 'admin' | 'identity'>;
type ImportHistory = (directory: string) => Promise<void>;

// Hold both names without FILE_SHARE_DELETE. Git can still create objects and update shallow metadata.
async function windowsImport(project: Destination, write: ImportHistory) {
  const { load } = await import('koffi');
  const kernel = load('kernel32.dll');
  const openDirectory = kernel.func('intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void*, uint32_t, uint32_t, void*)');
  const close = kernel.func('int __stdcall CloseHandle(intptr_t)');
  const handles: (number | bigint)[] = [];
  try {
    for (const path of [project.root, project.admin]) {
      // FILE_LIST_DIRECTORY, share read/write, OPEN_EXISTING, backup semantics and no reparse traversal.
      const handle: number | bigint = openDirectory(toNamespacedPath(path), 0x01, 3, null, 3, 0x02200000, null);
      ensure(handle !== -1 && handle !== -1n);
      handles.push(handle);
    }
    ensure([await directoryId(project.root), await directoryId(project.admin)].join(':') === project.identity);
    await write(project.admin);
  } finally {
    for (const handle of handles.reverse()) close(handle);
  }
}

/** Keep the confirmed Git directory bound until the importing subprocess exits. */
export async function withHistoryDestination(project: Destination, write: ImportHistory): Promise<void> {
  ensure(project.admin === join(project.root, '.git'));
  if (process.platform === 'win32') return windowsImport(project, write);
  ensure(process.platform === 'linux');
  const directory = await open(project.admin, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const meta = await directory.stat({ bigint: true });
    const anchor = '/proc/' + process.pid + '/fd/' + directory.fd;
    ensure([await directoryId(project.root), meta.dev, meta.ino, meta.birthtimeNs].join(':') === project.identity);
    ensure((await readlink(anchor)) === project.admin);
    await write(anchor);
  } finally {
    await directory.close();
  }
}
