import { isObj } from './workspace-ui-repair-request.ts';
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { rmdir, writeFile, rename, unlink, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { savedMode, savedFiles, type ProjectSnapshot } from './project-snapshot.ts';
import type { Delta } from './task-host.ts';
import { containsCredential, eligiblePath, readRegular } from './project-source.ts';
import { directoryId, ensure } from './task-state.ts';
export function candidate(previous: ProjectSnapshot, scope: readonly string[], delta: Delta): ProjectSnapshot {
  ensure(isObj(delta) && Array.isArray(scope) && scope.length <= 256 && new Set(scope).size === scope.length);
  for (const path of scope) ensure(typeof path === 'string' && path.length <= 1024 && eligiblePath(path) && !containsCredential(path));
  const files = new Map(Object.entries(savedFiles(previous)));
  const modes = new Map(Object.entries({ ...previous.modes?.working, ...previous.modes?.untracked }));
  for (const [path, text] of Object.entries(delta)) {
    ensure(eligiblePath(path) && scope.includes(path));
    if (text === null) {
      ensure(files.delete(path));
      modes.delete(path);
    } else {
      ensure(typeof text === 'string' && Buffer.byteLength(text) <= 524288 && !containsCredential(text) && !text.includes('\0') && Buffer.from(text).toString() === text);
      files.set(path, text);
      if (!modes.has(path)) modes.set(path, '100644');
    }
  }
  let remaining = 8 * 1024 * 1024;
  for (const text of files.values()) ensure((remaining -= Buffer.byteLength(text)) >= 0);
  const modeMap = Object.fromEntries(modes);
  return {
    projectId: previous.projectId,
    head: previous.head,
    base: Object.fromEntries(files),
    staged: {},
    working: {},
    untracked: {},
    modes: { base: modeMap, staged: {}, working: modeMap, untracked: {} },
  };
}
export async function applyDelta(workspace: string, input: ProjectSnapshot, delta: Delta): Promise<void> {
  const files = savedFiles(input);
  for (const [path, text] of Object.entries(delta)) {
    const dest = join(workspace, path);
    const prior = files[path];
    if (Object.hasOwn(files, path)) ensure(typeof prior === 'string' && (await readRegular(workspace, path))?.equals(Buffer.from(prior)));
    if (text === null) {
      await unlink(dest);
      continue;
    }
    await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
    await directoryId(dirname(dest), true);
    // Never recursively remove a directory or follow a replacement link.
    if (!Object.hasOwn(files, path) && lstatSync(dest, { throwIfNoEntry: false })?.isDirectory()) {
      await directoryId(dest, true);
      await rmdir(dest);
    }
    const mode = savedMode(input, path);
    const tmp = Object.hasOwn(files, path) ? join(workspace, '.' + randomUUID()) : dest;
    await writeFile(tmp, text, { mode: mode === '100755' ? 0o700 : 0o600, flag: 'wx', flush: true });
    if (tmp !== dest) await rename(tmp, dest);
  }
}
