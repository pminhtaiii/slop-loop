import type { PortProvenance, RepositoryPort, SourceEvidence } from '../contracts/foundation/uc03.ts';
import type { ExecutionGuardRepositoryPortV02 } from './execution-guard.ts';
import type { RepositoryPatchResultV02, RepositoryCommandResultV02, RepositoryPortV02, RepositoryAdmissionContextV02, ReconciliationResultV02 } from '../contracts/foundation/uc03/v02/ports.ts';
import type { ApplyPatchAction, CheckDefinition, CheckResult, RunCommandAction } from '../contracts/foundation/uc03/v01/types.ts';
import { ControlledRepositoryReader, containsProtectedContent, withinRepositoryWorkspace } from './repository-read.ts';
import { assertRepositoryDiffSource, measureRepositoryDiff } from './repository-diff.ts';
import { RepositoryCommandReceiver } from './repository-receiver.ts';
import { RepositoryPatchReceiver } from './repository-outcome.ts';
import type {
  ControlledRepositoryToolsOptions,
  ExecutionGuardReadCapability,
  RepositoryAttemptStartRecoveryResultV02,
  RepositoryDiffSourceOptions,
  QuestionRepositoryOperationControl,
  TrustedFilesystemPort,
} from './repository-types.ts';

export type {
  ControlledRepositoryToolsV02Options,
  ControlledRepositoryToolsOptions,
  ExecutionGuardReadCapability,
  FileStat,
  GuardedReadOperation,
  PatchRecoveryHandoffV02,
  PatchRecoveryPreparationV02,
  PatchRecoveryRequestV02,
  RepositoryAttemptStartRecoveryHandoffV02,
  RepositoryAttemptStartRecoveryRequestV02,
  RepositoryAttemptStartRecoveryResultV02,
  RepositoryDiffSourceOptions,
  UnattemptedClaimClosureHandoffV02,
  UnattemptedClaimClosureRequestV02,
  RepositoryReadLimits,
  QuestionRepositoryOperationControl,
  QuestionRepositoryReadLimits,
  QuestionRepositoryBindingPort,
  QuestionSnapshotFileReadResult,
  RepositoryTaskControlReadPortV02,
  TrustedFilesystemEntry,
  TrustedFilesystemPort,
  TrustedQuestionRepositorySnapshotLease,
  TrustedQuestionRepositorySnapshotPort,
} from './repository-types.ts';
export { containsProtectedContent };

export class ControlledRepositoryTools implements RepositoryPort, ExecutionGuardRepositoryPortV02 {
  readonly provenance: PortProvenance;
  readonly executionGuardApiVersion = '0.2.0' as const;
  private readonly reader: ControlledRepositoryReader;
  private readonly commands: RepositoryCommandReceiver;
  private readonly patches: RepositoryPatchReceiver;
  private readonly fsPort: TrustedFilesystemPort;
  private readonly guardCapability: ExecutionGuardReadCapability;
  private readonly adapterIdentity: string;
  private readonly processIncarnation: string;
  private readonly repositoryDiff: RepositoryDiffSourceOptions | undefined;
  private fencingGeneration: number;
  private readonly workspaceManager: ControlledRepositoryToolsOptions['workspaceManager'];
  private readonly workspaceId: string;

  constructor(options: ControlledRepositoryToolsOptions) {
    if (!options || typeof options !== 'object') throw new Error('INVALID_OPTIONS: Options must be an object');
    if (!options.guardCapability?.mediateRead) throw new Error('MISSING_GUARD_CAPABILITY: Required injected ExecutionGuard capability must be provided');
    if (!options.fsPort?.readTextFile) throw new Error('MISSING_FILESYSTEM_PORT: Required trusted filesystem port must be provided');
    if (!options.limits || typeof options.limits !== 'object') throw new Error('MISSING_LIMITS: Explicit finite limits must be provided');
    const { maxExcerptBytes, maxResultCount } = options.limits;
    if (typeof maxExcerptBytes !== 'number' || maxExcerptBytes <= 0 || !Number.isSafeInteger(maxExcerptBytes)) {
      throw new Error('INVALID_LIMITS: maxExcerptBytes must be a positive integer');
    }
    if (typeof maxResultCount !== 'number' || maxResultCount <= 0 || !Number.isSafeInteger(maxResultCount)) {
      throw new Error('INVALID_LIMITS: maxResultCount must be a positive integer');
    }
    if (options.workspaceRoot !== undefined && (typeof options.workspaceRoot !== 'string' || !options.workspaceRoot.trim())) {
      throw new Error('INVALID_OPTIONS: workspaceRoot must be a non-empty string if provided');
    }
    const provenance = options.guardCapability.provenance === 'real' ? 'real' : (options.provenance ?? options.guardCapability.provenance);
    if (provenance !== 'real' && provenance !== 'mock') throw new Error('INVALID_PROVENANCE: Provenance must be real or mock');

    this.provenance = provenance;
    this.workspaceManager = options.workspaceManager;
    this.workspaceId = options.guardCapability.workspaceId;
    this.reader = new ControlledRepositoryReader(options);
    this.commands = new RepositoryCommandReceiver(options);
    this.patches = new RepositoryPatchReceiver(options);
    this.fsPort = options.fsPort;
    this.guardCapability = options.guardCapability;
    this.adapterIdentity = options.adapterIdentity ?? options.commandExecutor?.getAdapterIdentity?.() ?? '';
    this.processIncarnation = options.processIncarnation ?? options.commandExecutor?.getProcessIncarnation?.() ?? '';
    if (options.repositoryDiff !== undefined) assertRepositoryDiffSource(options.repositoryDiff, options.guardCapability);
    this.repositoryDiff = options.repositoryDiff;
    this.fencingGeneration = options.fencingGeneration ?? options.commandExecutor?.getFencingGeneration?.() ?? 0;
  }

  getAdapterIdentity(): string {
    return this.adapterIdentity;
  }
  getProcessIncarnation(): string {
    return this.processIncarnation;
  }
  getFencingGeneration(): number {
    return this.fencingGeneration;
  }

  setFencingGeneration(generation: number): void {
    if (!Number.isSafeInteger(generation) || generation <= 0) {
      throw new Error('INVALID_FENCING_GENERATION: Fencing generation must be a positive safe integer');
    }
    this.fencingGeneration = generation;
    this.commands.setFencingGeneration(generation);
    this.patches.setFencingGeneration(generation);
  }

  private within<T>(kind: string, execute: () => Promise<T>): Promise<T> {
    return withinRepositoryWorkspace({ workspaceManager: this.workspaceManager, guardCapability: this.guardCapability, provenance: this.provenance }, this.workspaceId, kind, execute);
  }

  listDir(dirPath: string): Promise<readonly string[]> {
    return this.within('repository-read', () => this.reader.listDir(dirPath));
  }
  listDirectory(request: { readonly path: string; readonly cursor?: string }, control: QuestionRepositoryOperationControl): ReturnType<ControlledRepositoryReader['listDirectory']> {
    return this.within('repository-read', () => this.reader.listDirectory(request, control));
  }
  readFile(filePath: string): Promise<SourceEvidence> {
    return this.within('repository-read', () => this.reader.readFile(filePath));
  }
  readSpan(request: { readonly path: string; readonly startLine: number; readonly endLine: number }, control: QuestionRepositoryOperationControl): ReturnType<ControlledRepositoryReader['readSpan']> {
    return this.within('repository-read', () => this.reader.readSpan(request, control));
  }
  searchCode(query: string): Promise<readonly SourceEvidence[]> {
    return this.within('repository-read', () => this.reader.searchCode(query));
  }
  searchLiteral(
    request: { readonly query: string; readonly pathPrefix?: string; readonly cursor?: string },
    control: QuestionRepositoryOperationControl,
  ): ReturnType<ControlledRepositoryReader['searchLiteral']> {
    return this.within('repository-read', () => this.reader.searchLiteral(request, control));
  }
  applyPatch(patch: ApplyPatchAction, context: RepositoryAdmissionContextV02): Promise<RepositoryPatchResultV02>;
  applyPatch(patch: ApplyPatchAction): ReturnType<RepositoryPort['applyPatch']>;
  applyPatch(patch: ApplyPatchAction, context?: RepositoryAdmissionContextV02): Promise<{ readonly applied: boolean; readonly newRevisionDigest: string }> {
    return this.patches.applyPatch(patch, context);
  }
  runCommand(action: RunCommandAction, context: RepositoryAdmissionContextV02): Promise<RepositoryCommandResultV02>;
  runCommand(action: RunCommandAction): ReturnType<RepositoryPort['runCommand']>;
  runCommand(action: RunCommandAction, context?: RepositoryAdmissionContextV02): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
    return this.commands.runCommand(action, context);
  }
  runTests(check: CheckDefinition, context?: RepositoryAdmissionContextV02): Promise<CheckResult> {
    return this.commands.runTests(check, context);
  }
  recoverPatchOutcome(attemptId: string): Promise<ReconciliationResultV02> {
    return this.within('patch-recovery', () => this.patches.recoverPatchOutcome(attemptId));
  }
  recoverCommandOutcome(attemptId: string): Promise<ReconciliationResultV02> {
    return this.within('command-recovery', () => this.commands.recoverCommandOutcome(attemptId));
  }
  recoverAttemptStart(recoveryId: string): Promise<RepositoryAttemptStartRecoveryResultV02> {
    return this.within('attempt-recovery', async () => {
      if (this.commands.hasPendingAttemptStart(recoveryId)) return this.commands.recoverAttemptStart(recoveryId);
      if (this.patches.hasPendingAttemptStart(recoveryId)) return this.patches.recoverAttemptStart(recoveryId);
      throw new Error('ATTEMPT_START_RECOVERY_NOT_FOUND: No retained receiver attempt start matches this recovery identity');
    });
  }
  async recoverUnattemptedClaim(claimId: string): Promise<boolean> {
    return this.within('claim-recovery', async () => (await this.patches.recoverUnattemptedClaim(claimId)) || (await this.commands.recoverUnattemptedClaim(claimId)));
  }

  async inspectDiff(baseRevisionDigest: string): Promise<{ readonly diff: string; readonly diffDigest: string; readonly changedFiles: readonly string[] }> {
    const source = this.repositoryDiff;
    if (!source) throw new Error('NOT_IMPLEMENTED: inspectDiff requires a trusted repository diff source');
    return this.within('repository-diff', () =>
      measureRepositoryDiff({
        ...source,
        binding: { taskId: source.taskId, workspaceId: source.workspaceId, repositoryId: source.repositoryId, baseRevision: baseRevisionDigest },
        filesystem: this.fsPort,
        guard: this.guardCapability,
      }),
    );
  }
}

export class ControlledRepositoryToolsV02 extends ControlledRepositoryTools implements RepositoryPortV02 {}

export function createRepositoryReceiverV02(options: ControlledRepositoryToolsOptions): ExecutionGuardRepositoryPortV02 {
  return new ControlledRepositoryTools(options);
}
