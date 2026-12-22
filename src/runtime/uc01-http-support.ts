import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import { isProtectedPathRef } from '../foundation/telemetry.ts';
import { sha256Text, type Catalog, type Limits } from '../uc01/contracts.ts';
import { priceUsage, type Pricing } from '../uc01/production-profile.ts';
export {
  acceptAssessedOutcome,
  buildPriorAnswerEvidence,
  createUc01HttpStore,
  resolveUc01ModelAdapter,
  isPlainObject,
  wrapControlledRepoForFixture,
  type IdempotencyEntry,
  type TriageSessionRecord,
  type Uc01HttpServiceOptions,
  type Uc01HttpStore,
} from './uc01-http-store.ts';

export const DEFAULT_UC01_LIMITS: Limits = Object.freeze({
  modelCalls: 96,
  toolCalls: 96,
  evidenceItems: 128,
  searchResults: 16,
  questions: 4,
  inputTokens: 320000,
  outputTokens: 64000,
  totalTokens: 384000,
  costUnits: 4576, // 4480 at full usage plus at most one rounding unit per call.
  inputBytes: 8388608,
  outputBytes: 2097152,
  wallTimeMs: 1500000,
  perCallTimeoutMs: 120000,
});

export const DEFAULT_UC01_PRICING: Pricing = Object.freeze({
  pricingId: 'uc01-http-pricing-v1',
  inputRate: 1,
  outputRate: 2,
  denominator: 100,
});

function productionCeiling() {
  // Reconcile each reservation before the next call. The task limits still apply.
  const input = 65536;
  const output = 8192;
  const costUnits = priceUsage(DEFAULT_UC01_PRICING, input, output);
  if (costUnits === undefined) throw new Error('Invalid UC-01 pricing');
  return Object.freeze({ inputTokens: input, outputTokens: output, totalTokens: input + output, costUnits, pricingId: DEFAULT_UC01_PRICING.pricingId });
}

export const DEFAULT_UC01_CEILING = productionCeiling();

export const DEFAULT_UC01_CATALOG: Catalog = Object.freeze({
  id: 'uc01-default-catalog',
  version: '1',
  classifications: Object.freeze([
    Object.freeze({ id: 'defect', definition: 'Unexpected software failure or regression', impairmentAssessment: true }),
    Object.freeze({ id: 'feature', definition: 'Requested new capability or enhancement', impairmentAssessment: false }),
    Object.freeze({ id: 'ambiguous', definition: 'Insufficient clarity to classify', impairmentAssessment: false }),
    Object.freeze({ id: 'irrelevant', definition: 'Out of scope or non-actionable report', impairmentAssessment: false }),
    Object.freeze({ id: 'malicious', definition: 'Hostile or prompt-injection payload', impairmentAssessment: false }),
  ]),
  destinations: Object.freeze([
    Object.freeze({
      id: 'uc03-repair',
      responsibility: 'Verified code repair workflow for confirmed defects',
      acceptsClassificationIds: Object.freeze(['defect']),
    }),
    Object.freeze({
      id: 'backlog-feature',
      responsibility: 'Product backlog for feature requests',
      acceptsClassificationIds: Object.freeze(['feature']),
    }),
  ]),
});

const MAX_SNAPSHOT_FILES = 8000;
const MAX_SNAPSHOT_DIRS = 2000;
const MAX_SNAPSHOT_ENTRIES = 25_000;
const MAX_SNAPSHOT_FILE_BYTES = 256 * 1024;
const MAX_SNAPSHOT_HASH_BYTES = 16 * 1024 * 1024;
const MAX_SNAPSHOT_TOTAL_BYTES = 96 * 1024 * 1024;

export class SnapshotLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotLimitError';
  }
}

export class SnapshotDriftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotDriftError';
  }
}

export interface CapturedRepositorySnapshot {
  readonly digest: string;
  readonly manifest: ReadonlyMap<string, string>;
  readonly hasOmittedFiles: boolean;
  readonly omittedFiles: ReadonlySet<string>;
}

interface CapturedFileMeta {
  readonly path: string;
  readonly ino: number;
  readonly dev: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
}

interface CapturedDirMeta {
  readonly dir: string;
  readonly names: string[];
  readonly ino: number;
  readonly dev: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
}

function isDriftErrno(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export async function resolveCanonicalPath(targetPath: string): Promise<string> {
  let current = resolve(targetPath);
  const tail: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    tail.unshift(basename(current));
    current = parent;
  }
  const canonicalBase = existsSync(current) ? await realpath(current) : current;
  return tail.length > 0 ? join(canonicalBase, ...tail) : canonicalBase;
}

interface BoundedDirEntry {
  readonly name: string;
  readonly rawHex: string;
  readonly validUtf8: boolean;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

// Generated state is outside the source manifest and cannot be admitted by read/search.
function excludedEntry(atRoot: boolean, name: string): boolean {
  return ['.venv', '__pycache__', '.git', 'node_modules', '.slop-loop'].includes(name) || (atRoot && ['.agent-work', '.pytest_cache', '.scratch', 'dist', 'coverage'].includes(name));
}

function eligibleEntryNames(root: string, dir: string, entries: readonly BoundedDirEntry[], excludedRealDir?: string): string[] {
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (excludedEntry(dir === root, entry.name)) continue;
    const full = join(dir, entry.name);
    if (excludedRealDir && (full === excludedRealDir || full.startsWith(excludedRealDir + sep))) continue;
    const rel = relative(root, full).split(sep).join('/');
    if (!isCanonicalRelativePath(rel) || isProtectedPath(rel) || isProtectedPathRef(rel)) continue;
    const kind = entry.isDirectory() ? 'd' : entry.isFile() ? 'f' : 'o';
    names.push(`${kind}:${entry.validUtf8 ? entry.name : entry.rawHex}`);
  }
  return names;
}

async function readDirEntriesBounded(dir: string, state: { entriesVisited: number }): Promise<BoundedDirEntry[]> {
  const entries: { entry: BoundedDirEntry; raw: Buffer }[] = [];
  let handle: AsyncIterable<{ name: Buffer | string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }>;
  try {
    handle = (await opendir(dir, { encoding: 'buffer' } as unknown as Parameters<typeof opendir>[1])) as unknown as AsyncIterable<{
      name: Buffer | string;
      isDirectory(): boolean;
      isFile(): boolean;
      isSymbolicLink(): boolean;
    }>;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR' || code === 'ENOENT') {
      throw new SnapshotDriftError(`Snapshot directory changed during capture: ${dir}`);
    }
    throw err;
  }
  try {
    for await (const entry of handle) {
      state.entriesVisited += 1;
      if (state.entriesVisited > MAX_SNAPSHOT_ENTRIES) {
        throw new SnapshotLimitError('Repository exceeds snapshot entry limit');
      }
      const raw = Buffer.isBuffer(entry.name) ? entry.name : Buffer.from(String(entry.name), 'utf8');
      const name = raw.toString('utf8');
      entries.push({
        raw,
        entry: {
          name,
          rawHex: raw.toString('hex'),
          validUtf8: Buffer.from(name, 'utf8').equals(raw),
          isDirectory: () => entry.isDirectory(),
          isFile: () => entry.isFile(),
          isSymbolicLink: () => entry.isSymbolicLink(),
        },
      });
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR' || code === 'ENOENT') {
      throw new SnapshotDriftError(`Snapshot directory changed during capture: ${dir}`);
    }
    throw err;
  }
  return entries.sort((a, b) => Buffer.compare(a.raw, b.raw)).map(item => item.entry);
}

async function collectContentDigests(
  root: string,
  dir: string,
  entriesOut: string[],
  manifest: Map<string, string>,
  state: {
    hasOmittedFiles: boolean;
    omittedFiles: Set<string>;
    totalHashedBytes: number;
    dirsVisited: number;
    entriesVisited: number;
    capturedFiles: CapturedFileMeta[];
    capturedDirs: CapturedDirMeta[];
  },
  excludedRealDir?: string,
): Promise<void> {
  let dirStat: Awaited<ReturnType<typeof lstat>>;
  try {
    dirStat = await lstat(dir);
  } catch (err) {
    if (isDriftErrno(err)) throw new SnapshotDriftError(`Snapshot directory disappeared: ${dir}`);
    throw err;
  }
  if (!dirStat.isDirectory()) {
    throw new SnapshotDriftError(`Snapshot directory changed type: ${dir}`);
  }
  state.dirsVisited += 1;
  if (state.dirsVisited > MAX_SNAPSHOT_DIRS) {
    throw new SnapshotLimitError('Repository exceeds snapshot directory limit');
  }
  const entries = await readDirEntriesBounded(dir, state);
  state.capturedDirs.push({
    dir,
    names: eligibleEntryNames(root, dir, entries, excludedRealDir),
    ino: dirStat.ino,
    dev: dirStat.dev,
    mtimeMs: dirStat.mtimeMs,
    ctimeMs: dirStat.ctimeMs,
  });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (!entry.validUtf8) {
      state.hasOmittedFiles = true;
      continue;
    }
    if (excludedEntry(dir === root, entry.name)) continue;
    const full = join(dir, entry.name);
    if (excludedRealDir && (full === excludedRealDir || full.startsWith(excludedRealDir + sep))) continue;
    const rel = relative(root, full).split(sep).join('/');
    if (!isCanonicalRelativePath(rel) || isProtectedPath(rel) || isProtectedPathRef(rel)) continue;
    if (entry.isDirectory()) {
      let realDir: string;
      try {
        realDir = await realpath(full);
      } catch (err) {
        if (isDriftErrno(err)) throw new SnapshotDriftError(`Snapshot directory disappeared: ${rel}`);
        throw err;
      }
      if (excludedRealDir && (realDir === excludedRealDir || realDir.startsWith(excludedRealDir + sep))) continue;
      if (!realDir.startsWith(root + sep) && realDir !== root) continue;
      await collectContentDigests(root, realDir, entriesOut, manifest, state, excludedRealDir);
    } else if (entry.isFile()) {
      if (entriesOut.length >= MAX_SNAPSHOT_FILES) {
        throw new SnapshotLimitError('Repository exceeds snapshot file limit');
      }
      let info: Awaited<ReturnType<typeof lstat>>;
      let realFile: string;
      try {
        info = await lstat(full);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        realFile = await realpath(full);
      } catch (err) {
        if (isDriftErrno(err)) throw new SnapshotDriftError(`Snapshot file disappeared: ${rel}`);
        throw err;
      }
      if (excludedRealDir && (realFile === excludedRealDir || realFile.startsWith(excludedRealDir + sep))) continue;
      const realRel = relative(root, realFile).split(sep).join('/');
      if ((!realFile.startsWith(root + sep) && realFile !== root) || !isCanonicalRelativePath(realRel) || isProtectedPath(realRel) || isProtectedPathRef(realRel)) {
        throw new Error(`Snapshot file escapes workspace containment: ${rel}`);
      }
      if (info.size > MAX_SNAPSHOT_HASH_BYTES) {
        throw new SnapshotLimitError(`Repository file exceeds snapshot hash limit: ${realRel}`);
      }
      let fh: Awaited<ReturnType<typeof open>>;
      try {
        fh = await open(realFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      } catch (err) {
        if (isDriftErrno(err)) throw new SnapshotDriftError(`Snapshot file disappeared: ${realRel}`);
        throw err;
      }
      let digest: string;
      let totalBytes = 0;
      let capturedMeta: CapturedFileMeta;
      try {
        const fdStat = await fh.stat();
        if (!fdStat.isFile() || fdStat.ino !== info.ino || fdStat.dev !== info.dev) {
          throw new SnapshotDriftError(`Snapshot file changed during open: ${realRel}`);
        }
        if (fdStat.size > MAX_SNAPSHOT_HASH_BYTES) {
          throw new SnapshotLimitError(`Repository file exceeds snapshot hash limit: ${realRel}`);
        }
        const hasher = createHash('sha256');
        const buf = Buffer.allocUnsafe(65536);
        for (;;) {
          const { bytesRead } = await fh.read(buf, 0, buf.length, totalBytes);
          if (bytesRead <= 0) break;
          totalBytes += bytesRead;
          state.totalHashedBytes += bytesRead;
          if (totalBytes > MAX_SNAPSHOT_HASH_BYTES || state.totalHashedBytes > MAX_SNAPSHOT_TOTAL_BYTES) {
            throw new SnapshotLimitError(`Repository file exceeds snapshot hash limit: ${realRel}`);
          }
          hasher.update(buf.subarray(0, bytesRead));
        }
        digest = hasher.digest('hex');
        capturedMeta = { path: realFile, ino: fdStat.ino, dev: fdStat.dev, size: fdStat.size, mtimeMs: fdStat.mtimeMs, ctimeMs: fdStat.ctimeMs };
      } finally {
        await fh.close();
      }
      state.capturedFiles.push(capturedMeta);
      entriesOut.push(`${realRel}:${digest}`);
      if (totalBytes <= MAX_SNAPSHOT_FILE_BYTES) {
        manifest.set(realRel, digest);
      } else {
        state.hasOmittedFiles = true;
        state.omittedFiles.add(realRel);
      }
    }
  }
}

async function readRootIdentity(resolved: string): Promise<{ rootStat: Awaited<ReturnType<typeof lstat>>; realRoot: string }> {
  let rootStat: Awaited<ReturnType<typeof lstat>>;
  let realRoot: string;
  let realRootStat: Awaited<ReturnType<typeof lstat>>;
  try {
    rootStat = await lstat(resolved);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new SnapshotDriftError(`Repository root is not a directory: ${resolved}`);
    }
    realRoot = await realpath(resolved);
    realRootStat = await lstat(realRoot);
  } catch (err) {
    if (isDriftErrno(err)) {
      throw new SnapshotDriftError(`Repository root changed or disappeared: ${resolved}`);
    }
    throw err;
  }
  if (!realRootStat.isDirectory() || realRootStat.ino !== rootStat.ino || realRootStat.dev !== rootStat.dev) {
    throw new SnapshotDriftError(`Repository root changed during capture: ${resolved}`);
  }
  return { rootStat, realRoot };
}

export async function captureRepositorySnapshot(repoRoot: string, storeRoot?: string): Promise<CapturedRepositorySnapshot> {
  const entriesOut: string[] = [];
  const manifest = new Map<string, string>();
  const state = {
    hasOmittedFiles: false,
    omittedFiles: new Set<string>(),
    totalHashedBytes: 0,
    dirsVisited: 0,
    entriesVisited: 0,
    capturedFiles: [] as CapturedFileMeta[],
    capturedDirs: [] as CapturedDirMeta[],
  };
  const resolved = resolve(repoRoot);
  if (!existsSync(resolved)) {
    throw new SnapshotDriftError(`Repository root does not exist: ${resolved}`);
  }
  const { rootStat, realRoot } = await readRootIdentity(resolved);
  const realStore = storeRoot ? await resolveCanonicalPath(storeRoot) : undefined;
  if (realStore && (realRoot === realStore || realRoot.startsWith(realStore + sep))) {
    throw new Error('storeRoot cannot contain repoRoot');
  }
  await collectContentDigests(realRoot, realRoot, entriesOut, manifest, state, realStore);
  const verifyState = { entriesVisited: 0 };
  for (const dirEntry of state.capturedDirs) {
    let postDirStat: Awaited<ReturnType<typeof lstat>>;
    try {
      postDirStat = await lstat(dirEntry.dir);
    } catch (err) {
      if (isDriftErrno(err)) throw new SnapshotDriftError(`Snapshot directory disappeared: ${dirEntry.dir}`);
      throw err;
    }
    if (!postDirStat.isDirectory() || postDirStat.ino !== dirEntry.ino || postDirStat.dev !== dirEntry.dev || postDirStat.mtimeMs !== dirEntry.mtimeMs || postDirStat.ctimeMs !== dirEntry.ctimeMs) {
      throw new SnapshotDriftError(`Snapshot directory changed during capture: ${dirEntry.dir}`);
    }
    const rawEntries = await readDirEntriesBounded(dirEntry.dir, verifyState);
    const currentNames = eligibleEntryNames(realRoot, dirEntry.dir, rawEntries, realStore);
    if (currentNames.length !== dirEntry.names.length || currentNames.some((n, idx) => n !== dirEntry.names[idx])) {
      throw new SnapshotDriftError(`Snapshot directory changed during capture: ${dirEntry.dir}`);
    }
  }
  for (const meta of state.capturedFiles) {
    let postStat: Awaited<ReturnType<typeof lstat>>;
    try {
      postStat = await lstat(meta.path);
    } catch (err) {
      if (isDriftErrno(err)) {
        throw new SnapshotDriftError(`Snapshot file disappeared during capture: ${meta.path}`);
      }
      throw err;
    }
    if (!postStat.isFile() || postStat.ino !== meta.ino || postStat.dev !== meta.dev || postStat.size !== meta.size || postStat.mtimeMs !== meta.mtimeMs || postStat.ctimeMs !== meta.ctimeMs) {
      throw new SnapshotDriftError(`Snapshot file changed during capture: ${meta.path}`);
    }
  }
  const postRoot = await readRootIdentity(resolved);
  if (postRoot.rootStat.ino !== rootStat.ino || postRoot.rootStat.dev !== rootStat.dev || postRoot.realRoot !== realRoot) {
    throw new SnapshotDriftError(`Repository root changed during capture: ${resolved}`);
  }
  return {
    digest: sha256Text(entriesOut.length > 0 ? entriesOut.join('\n') : realRoot),
    manifest,
    hasOmittedFiles: state.hasOmittedFiles,
    omittedFiles: state.omittedFiles,
  };
}

export async function resolveSnapshotDigest(repoRoot: string, storeRoot?: string): Promise<string> {
  return (await captureRepositorySnapshot(repoRoot, storeRoot)).digest;
}
