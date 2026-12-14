import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import { isProtectedPathRef, isProtectedPayload } from '../foundation/telemetry.ts';
import type { AssessmentPorts, OperationContext } from './assessment-ports.ts';
import { sha256Text, type Evidence, type Invocation } from './contracts.ts';
import type { ExcerptAdmission } from './intake.ts';
import { projectFoundationFinding } from './shared-adapters.ts';

const MAX_READ_BYTES = 8192;
const MAX_LOCATOR_FILE_BYTES = 256 * 1024;
const MAX_SEARCH_FILES = 200;

export interface UC01RealRepositoryOptions {
  readonly report?: string | undefined;
  readonly repoRoot: string;
  readonly repositoryId: string;
  readonly snapshotDigest: string;
  readonly excerptStore?: Map<string, string> | undefined;
  readonly verifySnapshot?: (() => Promise<boolean>) | undefined;
  readonly snapshotManifest?: ReadonlyMap<string, string> | undefined;
  readonly snapshotHasOmittedFiles?: boolean | undefined;
  readonly snapshotOmittedFiles?: ReadonlySet<string> | undefined;
}

const MAX_SEARCH_DIRS = 512;
const MAX_SEARCH_ENTRIES = 4096;

function collectSafeFiles(root: string, dir: string, out: string[], state = { dirsVisited: 0, entriesVisited: 0 }): boolean {
  state.dirsVisited += 1;
  if (state.dirsVisited > MAX_SEARCH_DIRS) {
    return true;
  }
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    state.entriesVisited += 1;
    if (state.entriesVisited > MAX_SEARCH_ENTRIES) {
      return true;
    }
    if (entry.isSymbolicLink()) continue;
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.slop-loop') continue;
    const full = join(dir, entry.name);
    const rel = relative(root, full).split(sep).join('/');
    if (!isCanonicalRelativePath(rel) || isProtectedPath(rel) || isProtectedPathRef(rel)) continue;
    if (entry.isDirectory()) {
      const realDir = existsSync(full) ? realpathSync(full) : '';
      if (!realDir || (!realDir.startsWith(root + sep) && realDir !== root)) continue;
      if (collectSafeFiles(root, realDir, out, state)) {
        return true;
      }
    } else if (entry.isFile()) {
      if (out.length >= MAX_SEARCH_FILES) {
        return true;
      }
      out.push(rel);
    }
  }
  return false;
}

function readBoundedContainedFile(
  repoRoot: string,
  relPath: string,
): { ok: true; content: string; rawBytes: Buffer; realRel: string } | { ok: false; failure: { kind: 'failure'; status: 'denied' | 'not-found'; reasonCode: string; eventRef: 'foundation-read' } } {
  if (!isCanonicalRelativePath(relPath) || isProtectedPath(relPath) || isProtectedPathRef(relPath)) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'protected-read-path', eventRef: 'foundation-read' } };
  }
  const absPath = resolve(repoRoot, relPath);
  if (!absPath.startsWith(repoRoot + sep) && absPath !== repoRoot) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'path-escape', eventRef: 'foundation-read' } };
  }
  let lstat: ReturnType<typeof lstatSync> | undefined;
  try {
    lstat = lstatSync(absPath, { throwIfNoEntry: false });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') {
      return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
    }
    throw err;
  }
  if (!lstat) {
    return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
  }
  if (lstat.isSymbolicLink()) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'symlink-not-allowed', eventRef: 'foundation-read' } };
  }
  if (!lstat.isFile()) {
    return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
  }
  let realTarget: string;
  try {
    realTarget = realpathSync(absPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
    }
    throw err;
  }
  const realRel = relative(repoRoot, realTarget).split(sep).join('/');
  if ((!realTarget.startsWith(repoRoot + sep) && realTarget !== repoRoot) || !isCanonicalRelativePath(realRel) || isProtectedPath(realRel) || isProtectedPathRef(realRel)) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'path-escape', eventRef: 'foundation-read' } };
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = openSync(realTarget, flags);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
    }
    if (code === 'ELOOP') {
      return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'symlink-not-allowed', eventRef: 'foundation-read' } };
    }
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
    }
    if (stat.size > MAX_LOCATOR_FILE_BYTES) {
      return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'file-too-large', eventRef: 'foundation-read' } };
    }
    const buffer = Buffer.allocUnsafe(MAX_LOCATOR_FILE_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const bytesRead = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    if (offset > MAX_LOCATOR_FILE_BYTES) {
      return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'file-too-large', eventRef: 'foundation-read' } };
    }
    const rawBytes = buffer.subarray(0, offset);
    return { ok: true, content: rawBytes.toString('utf8'), rawBytes, realRel };
  } finally {
    closeSync(fd);
  }
}

export function createUC01RealRepositoryAdapter(options: UC01RealRepositoryOptions): Pick<AssessmentPorts, 'readEvidence' | 'searchEvidence'> & ExcerptAdmission {
  const resolvedRoot = resolve(options.repoRoot);
  const repoRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot;
  const excerptStore = options.excerptStore ?? new Map<string, string>();
  let seq = 0;

  const buildFinding = (
    relPath: string,
    rawText: string,
    startLine: number,
    endLine: number,
    limits: OperationContext['limits'],
    maxBytes: number,
    explicitFileDigest?: string,
    targetExcerptStore: Map<string, string> = excerptStore,
    partial = false,
  ): unknown => {
    const rawBuf = Buffer.from(rawText, 'utf8');
    const truncated = rawBuf.byteLength > maxBytes;
    let cutBytes = maxBytes;
    while (truncated && cutBytes > 0 && ((rawBuf[cutBytes] ?? 0) & 0xc0) === 0x80) {
      cutBytes -= 1;
    }
    const boundedExcerpt = truncated ? rawBuf.subarray(0, cutBytes).toString('utf8') : rawText;
    if (!boundedExcerpt.trim()) {
      return { kind: 'failure', status: 'denied', reasonCode: 'empty-excerpt', eventRef: 'foundation-read' };
    }
    if (isProtectedPayload(boundedExcerpt)) {
      return { kind: 'failure', status: 'denied', reasonCode: 'protected-content', eventRef: 'foundation-read' };
    }
    const safeExcerptRef = `uc01-excerpt-${++seq}-${sha256Text(boundedExcerpt).slice(0, 12)}`;
    targetExcerptStore.set(safeExcerptRef, boundedExcerpt);
    const fileDigest = explicitFileDigest ?? sha256Text(rawText);
    return projectFoundationFinding(
      {
        path: relPath,
        revisionDigest: options.snapshotDigest,
        boundedExcerpt,
        resultCount: 1,
        truncated: truncated || partial,
      },
      {
        location: {
          repositoryId: options.repositoryId,
          snapshotDigest: options.snapshotDigest,
          path: relPath,
          fileDigest,
          startLine,
          endLine: truncated ? startLine + boundedExcerpt.split(/\r?\n/u).length - 1 : endLine,
        },
        safeExcerptRef,
        excerptDigest: sha256Text(boundedExcerpt),
        provenance: 'real',
      },
      {
        repositoryId: options.repositoryId,
        repositorySnapshotDigest: options.snapshotDigest,
        limits: { ...limits, inputBytes: maxBytes },
      },
    );
  };

  return {
    async readEvidence(context, _admission, relPath): Promise<unknown> {
      if (options.verifySnapshot && !(await options.verifySnapshot())) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'foundation-read' };
      }
      if (options.snapshotManifest && !options.snapshotManifest.has(relPath)) {
        if (options.snapshotOmittedFiles?.has(relPath)) {
          return { kind: 'failure', status: 'denied', reasonCode: 'file-too-large', eventRef: 'foundation-read' };
        }
        return { kind: 'failure', status: 'denied', reasonCode: 'path-not-in-snapshot', eventRef: 'foundation-read' };
      }
      const opened = readBoundedContainedFile(repoRoot, relPath);
      if (!opened.ok) {
        if (
          (opened.failure.reasonCode === 'file-not-found' ||
            opened.failure.reasonCode === 'file-too-large' ||
            opened.failure.reasonCode === 'symlink-not-allowed' ||
            opened.failure.reasonCode === 'path-escape') &&
          options.snapshotManifest?.has(relPath)
        ) {
          return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'foundation-read' };
        }
        return opened.failure;
      }
      const fileDigest = createHash('sha256').update(opened.rawBytes).digest('hex');
      if (options.snapshotManifest) {
        const expectedDigest = options.snapshotManifest.get(relPath);
        if (opened.realRel !== relPath || !expectedDigest || expectedDigest !== fileDigest) {
          return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'foundation-read' };
        }
      }
      const lines = opened.content.split(/\r?\n/u);
      const maxBytes = Math.min(context.limits.inputBytes, MAX_READ_BYTES);
      // Prefer a contiguous window around a reported diagnostic. Never redact or splice source lines.
      const symbols = options.report?.match(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/gu)?.slice(0, 8) ?? [];
      const index = lines.findIndex(line => symbols.some(symbol => line.includes(symbol)));
      const start = index < 0 ? 0 : Math.max(0, index - 3);
      const text = index < 0 ? opened.content : lines.slice(start, index + 3).join('\n');
      const end = start + text.split(/\r?\n/u).length;
      const finding = buildFinding(opened.realRel, text, start + 1, end, context.limits, maxBytes, fileDigest, excerptStore, start > 0 || end < lines.length);
      if (finding && typeof finding === 'object' && 'kind' in finding && (finding as { kind: unknown }).kind === 'failure') {
        return finding;
      }
      return { kind: 'read', finding };
    },

    async searchEvidence(context, _admission, query): Promise<unknown> {
      if (options.verifySnapshot && !(await options.verifySnapshot())) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'foundation-search' };
      }
      if (typeof query !== 'string' || !query.trim() || isProtectedPayload(query)) {
        return { kind: 'failure', status: 'invalid-input', reasonCode: 'invalid-search-query', eventRef: 'foundation-search' };
      }
      const files: string[] = [];
      let truncated = Boolean(options.snapshotHasOmittedFiles);
      if (options.snapshotManifest) {
        // Keep the scan bounded, but prefer source and root files over generated metadata and documentation.
        const rank = (path: string): number => (!path.includes('/') ? 0 : path.startsWith('src/cli/') ? 1 : path.startsWith('src/') ? 2 : 3);
        for (const key of [...options.snapshotManifest.keys()].sort((a, b) => rank(a) - rank(b))) {
          if (files.length >= (options.verifySnapshot ? 2000 : MAX_SEARCH_FILES)) {
            truncated = true;
            break;
          }
          files.push(key);
        }
      } else if (existsSync(repoRoot)) {
        truncated = collectSafeFiles(repoRoot, repoRoot, files);
      }
      const needle = query.trim().toLowerCase();
      const maxResults = context.limits.searchResults;
      const maxBytes = Math.min(context.limits.inputBytes, 2048);
      const findings: unknown[] = [];
      const stagedExcerpts = new Map<string, string>();

      for (const relPath of files) {
        const opened = readBoundedContainedFile(repoRoot, relPath);
        if (!opened.ok) {
          if (options.snapshotManifest) {
            return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'foundation-search' };
          }
          if (opened.failure.reasonCode === 'file-too-large') {
            truncated = true;
          }
          continue;
        }
        const fileDigest = createHash('sha256').update(opened.rawBytes).digest('hex');
        if (options.snapshotManifest) {
          const expectedDigest = options.snapshotManifest.get(relPath);
          if (opened.realRel !== relPath || !expectedDigest || expectedDigest !== fileDigest) {
            return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'foundation-search' };
          }
        }
        const lines = opened.content.split(/\r?\n/u);
        // Prefer definitions to imports and interface declarations.
        const definition = lines.findIndex(line => line.toLowerCase().includes(needle + ' ='));
        const idx = definition >= 0 ? definition : lines.findIndex(line => line.toLowerCase().includes(needle));
        if (idx === -1) continue;
        if (findings.length >= maxResults) {
          truncated = true;
          break;
        }
        const matchedLine = lines[idx] ?? '';
        const matchCharPos = matchedLine.toLowerCase().indexOf(needle);
        const matchEndChar = matchCharPos >= 0 ? matchCharPos + needle.length : 0;
        const matchText = matchedLine.slice(Math.max(0, matchCharPos), matchEndChar);
        if (Buffer.byteLength(matchText, 'utf8') > maxBytes) {
          truncated = true;
          continue;
        }
        let startLine = idx + 1;
        let endLine = idx + 1;
        let snippet = matchedLine;
        if (Buffer.byteLength(matchedLine, 'utf8') > maxBytes) {
          const lineBuf = Buffer.from(matchedLine, 'utf8');
          const matchStartByte = Buffer.byteLength(matchedLine.slice(0, Math.max(0, matchCharPos)), 'utf8');
          const matchEndByte = matchStartByte + Buffer.byteLength(matchText, 'utf8');
          const halfWindow = Math.floor(maxBytes / 2);
          let winStart = Math.max(0, Math.min(matchStartByte, Math.floor((matchStartByte + matchEndByte) / 2) - halfWindow));
          let winEnd = Math.min(lineBuf.byteLength, winStart + maxBytes);
          if (winEnd < matchEndByte) {
            winEnd = matchEndByte;
            winStart = Math.max(0, winEnd - maxBytes);
          }
          while (winStart < winEnd && ((lineBuf[winStart] ?? 0) & 0xc0) === 0x80) winStart += 1;
          while (winEnd > winStart && winEnd < lineBuf.byteLength && ((lineBuf[winEnd] ?? 0) & 0xc0) === 0x80) winEnd -= 1;
          snippet = lineBuf.subarray(winStart, winEnd).toString('utf8');
        } else {
          const windowLines: number[] = [idx];
          let totalWindowBytes = Buffer.byteLength(matchedLine, 'utf8');
          for (let prev = idx - 1; prev >= Math.max(0, idx - 3); prev--) {
            const prevBytes = Buffer.byteLength(lines[prev] ?? '', 'utf8') + 1;
            if (totalWindowBytes + prevBytes <= maxBytes) {
              windowLines.unshift(prev);
              totalWindowBytes += prevBytes;
            } else break;
          }
          for (let next = idx + 1; next <= Math.min(lines.length - 1, idx + 2); next += 1) {
            const nextBytes = Buffer.byteLength(lines[next] ?? '', 'utf8') + 1;
            if (totalWindowBytes + nextBytes > maxBytes) break;
            windowLines.push(next);
            totalWindowBytes += nextBytes;
          }
          startLine = (windowLines[0] ?? idx) + 1;
          endLine = (windowLines[windowLines.length - 1] ?? idx) + 1;
          snippet = lines.slice(startLine - 1, endLine).join('\n');
        }
        if (!isCanonicalRelativePath(opened.realRel) || startLine < 1 || endLine < startLine || !options.repositoryId.trim() || !snippet.toLowerCase().includes(needle)) {
          truncated = true;
          continue;
        }
        const finding = buildFinding(opened.realRel, snippet, startLine, endLine, context.limits, maxBytes, fileDigest, stagedExcerpts);
        if (finding && typeof finding === 'object' && !('kind' in finding && (finding as { kind: unknown }).kind === 'failure')) {
          findings.push(finding);
        } else {
          truncated = true;
        }
      }
      for (const [k, v] of stagedExcerpts) {
        excerptStore.set(k, v);
      }
      return { kind: 'search', findings, truncated };
    },

    resolveExcerpt(evidence: Evidence): unknown {
      return excerptStore.get(evidence.safeExcerptRef);
    },
  };
}

export function buildUC01IntakeEvidence(invocation: Pick<Invocation, 'invocationId' | 'issue' | 'answers' | 'suppliedEvidence'>, excerptStore: Map<string, string>): readonly Evidence[] {
  const reportText = invocation.issue.originalReport;
  const reportRef = `${invocation.invocationId}:report`;
  excerptStore.set(reportRef, reportText);
  const items: Evidence[] = [
    {
      id: `${invocation.invocationId}:ev-report`,
      kind: 'reporter',
      sourceRef: invocation.issue.id,
      contentDigest: invocation.issue.reportDigest,
      safeExcerptRef: reportRef,
      provenance: 'real',
      repository: undefined,
      questionId: undefined,
    },
  ];
  for (const sup of invocation.suppliedEvidence ?? []) {
    const supRef = `${invocation.invocationId}:sup:${sup.id}`;
    excerptStore.set(supRef, sup.content);
    items.push({
      id: `${invocation.invocationId}:ev-sup-${sup.id}`,
      kind: 'reporter',
      sourceRef: sup.sourceRef,
      contentDigest: sup.digest,
      safeExcerptRef: supRef,
      provenance: 'real',
      repository: undefined,
      questionId: undefined,
    });
  }
  for (const ans of invocation.answers ?? []) {
    const ansRef = `${invocation.invocationId}:ans:${ans.questionId}`;
    excerptStore.set(ansRef, ans.text);
    items.push({
      id: `${invocation.invocationId}:ev-ans-${ans.questionId}`,
      kind: 'answer',
      sourceRef: `${invocation.issue.id}:${ans.questionId}`,
      questionId: ans.questionId,
      contentDigest: sha256Text(ans.text),
      safeExcerptRef: ansRef,
      provenance: 'real',
      repository: undefined,
    });
  }
  return items;
}
