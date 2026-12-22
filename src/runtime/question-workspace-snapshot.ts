/** Read-only Host-Sealed Verified Snapshot Owner for local workspaces without git commit or OS locks. */
import { randomUUID } from 'node:crypto';
import type { RepositoryBindingV1, SourceManifestEntryV1, SourceSnapshotV1 } from '../contracts/questions/contracts.ts';
import { computeCanonicalSha256, isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import { computeFileDigest, containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { activeControl, computeSourceManifestDigest, decodeFile, sameBinding } from '../foundation/question-repository-primitives.ts';
import type {
  QuestionRepositoryBindingPort,
  QuestionRepositoryOperationControl,
  TrustedQuestionRepositorySnapshotLease,
  TrustedQuestionRepositorySnapshotPort,
} from '../foundation/repository-types.ts';

const EXCLUDED_DIRS = new Set(['.git', '__pycache__', '.venv', 'node_modules']);
const DEFAULT_MAX_FILE_BYTES = 1_048_576;
const DEFAULT_MAX_FILES = 2_000;
const DEFAULT_MAX_ENTRIES = 20_000;
const DEFAULT_MAX_SCAN_BYTES = 67_108_864;

export interface QuestionWorkspaceSnapshotOwnerOptions {
  readonly repositoryId: string;
  readonly workspaceId: string;
  readonly policyDigest: string;
  readonly filesystem: WorkspaceFilesystemPort;
  readonly maxFileBytes?: number;
  readonly maxFiles?: number;
  readonly maxEntries?: number;
  readonly maxScanBytes?: number;
  /** Optional test seam invoked between stability pass 1 and pass 2 to simulate concurrent edits. */
  readonly beforePass2?: () => Promise<void> | void;
}

export interface QuestionWorkspaceSnapshotOwner {
  readonly bindingPort: QuestionRepositoryBindingPort;
  readonly snapshotPort: TrustedQuestionRepositorySnapshotPort;
  inspectBinding(control?: QuestionRepositoryOperationControl): Promise<RepositoryBindingV1>;
  revoke(): void;
}

interface SealedEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly size: number;
}

type ScanResult =
  | { readonly ok: true; readonly entries: readonly SealedEntry[]; readonly scannedFiles: number; readonly scannedBytes: number }
  | { readonly ok: false; readonly status: 'cancelled' | 'exhausted' | 'unavailable'; readonly reasonCode: 'cancelled' | 'deadline' | 'scan-limit' | 'snapshot-unavailable' };

function controlTimeout(control: QuestionRepositoryOperationControl): { readonly ok: false; readonly status: 'cancelled' | 'exhausted'; readonly reasonCode: 'cancelled' | 'deadline' } | undefined {
  const active = activeControl(control);
  if (!active) return undefined;
  return active.status === 'cancelled' ? { ok: false, status: 'cancelled', reasonCode: 'cancelled' } : { ok: false, status: 'exhausted', reasonCode: 'deadline' };
}

function defaultControl(): QuestionRepositoryOperationControl {
  return { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 60_000 };
}

function computeBindingFromEntries(
  repositoryId: string,
  workspaceId: string,
  policyDigest: string,
  entries: readonly SealedEntry[],
): {
  readonly manifest: readonly SourceManifestEntryV1[];
  readonly manifestDigest: string;
  readonly binding: RepositoryBindingV1;
} {
  const manifest = Object.freeze(entries.map(entry => Object.freeze({ path: entry.path, originalByteDigest: entry.digest })));
  const manifestDigest = computeSourceManifestDigest(manifest);
  const revisionDigest = computeCanonicalSha256(entries.map(entry => `${entry.path}\0${entry.digest}\n`).join(''));
  const binding = Object.freeze({ repositoryId, workspaceId, revisionDigest, policyDigest });
  return { manifest, manifestDigest, binding };
}

/** Creates a read-only Host-Sealed Verified Snapshot Owner over WorkspaceFilesystemPort. */
export function createQuestionWorkspaceSnapshotOwner(options: QuestionWorkspaceSnapshotOwnerOptions): QuestionWorkspaceSnapshotOwner {
  if (
    !options ||
    typeof options.repositoryId !== 'string' ||
    !options.repositoryId.trim() ||
    typeof options.workspaceId !== 'string' ||
    !options.workspaceId.trim() ||
    typeof options.policyDigest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/u.test(options.policyDigest) ||
    !(options.filesystem instanceof WorkspaceFilesystemPort)
  ) {
    throw new TypeError('INVALID_WORKSPACE_SNAPSHOT_OPTIONS');
  }
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxScanBytes = options.maxScanBytes ?? DEFAULT_MAX_SCAN_BYTES;
  if (![maxFileBytes, maxFiles, maxEntries, maxScanBytes].every(v => Number.isSafeInteger(v) && v > 0)) {
    throw new TypeError('INVALID_WORKSPACE_SNAPSHOT_LIMITS');
  }
  const { repositoryId, workspaceId, policyDigest, filesystem, beforePass2 } = options;
  let revoked = false;
  let activeBinding: RepositoryBindingV1 | undefined;
  const activeLeases = new Set<{ close(): Promise<void> }>();

  async function collectEligiblePaths(
    control: QuestionRepositoryOperationControl,
    entryLimit: number,
  ): Promise<
    | { readonly ok: true; readonly paths: readonly string[] }
    | { readonly ok: false; readonly status: 'cancelled' | 'exhausted' | 'unavailable'; readonly reasonCode: 'cancelled' | 'deadline' | 'scan-limit' | 'snapshot-unavailable' }
  > {
    const paths: string[] = [];
    const queue = [''];
    let seenEntries = 0;
    while (queue.length > 0) {
      const stopped = controlTimeout(control);
      if (stopped) return stopped;
      const dir = queue.shift();
      if (dir === undefined) break;
      const remainingEntries = entryLimit - seenEntries;
      if (remainingEntries <= 0) return { ok: false, status: 'exhausted', reasonCode: 'scan-limit' };
      const children = await filesystem.readDirBounded(dir, remainingEntries, control);
      seenEntries += children.length;
      for (const child of children) {
        const stoppedChild = controlTimeout(control);
        if (stoppedChild) return stoppedChild;
        if (child.isSymbolicLink) continue;
        const rel = dir === '' ? child.name : `${dir}/${child.name}`;
        if (!isCanonicalRelativePath(rel) || isProtectedPath(rel)) continue;
        if (child.isDirectory) {
          if (!EXCLUDED_DIRS.has(child.name)) queue.push(rel);
          continue;
        }
        if (child.isFile) paths.push(rel);
      }
    }
    paths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { ok: true, paths };
  }

  function isTimeoutError(error: unknown): 'cancelled' | 'deadline' | undefined {
    if (!(error instanceof Error)) return undefined;
    if (error.message.startsWith('CANCELLED') || error.message.startsWith('ABORT')) return 'cancelled';
    if (error.message.startsWith('DEADLINE')) return 'deadline';
    return undefined;
  }

  async function resolveSafePath(rel: string, control: QuestionRepositoryOperationControl): Promise<string | null> {
    try {
      return await filesystem.realpath(rel, control);
    } catch (error) {
      if (isTimeoutError(error) || controlTimeout(control)) throw error;
      return null;
    }
  }

  async function readVerifiedFile(rel: string, control: QuestionRepositoryOperationControl): Promise<SealedEntry | null> {
    const stat = await filesystem.lstat(rel, control);
    if (!stat.isFile || stat.isSymbolicLink || stat.size > maxFileBytes) return null;
    const resolved = await resolveSafePath(rel, control);
    if (resolved !== rel) return null;
    const bytes = await filesystem.readBytes(rel, maxFileBytes, control);
    const decoded = decodeFile(bytes);
    if (decoded === undefined || containsProtectedContent(decoded)) return null;
    return { path: rel, bytes: Uint8Array.from(bytes), digest: computeFileDigest(bytes), size: bytes.byteLength };
  }

  async function readVerifiedPass(control: QuestionRepositoryOperationControl, limits: Readonly<{ maxFiles: number; maxBytes: number }>, chargeWork: boolean): Promise<ScanResult> {
    const collected = await collectEligiblePaths(control, maxEntries);
    if (!collected.ok) return collected;
    const entries: SealedEntry[] = [];
    let scannedFiles = 0;
    let scannedBytes = 0;
    for (const rel of collected.paths) {
      const stopped = controlTimeout(control);
      if (stopped) return stopped;
      const stat = await filesystem.lstat(rel, control);
      if (!stat.isFile || stat.isSymbolicLink || stat.size > maxFileBytes) continue;
      if (entries.length >= limits.maxFiles) return { ok: false, status: 'exhausted', reasonCode: 'scan-limit' };
      if (scannedBytes + stat.size > limits.maxBytes) return { ok: false, status: 'exhausted', reasonCode: 'scan-limit' };
      if (chargeWork && control.work && !control.work.charge({ scannedFiles: 1, scannedBytes: Math.max(1, stat.size) })) {
        return { ok: false, status: 'exhausted', reasonCode: 'scan-limit' };
      }
      scannedFiles += 1;
      scannedBytes += Math.max(1, stat.size);
      const entry = await readVerifiedFile(rel, control);
      if (entry) entries.push(entry);
    }
    return { ok: true, entries, scannedFiles, scannedBytes };
  }

  async function verifyPass2(pass1: readonly SealedEntry[], control: QuestionRepositoryOperationControl): Promise<boolean> {
    const pass2Paths = await collectEligiblePaths(control, maxEntries);
    if (!pass2Paths.ok) {
      if (pass2Paths.reasonCode === 'cancelled' || pass2Paths.reasonCode === 'deadline') throw new Error(pass2Paths.reasonCode.toUpperCase());
      return false;
    }
    const pass1Map = new Map(pass1.map(item => [item.path, item]));
    let matchedCount = 0;
    for (const rel of pass2Paths.paths) {
      const stopped = controlTimeout(control);
      if (stopped) throw new Error(stopped.reasonCode.toUpperCase());
      const entry = await readVerifiedFile(rel, control);
      if (!entry) continue;
      matchedCount += 1;
      const prior = pass1Map.get(rel);
      if (!prior || prior.size !== entry.size || entry.digest !== prior.digest) return false;
    }
    return matchedCount === pass1.length;
  }

  async function inspectBinding(control: QuestionRepositoryOperationControl = defaultControl()): Promise<RepositoryBindingV1> {
    if (revoked) throw new Error('WORKSPACE_SNAPSHOT_REVOKED');
    const scan = await readVerifiedPass(control, { maxFiles, maxBytes: maxScanBytes }, false);
    if (!scan.ok) throw new Error(`WORKSPACE_SNAPSHOT_${scan.reasonCode.toUpperCase()}`);
    const computed = computeBindingFromEntries(repositoryId, workspaceId, policyDigest, scan.entries);
    activeBinding = computed.binding;
    return computed.binding;
  }

  async function acquire(request: {
    readonly binding: RepositoryBindingV1;
    readonly admissionLimits: Readonly<{ maxFiles: number; maxBytes: number; maxElapsedMs: number }>;
    readonly control: QuestionRepositoryOperationControl;
  }): Promise<unknown> {
    if (revoked) return { status: 'denied', reasonCode: 'read-not-authorized' };
    const stopped = controlTimeout(request.control);
    if (stopped) return stopped;
    const effectiveMaxFiles = Math.min(maxFiles, request.admissionLimits.maxFiles);
    const effectiveMaxBytes = Math.min(maxScanBytes, request.admissionLimits.maxBytes);
    let pass1: ScanResult;
    try {
      pass1 = await readVerifiedPass(request.control, { maxFiles: effectiveMaxFiles, maxBytes: effectiveMaxBytes }, true);
    } catch (error) {
      const timed = controlTimeout(request.control);
      if (timed) return { status: timed.status, reasonCode: timed.reasonCode };
      const errReason = isTimeoutError(error);
      if (errReason === 'cancelled') return { status: 'cancelled', reasonCode: 'cancelled' };
      if (errReason === 'deadline') return { status: 'exhausted', reasonCode: 'deadline' };
      return { status: 'unavailable', reasonCode: 'snapshot-unavailable' };
    }
    if (!pass1.ok) return { status: pass1.status, reasonCode: pass1.reasonCode };
    if (beforePass2) await beforePass2();
    let stable: boolean;
    try {
      stable = await verifyPass2(pass1.entries, request.control);
    } catch (error) {
      const timed = controlTimeout(request.control);
      if (timed) return { status: timed.status, reasonCode: timed.reasonCode };
      const errReason = isTimeoutError(error);
      if (errReason === 'cancelled') return { status: 'cancelled', reasonCode: 'cancelled' };
      if (errReason === 'deadline') return { status: 'exhausted', reasonCode: 'deadline' };
      return { status: 'unavailable', reasonCode: 'snapshot-unavailable' };
    }
    if (!stable) return { status: 'unavailable', reasonCode: 'snapshot-unavailable' };
    const { manifest, manifestDigest, binding } = computeBindingFromEntries(repositoryId, workspaceId, policyDigest, pass1.entries);
    if (!sameBinding(binding, request.binding)) return { status: 'stale', reasonCode: 'binding-mismatch' };
    activeBinding = binding;
    const sealed = new Map<string, Uint8Array>(pass1.entries.map(entry => [entry.path, entry.bytes]));
    let leaseClosed = false;
    if (!Number.isFinite(request.admissionLimits.maxElapsedMs) || request.admissionLimits.maxElapsedMs < 1) {
      return { status: 'unavailable', reasonCode: 'snapshot-unavailable' };
    }
    const effectiveMaxElapsedMs = Math.max(1, Math.floor(request.admissionLimits.maxElapsedMs));
    const snapshotId =
      'ws-' +
      computeCanonicalSha256({
        repositoryId,
        workspaceId,
        revisionDigest: binding.revisionDigest,
        policyDigest: binding.policyDigest,
        manifestDigest,
      }).slice(7, 39);
    const snapshot: SourceSnapshotV1 = Object.freeze({
      snapshotId,
      binding,
      manifest,
      manifestDigest,
      acquisitionId: `acq-${randomUUID()}`,
      admissionLimits: Object.freeze({
        maxFiles: effectiveMaxFiles,
        maxBytes: effectiveMaxBytes,
        maxElapsedMs: effectiveMaxElapsedMs,
      }),
    });
    const lease: TrustedQuestionRepositorySnapshotLease & { close(): Promise<void> } = {
      snapshot,
      async readFile(canonicalPath: string, readMaxBytes: number, control: QuestionRepositoryOperationControl) {
        if (revoked || leaseClosed) return { status: 'unreadable', scannedBytes: 0 };
        const stoppedRead = controlTimeout(control);
        if (stoppedRead) return { status: 'unreadable', scannedBytes: 0 };
        const bytes = sealed.get(canonicalPath);
        if (!bytes) return { status: 'unreadable', scannedBytes: 0 };
        if (bytes.byteLength > readMaxBytes) return { status: 'oversized', scannedBytes: readMaxBytes + 1 };
        return { status: 'ok', bytes: Uint8Array.from(bytes), scannedBytes: bytes.byteLength };
      },
      async close() {
        leaseClosed = true;
        sealed.clear();
        activeLeases.delete(lease);
      },
    };
    activeLeases.add(lease);
    return lease;
  }

  async function checkBinding(expected: RepositoryBindingV1, control: QuestionRepositoryOperationControl) {
    if (revoked) return { status: 'denied' as const };
    const stopped = controlTimeout(control);
    if (stopped) return { status: 'unavailable' as const };
    if (!activeBinding) {
      try {
        await inspectBinding(control);
      } catch {
        return { status: 'unavailable' as const };
      }
    }
    if (!activeBinding) return { status: 'unavailable' as const };
    return sameBinding(expected, activeBinding) ? { status: 'ok' as const, binding: activeBinding } : { status: 'stale' as const };
  }

  return Object.freeze({
    bindingPort: Object.freeze({ checkBinding, checkBindingBounded: checkBinding }),
    snapshotPort: Object.freeze({ acquireSnapshot: acquire, acquireSnapshotBounded: acquire }),
    inspectBinding,
    revoke() {
      revoked = true;
      for (const lease of activeLeases) void lease.close();
      activeLeases.clear();
    },
  });
}
