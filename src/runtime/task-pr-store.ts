/** The private host stores one watch record per project, repository and PR, outside the checkout. */
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { writeFile, rename, unlink } from 'node:fs/promises';
import { digest, directoryId, ensure } from './task-state.ts';
import { withWriterLock } from './task-lock.ts';
import { readRegular } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import type { PullIdentity } from './task-pr-github.ts';

export function watchName(identity: PullIdentity): string {
  return 'pr-' + digest([identity.projectId, identity.target.repositoryId, identity.url]) + '.json';
}

export async function persist(directory: string, identity: PullIdentity, started: number, observation: Record<string, unknown>): Promise<void> {
  const root = resolve(directory);
  await directoryId(root);
  const name = watchName(identity);
  const path = join(root, name);
  await withWriterLock(path + '.writer', async () => {
    const existing = await readRegular(root, name, 1024 * 1024);
    if (existing) {
      const previous: unknown = JSON.parse(existing.toString());
      ensure(isObj(previous) && digest(previous.identity) === digest(identity) && previous.started === started);
    }
    const temp = path + '.' + randomUUID();
    const data = JSON.stringify({ identity, started, observation });
    ensure(Buffer.byteLength(data) <= 1024 * 1024);
    await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
    try {
      await rename(temp, path);
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  });
}
