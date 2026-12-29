/** The private, immutable setup journal. Callers supply an authenticated project, never a filesystem path from HTTP. */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, lstat, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Project } from './project-library.ts';
import { containsCredential, eligiblePath, readRegular } from './project-source.ts';
import type { ProjectSnapshot } from './project-snapshot.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';
import { baseline } from './task-git.ts';

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error('TASK_HELD');
}

export async function directoryId(path: string, priv = false): Promise<string> {
  const meta = await lstat(path, { bigint: true });
  ensure(meta.isDirectory() && meta.ino !== 0n && (await realpath(path)) === path);
  if (process.getuid) ensure(meta.uid === BigInt(process.getuid()) && (!priv || !(meta.mode & 0o077n)));
  return [meta.dev, meta.ino, meta.birthtimeNs].join(':');
}

export interface TaskLocation {
  readonly taskId: string;
  readonly owner: string;
  readonly folder: string;
  readonly workspace: string;
}

export async function taskLocation(directory: string, project: Project, caller: string, key: { requestId: string } | { taskId: string }): Promise<TaskLocation> {
  const owner = digest([project.id, caller]);
  const taskId = 'taskId' in key ? key.taskId : digest([owner, key.requestId]);
  ensure(/^[0-9a-f]{64}$/u.test(taskId));
  const store = resolve(directory);
  await directoryId(store);
  const tasks = join(store, 'tasks');
  if ('requestId' in key) await mkdir(tasks, { recursive: true, mode: 0o700 });
  await directoryId(tasks, true);
  const folder = join(tasks, taskId);
  return { owner, taskId, folder, workspace: join(folder, 'work') };
}

function admitted(value: unknown, project: Project): value is ProjectSnapshot {
  if (
    !isObj(value) ||
    !only(value, ['projectId', 'head', 'base', 'staged', 'working', 'untracked', 'modes']) ||
    value.projectId !== project.id ||
    typeof value.head !== 'string' ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value.head)
  )
    return false;
  const modes = value.modes;
  if (!isObj(modes)) return false;
  return ['base', 'staged', 'working', 'untracked'].every(key => {
    const layer = value[key],
      mode = modes[key];
    return (
      isObj(layer) &&
      isObj(mode) &&
      Object.entries(layer).every(
        ([path, text]) => eligiblePath(path) && (text === null ? key === 'staged' || key === 'working' : typeof text === 'string' && !text.includes('\0') && !containsCredential(text)),
      ) &&
      Object.entries(mode).every(([path, m]) => eligiblePath(path) && (m === '100644' || m === '100755'))
    );
  });
}

function layerDigests(input: ProjectSnapshot) {
  return (['base', 'staged', 'working', 'untracked'] as const).map(key => digest([input[key], input.modes?.[key]]));
}

export const localPolicy = 'local-policy-v1';
export interface IntegrationStart {
  readonly authority?: typeof localPolicy;
  readonly sourceBranch?: string;
  readonly source: 'main' | 'current' | 'working' | 'delivered';
  readonly previous?: string;
  readonly branch: string;
  readonly observed: string;
  readonly checkout: string;
  readonly instruction: string;
}

function integrationStart(value: unknown, taskId: string): IntegrationStart | undefined {
  if (value === undefined) return;
  ensure(isObj(value));
  const { source, branch, observed, checkout, instruction } = value;
  const previous = value.previous;
  if (source === 'delivered') {
    ensure(typeof previous === 'string' && /^[a-f0-9]{64}$/u.test(previous) && previous !== taskId);
    ensure(typeof branch === 'string' && /^refs\/heads\/studio\/[a-f0-9]{64}$/u.test(branch));
  } else ensure((source === 'main' || source === 'current' || source === 'working') && branch === 'refs/heads/studio/' + taskId && previous === undefined);
  ensure(typeof observed === 'string' && typeof checkout === 'string' && typeof instruction === 'string' && [observed, checkout, instruction].every(s => /^[0-9a-f]{64}$/u.test(s)));
  const { authority, sourceBranch } = value;
  const start: IntegrationStart = { source, branch, observed, checkout, instruction, ...(typeof previous === 'string' ? { previous } : {}) };
  if (authority === undefined) return start;
  ensure(authority === localPolicy && source !== 'delivered' && typeof sourceBranch === 'string' && /^refs\/heads\/[^\s\0]+$/u.test(sourceBranch));
  return { ...start, authority, sourceBranch };
}

async function intentFor(location: TaskLocation, project: Project, input: ProjectSnapshot, workspaceId: string, start?: IntegrationStart) {
  const { folder, taskId, owner } = location;
  const intent = {
    taskId,
    owner,
    root: project.root,
    identity: project.identity,
    folderId: await directoryId(folder, true),
    workspaceId,
    input,
    layers: layerDigests(input),
    policy: 1,
    ...(start ? { start } : {}),
  };
  const binding = digest(intent);
  const plan = baseline(input, binding);
  return { intent: { ...intent, binding, tree: plan.treeId, commit: plan.commit }, plan };
}

export type Setup = Awaited<ReturnType<typeof intentFor>>;

export async function beginSetup(location: TaskLocation, project: Project, input: ProjectSnapshot, start?: IntegrationStart): Promise<Setup> {
  await mkdir(location.folder, { mode: 0o700 });
  await directoryId(location.folder, true);
  await mkdir(location.workspace, { mode: 0o700 });
  ensure(admitted(input, project));
  const setup = await intentFor(location, project, input, await directoryId(location.workspace, true), start);
  await writeFile(join(location.folder, 'intent.json'), JSON.stringify(setup.intent), { flag: 'wx', mode: 0o600, flush: true });
  return setup;
}

async function readSetup(location: TaskLocation, project: Project, removedBaseline?: string): Promise<Setup> {
  await directoryId(location.folder, true);
  const record = await readRegular(location.folder, 'intent.json', 64 * 1024 * 1024);
  ensure(record);
  const value: unknown = JSON.parse(record.toString());
  ensure(isObj(value) && value.owner === location.owner && admitted(value.input, project));
  const workspaceId = removedBaseline === undefined ? await directoryId(location.workspace, true) : value.workspaceId;
  ensure(typeof workspaceId === 'string');
  const setup = await intentFor(location, project, value.input, workspaceId, integrationStart(value.start, location.taskId));
  ensure(JSON.stringify(setup.intent) === record.toString());
  if (removedBaseline !== undefined) ensure(setup.intent.commit === removedBaseline);
  return setup;
}

export function loadSetup(location: TaskLocation, project: Project): Promise<Setup> {
  return readSetup(location, project);
}

/** Only for restoring the retirement owner after removal. The journal's baseline commit binds the original workspace identity. */
export function removedSetup(location: TaskLocation, project: Project, journalBaseline: string): Promise<Setup> {
  return readSetup(location, project, journalBaseline);
}
