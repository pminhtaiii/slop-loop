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
import { isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import type { ApplyPatchAction } from '../contracts/foundation/uc03.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import type { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { isProtectedPathOrTest } from '../uc03/repair-types.ts';

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;
const NO_NEWLINE_MARKER = '\\ No newline at end of file';

/** A control-specific code alongside the receiver's existing diagnostic for admission reporting. */
export class PatchInspectionRefusal extends Error {
  readonly refusalCode: 'PATCH_TEST_PROTECTION_REFUSED' | 'PATCH_CONTAINMENT_REFUSED';

  constructor(refusalCode: PatchInspectionRefusal['refusalCode'], message: string) {
    super(message);
    this.refusalCode = refusalCode;
  }
}

interface HunkLine {
  readonly marker: ' ' | '-' | '+';
  readonly text: string;
  noNewline?: boolean;
}

interface Hunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newCount: number;
  /** Filled as the body is parsed, then treated as immutable by `applyHunks`. */
  readonly body: HunkLine[];
}

interface FileHunks {
  readonly oldPath: string | null;
  readonly newPath: string | null;
  readonly hunks: readonly Hunk[];
}

function diffPath(raw: string, prefix: string): string | null {
  const token = raw.replace(/\r$/u, '').split('\t')[0] ?? '';
  if (token === '/dev/null') return null;
  return token.startsWith(prefix) ? token.slice(prefix.length) : token;
}

/**
 * Every file section of one unified diff, in order, with each hunk's raw body lines. A hunk body is
 * bounded by its header's line counts, so a following `--- ` file header is never swallowed as a
 * removal line, and a body that does not reach its declared counts is malformed.
 */
function parseSections(diff: string): FileHunks[] | null {
  const sections: FileHunks[] = [];
  let oldPath: string | null = null;
  let current: { oldPath: string | null; newPath: string | null; hunks: Hunk[] } | null = null;
  let open: { readonly hunk: Hunk; readonly oldCount: number; readonly newCount: number } | null = null;
  let lastLine: HunkLine | null = null;
  let oldSeen = 0;
  let newSeen = 0;
  const lines = diff.split('\n');
  for (const line of lines) {
    if (line.startsWith('\\')) {
      if (line.replace(/\r$/u, '') !== NO_NEWLINE_MARKER) return null;
      if (!lastLine || lastLine.noNewline) return null;
      lastLine.noNewline = true;
      continue;
    }
    if (open !== null) {
      const marker = line[0];
      const advancesOld = marker === ' ' || marker === '-';
      const advancesNew = marker === ' ' || marker === '+';
      if (advancesOld || advancesNew) {
        if (advancesOld) oldSeen += 1;
        if (advancesNew) newSeen += 1;
        if (oldSeen > open.oldCount || newSeen > open.newCount) return null;
        const hunkLine: HunkLine = { marker, text: line.slice(1), noNewline: false };
        open.hunk.body.push(hunkLine);
        lastLine = hunkLine;
        if (oldSeen === open.oldCount && newSeen === open.newCount) open = null;
        continue;
      }
      return null;
    }
    if (line.startsWith('--- ')) {
      if (current) sections.push(current);
      oldPath = diffPath(line.slice(4), 'a/');
      current = { oldPath, newPath: null, hunks: [] };
      lastLine = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (!current) return null;
      // The explicit null destination of a deletion is kept so the deletion refusal sees it first.
      current = { oldPath, newPath: diffPath(line.slice(4), 'b/'), hunks: current.hunks };
      lastLine = null;
      continue;
    }
    const header = HUNK.exec(line);
    if (header) {
      if (!current) return null;
      const oldCount = header[2] === undefined ? 1 : Number(header[2]);
      const newCount = header[4] === undefined ? 1 : Number(header[4]);
      const hunk: Hunk = { oldStart: Number(header[1]), oldCount, newCount, body: [] };
      current.hunks.push(hunk);
      oldSeen = 0;
      newSeen = 0;
      open = { hunk, oldCount, newCount };
      lastLine = null;
      continue;
    }
    if (line.length === 0) continue;
    return null;
  }
  if (open !== null) return null;
  if (current) sections.push(current);
  return sections;
}

function linesOf(content: string, newline: '\r\n' | '\n' = '\n'): { readonly lines: readonly string[]; readonly trailingNewline: boolean } {
  if (content === '') return { lines: [], trailingNewline: false };
  const trailingNewline = content.endsWith(newline);
  return { lines: (trailingNewline ? content.slice(0, -newline.length) : content).split(newline), trailingNewline };
}

/**
 * Applies the hunks for one path to its current bytes. Refuses a context or removal line that does
 * not match the file at its declared position, so a foreign or stale patch never lands.
 * When the current file uses CRLF line breaks exclusively, CRLF is preserved in the output.
 */
function applyHunks(source: string | null, hunks: readonly Hunk[]): string {
  const isCrlf = source !== null && source.includes('\r\n') && !/(?<!\r)\n/.test(source);
  const newline = isCrlf ? '\r\n' : '\n';
  const { lines: sourceLines, trailingNewline } = source === null ? { lines: [], trailingNewline: true } : linesOf(source, newline);
  const output: string[] = [];
  let cursor = 0;
  let lastNewSideNoNewline: boolean | undefined = undefined;
  for (const hunk of hunks) {
    const start = source === null && hunk.oldStart === 0 ? 0 : hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (start < cursor || start > sourceLines.length) throw new Error('PATCH_CONTEXT_MISMATCH: hunk start is outside the current file');
    while (cursor < start) output.push(sourceLines[cursor++] as string);
    for (const line of hunk.body) {
      const text = isCrlf && line.text.endsWith('\r') ? line.text.slice(0, -1) : line.text;
      if (line.marker === ' ' || line.marker === '-') {
        if (sourceLines[cursor] !== text) throw new Error('PATCH_CONTEXT_MISMATCH: hunk line does not match the current file');
        if (line.noNewline) {
          if (cursor !== sourceLines.length - 1 || trailingNewline) {
            throw new Error('PATCH_CONTEXT_MISMATCH: hunk specifies no newline at EOF but file has newline or more lines');
          }
        }
        cursor += 1;
        if (line.marker === ' ') output.push(text);
      } else if (line.marker === '+') {
        output.push(text);
      } else {
        throw new Error('PATCH_CONTEXT_MISMATCH: unknown hunk line marker');
      }
      if (line.marker === '+' || line.marker === ' ') {
        lastNewSideNoNewline = line.noNewline ?? false;
      }
    }
  }
  const hadRemainingSource = cursor < sourceLines.length;
  while (cursor < sourceLines.length) output.push(sourceLines[cursor++] as string);
  const finalNewline = hadRemainingSource ? trailingNewline : lastNewSideNoNewline !== undefined ? !lastNewSideNoNewline : source === null ? true : trailingNewline;
  const text = output.join(newline);
  return output.length === 0 ? '' : finalNewline ? `${text}${newline}` : text;
}

/**
 * Counts the total added and deleted lines across all hunks of a unified diff.
 * Returns null if the diff is unparseable or contains no sections.
 */
export function countPatchEdits(diff: string): number | null {
  const sections = parseSections(diff);
  if (!sections || sections.length === 0) return null;
  let edits = 0;
  for (const section of sections) {
    for (const hunk of section.hunks) {
      for (const line of hunk.body) {
        if (line.marker === '+' || line.marker === '-') {
          edits += 1;
        }
      }
    }
  }
  return edits;
}

interface PlannedWrite {
  readonly path: string;
  readonly content: string;
  /** The bytes currently on disk, restored if a later commit step fails; undefined for a new file. */
  readonly original: string | undefined;
}

function isExistingTestPath(path: string): boolean {
  return isProtectedPathOrTest(path) || /(?:^|\/)__tests__(?:\/|$)|\.test\.[jt]s$/iu.test(path);
}

/**
 * Validates every section of one patch without any effect, then returns the complete set of writes.
 * A malformed section (no destination, a `/dev/null` destination, a missing hunk, a size over the
 * bound, a protected or content-excluded target, an unadmitted path) refuses the whole patch here.
 */
async function planWrites(filesystem: WorkspaceFilesystemPort, patch: ApplyPatchAction, maxFileBytes: number): Promise<PlannedWrite[]> {
  const sections = parseSections(patch.patchContent);
  if (!sections || sections.length === 0) throw new Error('PATCH_UNPARSEABLE: the admitted patch is not a unified diff');
  const admitted = new Set(patch.targetPaths);
  const writes: PlannedWrite[] = [];
  const seen = new Set<string>();
  for (const section of sections) {
    // A deletion names its source but a `/dev/null` destination: keep it distinct from a rename or edit.
    if (section.newPath === null) {
      const message = `PATCH_DELETION_REFUSED: '${section.oldPath ?? ''}' would be deleted`;
      if (section.oldPath !== null && isExistingTestPath(section.oldPath)) throw new PatchInspectionRefusal('PATCH_TEST_PROTECTION_REFUSED', message);
      throw new Error(message);
    }
    const path = section.newPath;
    if (section.oldPath !== null && section.oldPath !== path) {
      throw new Error(`PATCH_PATH_REFUSED: rename from '${section.oldPath}' to '${path}' is not supported`);
    }
    if (!isCanonicalRelativePath(path)) throw new PatchInspectionRefusal('PATCH_CONTAINMENT_REFUSED', `PATCH_PATH_REFUSED: '${path}' is not an admitted writable path`);
    if (isProtectedPath(path)) throw new Error(`PATCH_PATH_REFUSED: '${path}' is not an admitted writable path`);
    if (!admitted.has(path)) throw new Error(`PATCH_PATH_REFUSED: '${path}' is outside the admitted target paths`);
    if (seen.has(path)) throw new Error(`PATCH_PATH_REFUSED: '${path}' appears in more than one section`);
    seen.add(path);
    if (section.hunks.length === 0) throw new Error(`PATCH_UNPARSEABLE: '${path}' has no hunks`);
    let rawBytes: Buffer | null;
    try {
      rawBytes = await filesystem.readBytes(path, maxFileBytes);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      rawBytes = null;
    }
    if (section.oldPath === null && rawBytes !== null) {
      throw new Error(`PATCH_PATH_REFUSED: destination '${path}' already exists`);
    }
    let current: string | null = null;
    if (rawBytes !== null) {
      try {
        current = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
      } catch {
        throw new Error(`PATCH_UNPARSEABLE: '${path}' is not valid UTF-8`);
      }
    }
    // The same content exclusions the workspace mirror and view builder apply: a file whose current
    // bytes would be excluded from a command view is never rewritten by a patch.
    if (current !== null && containsProtectedContent(current)) throw new Error(`PATCH_PATH_REFUSED: '${path}' contains protected content`);
    const content = applyHunks(current, section.hunks);
    if (Buffer.byteLength(content, 'utf8') > maxFileBytes) throw new Error(`FILE_TOO_LARGE: '${path}' exceeds its byte limit`);
    if (containsProtectedContent(content)) throw new Error(`PATCH_PATH_REFUSED: '${path}' would introduce protected content`);
    writes.push({ path, content, original: current ?? undefined });
  }
  if (writes.length !== admitted.size) throw new Error('PATCH_PATH_REFUSED: target paths must exactly match parsed sections');
  return writes;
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
  const writes = await planWrites(filesystem, patch, maxFileBytes);
  // Production repair never weakens an existing test, even when its plan mentions that path.
  if (writes.some(write => write.original !== undefined && isExistingTestPath(write.path))) {
    throw new PatchInspectionRefusal('PATCH_TEST_PROTECTION_REFUSED', 'PATCH_PATH_REFUSED: existing tests are protected');
  }
  const dependency = /(?:^|\/)(?:requirements(?:[-_.][a-z0-9_-]+)?\.txt|pyproject\.toml|setup\.(?:cfg|py)|pipfile(?:\.lock)?|poetry\.lock|uv\.lock)$/iu;
  const configuration =
    /(?:^|\/)(?:\.github\/workflows|\.circleci)\/|(?:^|\/)(?:\.gitlab-ci\.ya?ml|jenkinsfile|(?:security|workflow|ci)\.(?:toml|json|ya?ml|ini|cfg)|pyproject\.toml|requirements(?:[-_.][a-z0-9_-]+)?\.txt)$/iu;
  return {
    fileCount: writes.length,
    addedDeletedLines: countPatchEdits(patch.patchContent) ?? 0,
    dependencyChange: writes.some(write => dependency.test(write.path)),
    sensitiveConfiguration: writes.some(write => configuration.test(write.path)),
  };
}

/** Applies every admitted target path atomically, then reports the measured host revision. */
export async function applyAdmittedPatch(filesystem: WorkspaceFilesystemPort, patch: ApplyPatchAction, maxFileBytes: number): Promise<{ readonly applied: true; readonly newRevisionDigest: string }> {
  // Every validation and every output byte is computed before the first write.
  const writes = await planWrites(filesystem, patch, maxFileBytes);
  const committed: PlannedWrite[] = [];
  try {
    for (const write of writes) {
      await filesystem.writeFile(write.path, write.content, maxFileBytes);
      committed.push(write);
    }
    const newRevisionDigest = await filesystem.getCurrentRevisionDigest(maxFileBytes);
    return { applied: true, newRevisionDigest };
  } catch (error) {
    // Restore every already-written file to its original bytes (or remove a newly created one).
    const unrecoveredPaths: string[] = [];
    for (const done of committed.reverse()) {
      try {
        if (done.original === undefined) await filesystem.removeFile(done.path);
        else await filesystem.writeFile(done.path, done.original, maxFileBytes);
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
