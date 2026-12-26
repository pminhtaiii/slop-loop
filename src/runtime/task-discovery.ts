/** A private, rebuildable discovery index. Each lookup rechecks the task journal.
 * The index never grants permission to resume, approve or retire a task. */
import { mkdir, opendir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { directoryId, digest, type TaskLocation } from './task-state.ts';
import { readRegular } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { exists } from './task-cleanup.ts';

const validId = /^[0-9a-f]{64}$/u;
const pageSize = 32;

async function privateDir(parent: string, name: string) {
  const path = join(parent, name);
  await mkdir(path, { recursive: true, mode: 0o700 });
  await directoryId(path, true);
  return path;
}

async function add(index: string, owner: string, taskId: string) {
  const dir = await privateDir(index, owner);
  await privateDir(dir, taskId);
}

export async function indexTask(location: TaskLocation): Promise<void> {
  const root = dirname(location.folder);
  await directoryId(root, true);
  await add(await privateDir(root, 'by-owner'), location.owner, location.taskId);
}

async function journalOwner(root: string, taskId: string) {
  const dir = join(root, taskId);
  try {
    await directoryId(dir, true);
    if (!['ready.json', 'run.json', 'retired.json'].some(name => exists(join(dir, name)))) return;
    const bytes = await readRegular(dir, 'intent.json', 64 * 1024 * 1024);
    if (!bytes) return;
    const setup: unknown = JSON.parse(bytes.toString());
    return isObj(setup) && setup.taskId === taskId && typeof setup.owner === 'string' && validId.test(setup.owner) ? setup.owner : undefined;
  } catch {
    // A damaged entry remains on disk for inspection. Never expose it through another task.
    return;
  }
}

async function migrate(root: string, index: string) {
  if (exists(join(index, 'migrated'))) {
    await directoryId(join(index, 'migrated'), true);
    return;
  }
  for await (const entry of await opendir(root)) {
    if (!entry.isDirectory() || !validId.test(entry.name)) continue;
    const owner = await journalOwner(root, entry.name);
    if (owner) await add(index, owner, entry.name);
  }
  await privateDir(index, 'migrated');
}

export async function visible(directory: string, projectId: string, caller: string, after = ''): Promise<{ tasks: string[]; cursor?: string }> {
  const store = resolve(directory);
  await directoryId(store);
  const root = join(store, 'tasks');
  if (!exists(root)) return { tasks: [] };
  await directoryId(root, true);
  const index = await privateDir(root, 'by-owner');
  await migrate(root, index);
  const owner = digest([projectId, caller]);
  const dir = join(index, owner);
  if (!exists(dir)) return { tasks: [] };
  await directoryId(dir, true);
  // Filesystem enumeration order is unspecified. Keep only this page and one lookahead.
  const ids: string[] = [];
  for await (const entry of await opendir(dir)) {
    if (!entry.isDirectory() || !validId.test(entry.name) || entry.name <= after) continue;
    ids.push(entry.name);
    ids.sort();
    if (ids.length > pageSize + 1) ids.pop();
  }
  const cursor = ids.length > pageSize ? ids[pageSize - 1] : undefined;
  if (ids.length > pageSize) ids.pop();
  const tasks: string[] = [];
  for (const id of ids) if ((await journalOwner(root, id)) === owner) tasks.push(id);
  return cursor ? { tasks, cursor } : { tasks };
}
