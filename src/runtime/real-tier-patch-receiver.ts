/**
 * The real-tier production patch receiver.
 *
 * Applies an admitted, already-validated patch to the bound host repository through the existing
 * `WorkspaceFilesystemPort`, then reports the measured host revision so the settled-patch hook can
 * mirror it into the volume. It writes only the admitted target paths, refuses a protected or
 * content-excluded path, refuses a path whose parent is not a real directory, and refuses a hunk
 * whose context does not match the current bytes (a patch that is not this file's patch).
 *
 * The whole patch is parsed, validated and computed before any write: every section is checked
 * (form, size, path, context, deletion), every output byte is produced in memory, and only then are
 * all targets committed by staging each file and renaming. A failure anywhere restores the originals,
 * so no earlier write survives. The receiver performs the write only; the caller still measures,
 * settles and mirrors.
 */
import { computeCanonicalSha256, isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import type { ApplyPatchAction } from '../contracts/foundation/uc03.ts';
import { computeFileDigest, containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import type { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { isProtectedPathOrTest } from '../uc03/repair-types.ts';
import { applyHunks, countPatchEdits, parseSections } from './real-tier-patch-diff.ts';

export { countPatchEdits };

/** A control-specific code alongside the receiver's existing diagnostic for admission reporting. */
export class PatchInspectionRefusal extends Error {
  readonly refusalCode: 'PATCH_TEST_PROTECTION_REFUSED' | 'PATCH_CONTAINMENT_REFUSED';

  constructor(refusalCode: PatchInspectionRefusal['refusalCode'], message: string) {
    super(message);
    this.refusalCode = refusalCode;
  }
}

type PlannedOp =
  | { readonly kind: 'write'; readonly path: string; readonly content: string; readonly original: string | undefined; readonly structural: boolean }
  | { readonly kind: 'delete'; readonly path: string; readonly original: string; readonly structural: boolean };

function isExistingTestPath(path: string): boolean {
  return isProtectedPathOrTest(path) || /(?:^|\/)__tests__(?:\/|$)|\.test\.[jt]s$/iu.test(path);
}

async function readExistingText(filesystem: WorkspaceFilesystemPort, path: string, maxFileBytes: number, required: boolean): Promise<string | null> {
  let rawBytes: Buffer | null;
  try {
    rawBytes = await filesystem.readBytes(path, maxFileBytes);
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if (required && (error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`PATCH_CONTEXT_MISMATCH: '${path}' does not exist`);
    throw error;
  }
  let current: string;
  try {
    current = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
  } catch {
    throw new Error(`PATCH_UNPARSEABLE: '${path}' is not valid UTF-8`);
  }
  // The same content exclusions the workspace mirror and view builder apply: a file whose current
  // bytes would be excluded from a command view is never rewritten, moved, or deleted by a patch.
  if (containsProtectedContent(current)) throw new Error(`PATCH_PATH_REFUSED: '${path}' contains protected content`);
  return current;
}

function assertWritablePath(path: string): void {
  if (!isCanonicalRelativePath(path)) throw new PatchInspectionRefusal('PATCH_CONTAINMENT_REFUSED', `PATCH_PATH_REFUSED: '${path}' is not an admitted writable path`);
  if (isProtectedPath(path)) throw new Error(`PATCH_PATH_REFUSED: '${path}' is not an admitted writable path`);
}

function assertValidFileContent(path: string, content: string, maxFileBytes: number): void {
  if (Buffer.byteLength(content, 'utf8') > maxFileBytes) throw new Error(`FILE_TOO_LARGE: '${path}' exceeds its byte limit`);
  if (containsProtectedContent(content)) throw new Error(`PATCH_PATH_REFUSED: '${path}' would introduce protected content`);
}

/**
 * Validates every section of one patch without any effect, then returns the complete ordered operations.
 * A malformed section, protected/content-excluded target, existing-test modification, or unpermitted
 * deletion/rename refuses the whole patch before any write or removal.
 */
async function planWrites(filesystem: WorkspaceFilesystemPort, patch: ApplyPatchAction, maxFileBytes: number, options: PatchReceiverOptions = {}): Promise<PlannedOp[]> {
  const sections = parseSections(patch.patchContent);
  if (!sections || sections.length === 0) throw new Error('PATCH_UNPARSEABLE: the admitted patch is not a unified diff');
  const admitted = new Set(patch.targetPaths);
  const ops: PlannedOp[] = [];
  const seen = new Set<string>();
  const recordPath = (target: string): void => {
    if (!admitted.has(target)) throw new Error(`PATCH_PATH_REFUSED: '${target}' is outside the admitted target paths`);
    if (seen.has(target)) throw new Error(`PATCH_PATH_REFUSED: '${target}' appears in more than one section`);
    seen.add(target);
  };
  for (const section of sections) {
    // A deletion names its source but a `/dev/null` destination: keep it distinct from a rename or edit.
    if (section.newPath === null) {
      const oldPath = section.oldPath;
      const message = `PATCH_DELETION_REFUSED: '${oldPath ?? ''}' would be deleted`;
      if (oldPath !== null && isExistingTestPath(oldPath)) throw new PatchInspectionRefusal('PATCH_TEST_PROTECTION_REFUSED', message);
      if (!options.allowDeletion) throw new Error(message);
      if (oldPath === null) throw new Error('PATCH_UNPARSEABLE: deletion section is missing source path');
      assertWritablePath(oldPath);
      recordPath(oldPath);
      if (section.hunks.length === 0) throw new Error(`PATCH_UNPARSEABLE: '${oldPath}' has no hunks`);
      const current = await readExistingText(filesystem, oldPath, maxFileBytes, true);
      if (current === null) throw new Error(`PATCH_CONTEXT_MISMATCH: '${oldPath}' does not exist`);
      if (applyHunks(current, section.hunks) !== '') throw new Error(`PATCH_CONTEXT_MISMATCH: deletion hunks do not empty '${oldPath}'`);
      ops.push({ kind: 'delete', path: oldPath, original: current, structural: false });
      continue;
    }
    const path = section.newPath;
    const isRename = section.oldPath !== null && section.oldPath !== path;
    if (isRename && !options.allowRename) {
      throw new Error(`PATCH_PATH_REFUSED: rename from '${section.oldPath}' to '${path}' is not supported`);
    }
    assertWritablePath(path);
    if (isRename && section.oldPath !== null) {
      assertWritablePath(section.oldPath);
      if (isExistingTestPath(section.oldPath) || isExistingTestPath(path)) {
        throw new PatchInspectionRefusal('PATCH_TEST_PROTECTION_REFUSED', 'PATCH_PATH_REFUSED: existing tests are protected');
      }
      recordPath(section.oldPath);
      recordPath(path);
      const current = await readExistingText(filesystem, section.oldPath, maxFileBytes, true);
      if (current === null) throw new Error(`PATCH_CONTEXT_MISMATCH: '${section.oldPath}' does not exist`);
      const destExisting = await readExistingText(filesystem, path, maxFileBytes, false);
      if (destExisting !== null) throw new Error(`PATCH_PATH_REFUSED: destination '${path}' already exists`);
      const content = section.hunks.length === 0 ? current : applyHunks(current, section.hunks);
      assertValidFileContent(path, content, maxFileBytes);
      ops.push({ kind: 'write', path, content, original: undefined, structural: true });
      ops.push({ kind: 'delete', path: section.oldPath, original: current, structural: true });
      continue;
    }
    recordPath(path);
    if (section.hunks.length === 0) throw new Error(`PATCH_UNPARSEABLE: '${path}' has no hunks`);
    const current = await readExistingText(filesystem, path, maxFileBytes, false);
    if (section.oldPath === null && current !== null) {
      throw new Error(`PATCH_PATH_REFUSED: destination '${path}' already exists`);
    }
    const content = applyHunks(current, section.hunks);
    assertValidFileContent(path, content, maxFileBytes);
    ops.push({ kind: 'write', path, content, original: current ?? undefined, structural: false });
  }
  if (seen.size !== admitted.size) throw new Error('PATCH_PATH_REFUSED: target paths must exactly match parsed sections');
  return ops;
}

export interface PatchReceiverOptions {
  readonly allowDeletion?: boolean;
  readonly allowRename?: boolean;
}

export interface StructuralPatchInspection {
  readonly fileCount: number;
  readonly addedDeletedLines: number;
  readonly dependencyChange: boolean;
  readonly sensitiveConfiguration: boolean;
  readonly deletion: boolean;
  readonly structuralChange: boolean;
}

const DEPENDENCY_RE = /(?:^|\/)(?:requirements(?:[-_.][a-z0-9_-]+)?\.txt|pyproject\.toml|setup\.(?:cfg|py)|pipfile(?:\.lock)?|poetry\.lock|uv\.lock)$/iu;
const CONFIG_RE =
  /(?:^|\/)(?:\.github\/workflows|\.circleci)\/|(?:^|\/)(?:\.gitlab-ci\.ya?ml|jenkinsfile|(?:security|workflow|ci)\.(?:toml|json|ya?ml|ini|cfg)|pyproject\.toml|requirements(?:[-_.][a-z0-9_-]+)?\.txt)$/iu;

function inspectOps(ops: readonly PlannedOp[], patchContent: string): StructuralPatchInspection {
  // Production repair never weakens an existing test, even when its plan mentions that path.
  if (ops.some(op => (op.kind === 'delete' || op.original !== undefined) && isExistingTestPath(op.path))) {
    throw new PatchInspectionRefusal('PATCH_TEST_PROTECTION_REFUSED', 'PATCH_PATH_REFUSED: existing tests are protected');
  }
  const paths = [...new Set(ops.map(op => op.path))];
  const deletion = ops.some(op => op.kind === 'delete' && !op.structural);
  const structuralChange = ops.some(op => op.structural);
  return {
    fileCount: paths.length,
    addedDeletedLines: countPatchEdits(patchContent) ?? 0,
    dependencyChange: paths.some(path => DEPENDENCY_RE.test(path)),
    sensitiveConfiguration: paths.some(path => CONFIG_RE.test(path)),
    deletion,
    structuralChange,
  };
}

/** Measures supported patch semantics after the same physical preflight the receiver repeats before writing. */
export async function inspectAdmittedPatch(
  filesystem: WorkspaceFilesystemPort,
  patch: ApplyPatchAction,
  maxFileBytes: number,
): Promise<{
  readonly fileCount: number;
  readonly addedDeletedLines: number;
  readonly dependencyChange: boolean;
  readonly sensitiveConfiguration: boolean;
}> {
  const { fileCount, addedDeletedLines, dependencyChange, sensitiveConfiguration } = inspectOps(await planWrites(filesystem, patch, maxFileBytes), patch.patchContent);
  return { fileCount, addedDeletedLines, dependencyChange, sensitiveConfiguration };
}

/** Measures patch semantics including approved deletion and structural move/rename classification. */
export async function inspectAdmittedStructuralPatch(
  filesystem: WorkspaceFilesystemPort,
  patch: ApplyPatchAction,
  maxFileBytes: number,
  options: PatchReceiverOptions = {},
): Promise<StructuralPatchInspection> {
  return inspectOps(await planWrites(filesystem, patch, maxFileBytes, options), patch.patchContent);
}

/** Measures the complete expected tree before effects, including files outside the patch. */
export async function expectedPatchRevision(filesystem: WorkspaceFilesystemPort, patch: ApplyPatchAction, maxFileBytes: number, options: PatchReceiverOptions = {}): Promise<string> {
  const ops = await planWrites(filesystem, patch, maxFileBytes, options);
  const files = new Map<string, string>();
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await filesystem.readDir(directory)) {
      const path = directory === '' ? entry.name : `${directory}/${entry.name}`;
      if (entry.isDirectory) await walk(path);
      else if (entry.isFile) files.set(path, computeFileDigest(await filesystem.readBytes(path, maxFileBytes)));
    }
  };
  await walk('');
  for (const op of ops) {
    if (op.kind === 'delete') files.delete(op.path);
    else files.set(op.path, computeFileDigest(Buffer.from(op.content, 'utf8')));
  }
  return computeCanonicalSha256(
    [...files]
      .map(([path, hash]) => `${path}\0${hash}\n`)
      .sort()
      .join(''),
  );
}

/** Applies every admitted target path atomically, then reports the measured host revision. */
export async function applyAdmittedPatch(
  filesystem: WorkspaceFilesystemPort,
  patch: ApplyPatchAction,
  maxFileBytes: number,
  options: PatchReceiverOptions = {},
): Promise<{ readonly applied: true; readonly newRevisionDigest: string }> {
  // Every validation and every output byte is computed before the first write or deletion.
  const ops = await planWrites(filesystem, patch, maxFileBytes, options);
  const committed: PlannedOp[] = [];
  try {
    for (const op of ops) {
      if (op.kind === 'delete') await filesystem.removeFile(op.path);
      else await filesystem.writeFile(op.path, op.content, maxFileBytes);
      committed.push(op);
    }
    const newRevisionDigest = await filesystem.getCurrentRevisionDigest(maxFileBytes);
    return { applied: true, newRevisionDigest };
  } catch (error) {
    // Restore every already-committed write/delete in reverse order.
    const unrecoveredPaths: string[] = [];
    for (const done of committed.reverse()) {
      try {
        if (done.kind === 'write' && done.original === undefined) await filesystem.removeFile(done.path);
        else if (done.original !== undefined) await filesystem.writeFile(done.path, done.original, maxFileBytes);
      } catch {
        unrecoveredPaths.push(done.path);
      }
    }
    if (unrecoveredPaths.length > 0) {
      const err = error instanceof Error ? error : new Error(String(error));
      (err as { unrecoveredPaths?: readonly string[]; recoveryRequired?: boolean }).unrecoveredPaths = Object.freeze([...unrecoveredPaths]);
      (err as { recoveryRequired?: boolean }).recoveryRequired = true;
      if (!err.message.startsWith('PATCH_RECOVERY_REQUIRED:')) {
        err.message = `PATCH_RECOVERY_REQUIRED: ${err.message} (unrecovered paths: ${unrecoveredPaths.join(', ')})`;
      }
      throw err;
    }
    throw error;
  }
}
