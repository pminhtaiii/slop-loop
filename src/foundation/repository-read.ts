import type { WorkspaceEffectScope } from './docker-workspace-types.ts';
import { DockerWorkspaceManager } from './docker-workspace-manager.ts';
import { DockerLifecycleController } from './docker-controller.ts';
import type { SourceEvidence } from '../contracts/foundation/uc03.ts';
import { isCanonicalRelativePath, isProtectedPath, validateSourceEvidence } from '../contracts/foundation/uc03.ts';
import { journalSnapshotV02 } from '../approvals/control-v02.ts';
import { containsProtectedContent } from './docker-workspace-policy.ts';
import { QuestionRepositoryReader } from './question-repository-read.ts';
import { RepositoryPathGuard } from './repository-path-guard.ts';
import type { ControlledRepositoryToolsOptions, RepositoryReadOperationsOptions, TrustedFilesystemEntry } from './repository-types.ts';
export { containsProtectedContent };

/** Real repair ports require the enforcing manager before any source/effect access. */
export function withinRepositoryWorkspace<T>(
  options: Pick<ControlledRepositoryToolsOptions, 'workspaceManager' | 'guardCapability' | 'provenance'>,
  workspaceId: string,
  kind: string,
  execute: (operation?: WorkspaceEffectScope) => Promise<T>,
): Promise<T> {
  const manager = options.workspaceManager;
  if (
    (options.provenance === 'real' || options.guardCapability.provenance === 'real') &&
    (!DockerWorkspaceManager.isAuthentic(manager) || !DockerLifecycleController.isAuthentic(manager.getController()))
  )
    return Promise.reject(new Error('WORKSPACE_AUTHORITY_REQUIRED'));
  return manager ? manager.within(workspaceId, kind, undefined, execute) : execute();
}

export class ControlledRepositoryReader {
  private readonly guardCapability: RepositoryReadOperationsOptions['guardCapability'];
  private readonly fsPort: RepositoryReadOperationsOptions['fsPort'];
  private readonly limits: RepositoryReadOperationsOptions['limits'];
  private readonly expectedRevisionDigest?: string | (() => string | undefined) | undefined;
  private readonly workspaceRoot?: string | undefined;
  private readonly pathGuard: RepositoryPathGuard;
  private readonly statePort: RepositoryReadOperationsOptions['statePort'];
  private readonly taskControl: RepositoryReadOperationsOptions['taskControl'];
  private readonly questionReader: QuestionRepositoryReader;
  private readonly manager: ControlledRepositoryToolsOptions['workspaceManager'];
  private readonly real: boolean;

  constructor(options: RepositoryReadOperationsOptions & Pick<ControlledRepositoryToolsOptions, 'workspaceManager'>) {
    this.manager = options.workspaceManager;
    this.real = options.guardCapability.provenance === 'real';
    this.guardCapability = options.guardCapability;
    this.fsPort = options.fsPort;
    this.limits = options.limits;
    this.expectedRevisionDigest = options.expectedRevisionDigest;
    if (options.workspaceRoot !== undefined) {
      let root = options.workspaceRoot.replace(/\\/g, '/');
      while (root.endsWith('/') && root.length > 1 && !/^[a-zA-Z]:\/$/.test(root)) root = root.slice(0, -1);
      this.workspaceRoot = root;
    }
    this.statePort = options.statePort;
    this.pathGuard = new RepositoryPathGuard({
      fsPort: this.fsPort,
      workspaceRoot: this.workspaceRoot,
      checkReadHold: () => this.checkReadHold(),
    });
    this.taskControl = options.taskControl;
    this.questionReader = new QuestionRepositoryReader({
      guardCapability: this.guardCapability,
      identity: options.questionIdentity,
      limits: options.questionLimits,
      bindingPort: options.questionBindingPort,
      snapshotPort: options.questionSnapshotPort,
      checkReadHold: () => this.checkReadHold(),
      checkPathContainment: (path, control) => this.checkPathContainment(path, control),
    });
  }

  private within<T>(execute: () => Promise<T>): Promise<T> {
    return withinRepositoryWorkspace(
      { workspaceManager: this.manager, guardCapability: this.guardCapability, provenance: this.real ? 'real' : 'mock' },
      this.guardCapability.workspaceId,
      'repository-read',
      execute,
    );
  }

  private checkReadHold(): void {
    if (!this.taskControl) {
      if (this.statePort) {
        throw new Error('TASK_CONTROL_REQUIRED: A task-control snapshot port is required for repository reads');
      }
      return;
    }
    const journalSnapshot = journalSnapshotV02(this.taskControl.getJournalSnapshot());
    if (!journalSnapshot) {
      throw new Error('INVALID_TASK_CONTROL_SNAPSHOT: Repository read requires a v0.2 task-control snapshot');
    }
    if (journalSnapshot.mode !== 'runnable' || journalSnapshot.holdRef !== null) {
      throw new Error(`TASK_PAUSED_OR_HELD: Task is not runnable (mode: ${journalSnapshot.mode}, holdRef: ${journalSnapshot.holdRef})`);
    }
    if (journalSnapshot.activeClaimId !== null) {
      throw new Error(`CLAIM_OPEN_READ_DENIED: Claim '${journalSnapshot.activeClaimId}' is open`);
    }
    const openClaim = journalSnapshot.claims.find(claim => claim.status !== 'settled' && claim.status !== 'closed');
    if (openClaim) {
      throw new Error(`CLAIM_OPEN_READ_DENIED: Claim '${openClaim.claimId}' is open (${openClaim.status})`);
    }
  }

  private async recheckRevision(): Promise<string> {
    this.checkReadHold();
    const currentRev = await this.fsPort.getCurrentRevisionDigest();
    if (typeof currentRev !== 'string' || currentRev.trim().length === 0) {
      throw new Error('INVALID_REVISION_DIGEST: Current revision digest must be a non-empty string');
    }
    const expected = typeof this.expectedRevisionDigest === 'function' ? this.expectedRevisionDigest() : this.expectedRevisionDigest;
    if (expected !== undefined && currentRev !== expected) {
      throw new Error(`STALE_REVISION: REVISION_DRIFT: Expected revision ${expected} but got ${currentRev}`);
    }
    return currentRev;
  }

  private checkPathContainment(targetPath: string, control?: { readonly signal: AbortSignal; readonly deadlineEpochMs: number }): Promise<{ readonly resolvedPath: string }> {
    return this.pathGuard.checkPathContainment(targetPath, control);
  }

  private createValidatedEvidence(filePath: string, content: string, revisionDigest: string): SourceEvidence {
    let boundedExcerpt = content;
    let truncated = false;
    if (Buffer.byteLength(content, 'utf-8') > this.limits.maxExcerptBytes) {
      const contentBytes = Buffer.from(content, 'utf-8');
      let excerptLength = this.limits.maxExcerptBytes;
      let codePointStart = excerptLength - 1;
      while (codePointStart > 0 && ((contentBytes[codePointStart] ?? 0) & 0b1100_0000) === 0b1000_0000) codePointStart--;
      const firstCodePointByte = contentBytes[codePointStart] ?? 0;
      const codePointLength = firstCodePointByte < 0x80 ? 1 : firstCodePointByte < 0xe0 ? 2 : firstCodePointByte < 0xf0 ? 3 : 4;
      if (codePointStart + codePointLength > excerptLength) excerptLength = codePointStart;
      boundedExcerpt = contentBytes.subarray(0, excerptLength).toString('utf-8');
      truncated = true;
    }
    const evidence: SourceEvidence = { path: filePath, revisionDigest, boundedExcerpt, resultCount: 1, truncated };
    const valid = validateSourceEvidence(evidence, { maxExcerptBytes: this.limits.maxExcerptBytes, maxResultCount: this.limits.maxResultCount });
    if (!valid.ok) throw new Error(`INVALID_SOURCE_EVIDENCE: ${valid.errors.map(e => e.message).join('; ')}`);
    return valid.value;
  }

  async listDir(dirPath: string): Promise<readonly string[]> {
    this.checkReadHold();
    const normalized = dirPath === '' || dirPath === '.' ? '' : dirPath;
    if (normalized.length > 0) {
      if (!isCanonicalRelativePath(normalized)) throw new Error(`WORKSPACE_ESCAPE: Path '${dirPath}' is not a canonical relative path`);
      if (isProtectedPath(normalized)) throw new Error(`PROTECTED_PATH_FORBIDDEN: Path '${dirPath}' is protected and cannot be listed`);
    }

    return this.within(() =>
      this.guardCapability.mediateRead({
        kind: 'list',
        targetPath: normalized,
        execute: async () => {
          const initialRevision = await this.recheckRevision();
          const preCheck = await this.checkPathContainment(normalized);

          const preListRevision = await this.recheckRevision();
          if (preListRevision !== initialRevision) {
            throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${preListRevision} before listDir`);
          }
          const immediateCheck = await this.checkPathContainment(normalized);
          if (immediateCheck.resolvedPath !== preCheck.resolvedPath) {
            throw new Error(`TOCTOU_RESOLUTION_SWAP: Path '${dirPath}' resolution changed from '${preCheck.resolvedPath}' to '${immediateCheck.resolvedPath}' before listDir`);
          }

          this.checkReadHold();
          const entries = await this.fsPort.readDir(normalized);

          const postListRevision = await this.recheckRevision();
          if (postListRevision !== initialRevision) {
            throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${postListRevision} during listDir`);
          }
          const postCheck = await this.checkPathContainment(normalized);
          if (postCheck.resolvedPath !== immediateCheck.resolvedPath) {
            throw new Error(`TOCTOU_RESOLUTION_SWAP: Path '${dirPath}' resolution changed from '${immediateCheck.resolvedPath}' to '${postCheck.resolvedPath}' after listDir`);
          }

          const filtered: string[] = [];
          for (const entry of entries) {
            const child = normalized.length > 0 ? `${normalized}/${entry.name}` : entry.name;
            if (isProtectedPath(child)) continue;

            try {
              await this.checkPathContainment(child);
            } catch {
              continue;
            }

            filtered.push(entry.name);
            if (filtered.length >= this.limits.maxResultCount) break;
          }
          filtered.sort();
          return filtered;
        },
      }),
    );
  }

  async readFile(filePath: string): Promise<SourceEvidence> {
    this.checkReadHold();
    if (!isCanonicalRelativePath(filePath)) throw new Error(`WORKSPACE_ESCAPE: Path '${filePath}' must be a canonical relative path`);
    if (isProtectedPath(filePath)) throw new Error(`PROTECTED_PATH_FORBIDDEN: Path '${filePath}' is protected and cannot be read`);

    return this.within(() =>
      this.guardCapability.mediateRead({
        kind: 'read',
        targetPath: filePath,
        execute: async () => {
          const initialRevision = await this.recheckRevision();
          const preCheck = await this.checkPathContainment(filePath);

          this.checkReadHold();
          const stat = await this.fsPort.stat(filePath);
          if (stat.isDirectory) throw new Error(`INVALID_FILE: Path '${filePath}' is a directory, not a file`);
          if (this.limits.maxFileSizeBytes !== undefined && stat.size > this.limits.maxFileSizeBytes) {
            throw new Error(`FILE_TOO_LARGE: File '${filePath}' exceeds maxFileSizeBytes limit`);
          }

          const preReadRevision = await this.recheckRevision();
          if (preReadRevision !== initialRevision) {
            throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${preReadRevision} before read`);
          }
          const immediateCheck = await this.checkPathContainment(filePath);
          if (immediateCheck.resolvedPath !== preCheck.resolvedPath) {
            throw new Error(`TOCTOU_RESOLUTION_SWAP: Path '${filePath}' resolution changed from '${preCheck.resolvedPath}' to '${immediateCheck.resolvedPath}' before read`);
          }

          this.checkReadHold();
          const content = await this.fsPort.readTextFile(filePath, this.limits.maxFileSizeBytes);

          const postReadRevision = await this.recheckRevision();
          if (postReadRevision !== initialRevision) {
            throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${postReadRevision} during read`);
          }
          const postCheck = await this.checkPathContainment(filePath);
          if (postCheck.resolvedPath !== immediateCheck.resolvedPath) {
            throw new Error(`TOCTOU_RESOLUTION_SWAP: Path '${filePath}' resolution changed from '${immediateCheck.resolvedPath}' to '${postCheck.resolvedPath}' after read`);
          }

          if (containsProtectedContent(content)) {
            throw new Error(`PROTECTED_CONTENT_FORBIDDEN: File '${filePath}' contains protected content and cannot be admitted into evidence`);
          }
          return this.createValidatedEvidence(filePath, content, postReadRevision);
        },
      }),
    );
  }

  async searchCode(query: string): Promise<readonly SourceEvidence[]> {
    this.checkReadHold();
    if (typeof query !== 'string' || query.length === 0) throw new Error('INVALID_QUERY: Search query must be a non-empty string');

    return this.within(() =>
      this.guardCapability.mediateRead({
        kind: 'search',
        query,
        execute: async () => {
          const initialRevision = await this.recheckRevision();
          await this.checkPathContainment('');
          const results: SourceEvidence[] = [];
          const queue: string[] = [''];

          while (queue.length > 0 && results.length < this.limits.maxResultCount) {
            const currentDir = queue.shift();
            if (currentDir === undefined) break;

            try {
              await this.checkPathContainment(currentDir);
            } catch {
              continue;
            }

            const preDirRevision = await this.recheckRevision();
            if (preDirRevision !== initialRevision) {
              throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${preDirRevision} before readDir in searchCode`);
            }

            let entries: readonly TrustedFilesystemEntry[];
            try {
              this.checkReadHold();
              entries = await this.fsPort.readDir(currentDir);
            } catch {
              continue;
            }

            const postDirRevision = await this.recheckRevision();
            if (postDirRevision !== initialRevision) {
              throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${postDirRevision} after readDir in searchCode`);
            }
            try {
              await this.checkPathContainment(currentDir);
            } catch {
              continue;
            }

            for (const entry of entries) {
              const child = currentDir.length > 0 ? `${currentDir}/${entry.name}` : entry.name;
              if (isProtectedPath(child)) continue;

              if (entry.isDirectory) {
                try {
                  await this.checkPathContainment(child);
                  queue.push(child);
                } catch {
                  continue;
                }
              } else if (entry.isFile || entry.isSymbolicLink) {
                try {
                  const preCheck = await this.checkPathContainment(child);
                  this.checkReadHold();
                  const stat = await this.fsPort.stat(child);
                  if (stat.isDirectory || (this.limits.maxFileSizeBytes !== undefined && stat.size > this.limits.maxFileSizeBytes)) continue;
                  const preReadRev = await this.recheckRevision();
                  if (preReadRev !== initialRevision) {
                    throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${preReadRev} before read in searchCode`);
                  }

                  this.checkReadHold();
                  const content = await this.fsPort.readTextFile(child, this.limits.maxFileSizeBytes);

                  const postReadRev = await this.recheckRevision();
                  if (postReadRev !== initialRevision) {
                    throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${postReadRev} after read in searchCode`);
                  }
                  const postCheck = await this.checkPathContainment(child);
                  if (postCheck.resolvedPath !== preCheck.resolvedPath) {
                    continue;
                  }

                  if (containsProtectedContent(content) || !content.includes(query)) continue;
                  results.push(this.createValidatedEvidence(child, content, postReadRev));
                  if (results.length >= this.limits.maxResultCount) break;
                } catch (err: unknown) {
                  if (err instanceof Error && (err.message.includes('REVISION_DRIFT') || err.message.includes('STALE_REVISION'))) {
                    throw err;
                  }
                  continue;
                }
              }
            }
          }

          const finalRevision = await this.recheckRevision();
          if (finalRevision !== initialRevision) {
            throw new Error(`REVISION_DRIFT: Revision changed from ${initialRevision} to ${finalRevision} at end of searchCode`);
          }

          return results;
        },
      }),
    );
  }

  listDirectory(
    request: { readonly path: string; readonly cursor?: string },
    control: { readonly signal: AbortSignal; readonly deadlineEpochMs: number },
  ): ReturnType<QuestionRepositoryReader['listDirectory']> {
    return this.questionReader.listDirectory(request, control);
  }

  readSpan(
    request: { readonly path: string; readonly startLine: number; readonly endLine: number },
    control: { readonly signal: AbortSignal; readonly deadlineEpochMs: number },
  ): ReturnType<QuestionRepositoryReader['readSpan']> {
    return this.questionReader.readSpan(request, control);
  }

  searchLiteral(
    request: { readonly query: string; readonly pathPrefix?: string; readonly cursor?: string },
    control: { readonly signal: AbortSignal; readonly deadlineEpochMs: number },
  ): ReturnType<QuestionRepositoryReader['searchLiteral']> {
    return this.questionReader.searchLiteral(request, control);
  }
}
