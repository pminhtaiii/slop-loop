/** Immutable host-copy identity in the selected owner store. Restores facts only; never effect authority. */
import { mkdirSync, lstatSync, readdirSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import { computeCanonicalSha256, validateBugTask, type BugTask, type TaskState } from '../contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { atomicWrite, isSafeStorageId, type DurableStore } from '../persistence/store.ts';
import { StatePortStore, validateControlRecord } from '../persistence/adapters/state-port-v02-storage.ts';
import { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';

export interface WorkingCopyRoot {
  readonly path: string;
  readonly device: number;
  readonly inode: number;
  readonly birth: number;
}
export interface WorkingCopyRecord {
  readonly schemaVersion: 1;
  readonly bindingDigest: string;
  readonly binding: Readonly<Record<string, unknown>>;
  readonly sourceTaskDigest: string;
  readonly sourceRevision: string;
  readonly task: BugTask;
  readonly taskDigest: string;
  readonly ids: SeededTaskIds;
  readonly copy: WorkingCopyRoot;
  readonly copyParent: WorkingCopyRoot;
  readonly baseline: WorkingCopyRoot;
  readonly retainedParent: WorkingCopyRoot;
}
export class WorkingCopyInvalidError extends Error {
  readonly reasonCode: string;
  constructor(reasonCode = 'binding-unavailable') {
    super('WORKING_COPY_INVALID');
    this.reasonCode = reasonCode;
  }
}
export class WorkingCopyPublicationError extends Error {
  readonly publication: 'absent' | 'committed-or-unknown';
  constructor(publication: 'absent' | 'committed-or-unknown', cause: unknown) {
    super('WORKING_COPY_PUBLICATION_FAILED', { cause });
    this.publication = publication;
  }
}
function fail(): never {
  throw new WorkingCopyInvalidError();
}
const digest = (value: unknown): value is string => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);

/** Reject links in every ancestor, including junctions, and pin directory identity against substitution. */
export function workingCopyRoot(path: string): WorkingCopyRoot {
  const absolute = resolve(path);
  let current = absolute;
  for (;;) {
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) fail();
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (realpathSync(absolute) !== absolute) fail();
  const stat = lstatSync(absolute);
  return { path: absolute, device: stat.dev, inode: stat.ino, birth: stat.birthtimeMs };
}
/** Validate all existing ancestors before creating missing components, then recheck each new root. */
export function createWorkingCopyRoot(path: string): WorkingCopyRoot {
  const ancestors: string[] = [];
  let current = resolve(path);
  for (;;) {
    ancestors.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const component of ancestors) {
    if (!lstatSync(component, { throwIfNoEntry: false })) {
      workingCopyRoot(dirname(component));
      mkdirSync(component); // Only one missing component below the validated parent.
    }
    workingCopyRoot(component);
  }
  return workingCopyRoot(path);
}
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return fail();
    throw error;
  }
}
function rootShape(value: unknown): value is WorkingCopyRoot {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record['path'] === 'string' && isAbsolute(record['path']) && ['device', 'inode', 'birth'].every(key => typeof record[key] === 'number' && Number.isFinite(record[key]));
}
function parse(text: string, taskId: string): WorkingCopyRecord {
  const value = parseJson(text);
  if (!value || typeof value !== 'object') return fail();
  const r = value as Record<string, unknown>;
  const task = validateBugTask(r['task']);
  const ids = r['ids'] as Record<string, unknown> | undefined;
  if (
    r['schemaVersion'] !== 1 ||
    !r['binding'] ||
    typeof r['binding'] !== 'object' ||
    computeCanonicalSha256(r['binding']) !== r['bindingDigest'] ||
    !digest(r['bindingDigest']) ||
    !digest(r['sourceTaskDigest']) ||
    !digest(r['sourceRevision']) ||
    !task.ok ||
    r['taskDigest'] !== computeCanonicalSha256(task.value) ||
    task.value.taskId !== taskId ||
    !ids ||
    ids['taskId'] !== taskId ||
    ![ids['taskId'], ids['runId'], ids['workspaceId']].every(isSafeStorageId) ||
    !['copy', 'copyParent', 'baseline', 'retainedParent'].every(key => rootShape(r[key]))
  )
    return fail();
  // Every field used below is validated here; the whole record digest is checked by the reader.
  return value as WorkingCopyRecord;
}
function recordPath(store: DurableStore, taskId: string): string {
  return join(store.baseDir, 'working-copies', computeCanonicalSha256(taskId).slice(7) + '.json');
}

/** Serialize preparation and immutable publication across assemblies/processes. Errors are never absence. */
export async function withWorkingCopyRecord<T>(
  store: DurableStore,
  taskId: string,
  use: (current: WorkingCopyRecord | null, publish: (record: WorkingCopyRecord) => Promise<void>) => Promise<T>,
): Promise<T> {
  if (!isSafeStorageId(taskId)) return fail();
  await store.init();
  return store.withLockRetry(`working-copy-${computeCanonicalSha256(taskId).slice(7)}`, async () => {
    const path = recordPath(store, taskId);
    const read = (): WorkingCopyRecord | null => {
      if (!lstatSync(dirname(path), { throwIfNoEntry: false })) return null;
      workingCopyRoot(dirname(path));
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return null;
      if (!stat.isFile() || stat.isSymbolicLink()) return fail();
      const value = parseJson(readFileSync(path, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value) || !('content' in value) || !('digest' in value)) return fail();
      if (value.digest !== computeCanonicalSha256(value.content)) return fail();
      return parse(JSON.stringify(value.content), taskId);
    };
    const current = read();
    return use(current, async record => {
      parse(JSON.stringify(record), taskId);
      const existing = read();
      if (existing !== null) {
        if (computeCanonicalSha256(existing) !== computeCanonicalSha256(record)) fail();
        return;
      }
      try {
        createWorkingCopyRoot(dirname(path));
        await atomicWrite(path, JSON.stringify({ content: record, digest: computeCanonicalSha256(record) }));
        workingCopyRoot(dirname(path));
      } catch (error) {
        // Still under the publication lock: only a validated absent destination permits deletion.
        let publication: WorkingCopyPublicationError['publication'] = 'committed-or-unknown';
        try {
          if (read() === null) publication = 'absent';
        } catch {
          // Corruption or an unreadable destination cannot prove absence.
        }
        throw new WorkingCopyPublicationError(publication, error);
      }
    });
  });
}
function checkRoot(root: WorkingCopyRoot): void {
  if (computeCanonicalSha256(workingCopyRoot(root.path)) !== computeCanonicalSha256(root)) fail();
}
function inside(parent: string, child: string): void {
  const within = relative(parent, child);
  if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) fail();
}
function noLinks(root: string, budget = { entries: 100_000 }): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (--budget.entries < 0) fail();
    const path = join(root, entry.name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) fail();
    if (stat.isDirectory()) noLinks(path, budget);
  }
}
export interface WorkingCopyObservation {
  readonly state: TaskState | null;
  readonly recoveryRequired: boolean;
}

/** Independently measure retained initial bytes and current bytes against coherently reread owner state.
 * An owner-validated open patch is only uncertainty; changed bytes never prove its causality.
 */
export async function inspectWorkingCopy(store: DurableStore, record: WorkingCopyRecord, copyParent: string, retainedParent: string, maxFileBytes: number): Promise<WorkingCopyObservation> {
  if (resolve(copyParent) !== record.copyParent.path || resolve(retainedParent) !== record.retainedParent.path) fail();
  if (!lstatSync(record.copy.path, { throwIfNoEntry: false })) throw new WorkingCopyInvalidError('working-copy-unavailable');
  const roots = [record.copyParent, record.retainedParent, record.copy, record.baseline];
  const check = (): void => {
    roots.forEach(checkRoot);
    inside(record.copyParent.path, record.copy.path);
    if (dirname(record.copy.path) !== record.copyParent.path || record.baseline.path !== join(record.retainedParent.path, 'repository', record.ids.taskId)) fail();
    noLinks(record.copy.path);
    noLinks(record.baseline.path);
  };
  check();
  const port = new DurableStatePortV02({ store, taskId: record.ids.taskId });
  const before = await port.loadTask(record.ids.taskId);
  const storage = new StatePortStore(store, record.ids.taskId);
  const readControl = async () => {
    const text = await storage.readText(storage.statePath(record.ids.taskId, 'control.json'));
    return text === null ? null : validateControlRecord(parseJson(text));
  };
  const control = await readControl();
  if (
    before !== null &&
    (before.runId !== record.ids.runId ||
      before.workspaceId !== record.ids.workspaceId ||
      before.repositoryId !== record.task.repositoryId ||
      computeCanonicalSha256(before.taskContext) !== record.taskDigest)
  )
    fail();
  const baseline = new WorkspaceFilesystemPort({ root: record.baseline.path });
  const copy = new WorkspaceFilesystemPort({ root: record.copy.path });
  if ((await baseline.getCurrentRevisionDigest(maxFileBytes)) !== record.task.initialRevisionDigest) fail();
  const currentRevision = await copy.getCurrentRevisionDigest(maxFileBytes);
  let recoveryRequired = false;
  if (control?.activeClaimId) {
    const claim = await port.readClaimState(control.activeClaimId);
    if (!before || claim?.taskId !== record.ids.taskId || !claim.attempt) fail();
    const observation = await port.readInterruptedAttempt({ ...record.ids, claimId: control.activeClaimId, attemptId: claim.attempt.attemptId });
    if (
      !observation ||
      observation.admission.subjectKind !== 'repository-action' ||
      observation.admission.action.kind !== 'apply_patch' ||
      computeCanonicalSha256(observation.task) !== computeCanonicalSha256(before)
    )
      fail();
    recoveryRequired = true;
  }
  if (currentRevision !== (before?.repositoryRevisionDigest ?? record.task.initialRevisionDigest) && !recoveryRequired) fail();
  // A second measurement and owner reread prevent torn observations from granting restored facts.
  if (
    (await copy.getCurrentRevisionDigest(maxFileBytes)) !== currentRevision ||
    (await baseline.getCurrentRevisionDigest(maxFileBytes)) !== record.task.initialRevisionDigest ||
    computeCanonicalSha256(await port.loadTask(record.ids.taskId)) !== computeCanonicalSha256(before) ||
    computeCanonicalSha256(await readControl()) !== computeCanonicalSha256(control)
  )
    fail();
  check();
  return { state: structuredClone(before), recoveryRequired };
}
