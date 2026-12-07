import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import { isProtectedPathRef, isProtectedPayload } from '../foundation/telemetry.ts';
import type { AssessmentPorts } from './assessment-ports.ts';
import { sha256Text, type Evidence, type Invocation } from './contracts.ts';
import type { ExcerptAdmission } from './intake.ts';
import { projectFoundationFinding } from './shared-adapters.ts';

const MAX_READ_BYTES = 8192;
const MAX_LOCATOR_FILE_BYTES = 256 * 1024;
const MAX_SEARCH_FILES = 200;

export interface UC01RealRepositoryOptions {
  readonly repoRoot: string;
  readonly repositoryId: string;
  readonly snapshotDigest: string;
  readonly excerptStore?: Map<string, string> | undefined;
}

function collectSafeFiles(root: string, dir: string, out: string[]): boolean {
  const entries = readdirSync(dir, { withFileTypes: true });
  let skipped = false;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.slop-loop') continue;
    const full = join(dir, entry.name);
    const rel = relative(root, full).split(sep).join('/');
    if (!isCanonicalRelativePath(rel) || isProtectedPath(rel) || isProtectedPathRef(rel)) continue;
    if (entry.isDirectory()) {
      const realDir = existsSync(full) ? realpathSync(full) : '';
      if (!realDir || (!realDir.startsWith(root + sep) && realDir !== root)) continue;
      if (collectSafeFiles(root, realDir, out)) {
        skipped = true;
      }
    } else if (entry.isFile()) {
      if (out.length >= MAX_SEARCH_FILES) {
        return true;
      }
      out.push(rel);
    }
  }
  return skipped;
}

function readBoundedContainedFile(
  repoRoot: string,
  relPath: string,
): { ok: true; content: string; realRel: string } | { ok: false; failure: { kind: 'failure'; status: 'denied' | 'not-found'; reasonCode: string; eventRef: 'foundation-read' } } {
  if (!isCanonicalRelativePath(relPath) || isProtectedPath(relPath) || isProtectedPathRef(relPath)) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'protected-read-path', eventRef: 'foundation-read' } };
  }
  const absPath = resolve(repoRoot, relPath);
  if (!absPath.startsWith(repoRoot + sep) && absPath !== repoRoot) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'path-escape', eventRef: 'foundation-read' } };
  }
  const lstat = lstatSync(absPath, { throwIfNoEntry: false });
  if (!lstat) {
    return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
  }
  if (lstat.isSymbolicLink()) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'symlink-not-allowed', eventRef: 'foundation-read' } };
  }
  const realTarget = realpathSync(absPath);
  const realRel = relative(repoRoot, realTarget).split(sep).join('/');
  if ((!realTarget.startsWith(repoRoot + sep) && realTarget !== repoRoot) || !isCanonicalRelativePath(realRel) || isProtectedPath(realRel) || isProtectedPathRef(realRel)) {
    return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'path-escape', eventRef: 'foundation-read' } };
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(realTarget, flags);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      return { ok: false, failure: { kind: 'failure', status: 'not-found', reasonCode: 'file-not-found', eventRef: 'foundation-read' } };
    }
    if (stat.size > MAX_LOCATOR_FILE_BYTES) {
      return { ok: false, failure: { kind: 'failure', status: 'denied', reasonCode: 'file-too-large', eventRef: 'foundation-read' } };
    }
    const buffer = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const bytesRead = readSync(fd, buffer, offset, stat.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return { ok: true, content: buffer.subarray(0, offset).toString('utf8'), realRel };
  } finally {
    closeSync(fd);
  }
}

export function createUC01RealRepositoryAdapter(options: UC01RealRepositoryOptions): Pick<AssessmentPorts, 'readEvidence' | 'searchEvidence'> & ExcerptAdmission {
  const resolvedRoot = resolve(options.repoRoot);
  const repoRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot;
  const excerptStore = options.excerptStore ?? new Map<string, string>();
  let seq = 0;

  const buildFinding = (relPath: string, rawText: string, startLine: number, endLine: number, resultCount: number, maxBytes: number, explicitFileDigest?: string): unknown => {
    const truncated = Buffer.byteLength(rawText, 'utf8') > maxBytes;
    const boundedExcerpt = truncated ? Buffer.from(rawText, 'utf8').subarray(0, maxBytes).toString('utf8') : rawText;
    if (isProtectedPayload(boundedExcerpt)) {
      return { kind: 'failure', status: 'denied', reasonCode: 'protected-content', eventRef: 'foundation-read' };
    }
    const safeExcerptRef = `uc01-excerpt-${++seq}-${sha256Text(boundedExcerpt).slice(0, 12)}`;
    excerptStore.set(safeExcerptRef, boundedExcerpt);
    const fileDigest = explicitFileDigest ?? sha256Text(rawText);
    return projectFoundationFinding(
      {
        path: relPath,
        revisionDigest: options.snapshotDigest,
        boundedExcerpt,
        resultCount,
        truncated,
      },
      {
        location: {
          repositoryId: options.repositoryId,
          snapshotDigest: options.snapshotDigest,
          path: relPath,
          fileDigest,
          startLine,
          endLine,
        },
        safeExcerptRef,
        excerptDigest: sha256Text(boundedExcerpt),
        provenance: 'real',
      },
      {
        repositoryId: options.repositoryId,
        repositorySnapshotDigest: options.snapshotDigest,
        limits: {
          modelCalls: 4,
          toolCalls: 6,
          evidenceItems: 16,
          searchResults: 8,
          questions: 4,
          inputTokens: 8192,
          outputTokens: 4096,
          totalTokens: 12288,
          costUnits: 100000,
          inputBytes: maxBytes,
          outputBytes: maxBytes,
          wallTimeMs: 30000,
          perCallTimeoutMs: 10000,
        },
      },
    );
  };

  return {
    async readEvidence(context, _admission, relPath): Promise<unknown> {
      const opened = readBoundedContainedFile(repoRoot, relPath);
      if (!opened.ok) return opened.failure;
      const lines = opened.content.split(/\r?\n/u);
      const maxBytes = Math.min(context.limits.inputBytes, MAX_READ_BYTES);
      const finding = buildFinding(opened.realRel, opened.content, 1, Math.max(1, lines.length), 1, maxBytes);
      if (finding && typeof finding === 'object' && 'kind' in finding && (finding as { kind: unknown }).kind === 'failure') {
        return finding;
      }
      return { kind: 'read', finding };
    },

    async searchEvidence(context, _admission, query): Promise<unknown> {
      if (typeof query !== 'string' || !query.trim() || isProtectedPayload(query)) {
        return { kind: 'failure', status: 'invalid-input', reasonCode: 'invalid-search-query', eventRef: 'foundation-search' };
      }
      const files: string[] = [];
      let truncated = existsSync(repoRoot) ? collectSafeFiles(repoRoot, repoRoot, files) : false;
      const needle = query.trim().toLowerCase();
      const maxResults = context.limits.searchResults;
      const maxBytes = Math.min(context.limits.inputBytes, 2048);
      const findings: unknown[] = [];

      for (const relPath of files) {
        const opened = readBoundedContainedFile(repoRoot, relPath);
        if (!opened.ok) {
          if (opened.failure.reasonCode === 'file-too-large') {
            truncated = true;
          }
          continue;
        }
        const lines = opened.content.split(/\r?\n/u);
        const idx = lines.findIndex(line => line.toLowerCase().includes(needle));
        if (idx === -1) continue;
        if (findings.length >= maxResults) {
          truncated = true;
          break;
        }
        const startLine = Math.max(1, idx - 1);
        const endLine = Math.min(lines.length, idx + 3);
        const snippet = lines.slice(startLine - 1, endLine).join('\n');
        const finding = buildFinding(opened.realRel, snippet, startLine, Math.max(startLine, endLine), 1, maxBytes, sha256Text(opened.content));
        if (finding && typeof finding === 'object' && !('kind' in finding && (finding as { kind: unknown }).kind === 'failure')) {
          findings.push(finding);
        }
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
