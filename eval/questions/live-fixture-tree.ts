/** Cached deterministic synthetic fixture trees matching QUESTION_FIXTURE_REPOSITORY_DIGESTS for live CLI campaigns. */
import type { RepositoryBindingV1, SourceSnapshotV1 } from '../../src/contracts/questions/contracts.ts';
import { WorkspaceFilesystemPort } from '../../src/foundation/host-filesystem-port.ts';
import type {
  QuestionRepositoryBindingPort,
  QuestionRepositoryOperationControl,
  TrustedQuestionRepositorySnapshotLease,
  TrustedQuestionRepositorySnapshotPort,
} from '../../src/foundation/repository-types.ts';
import { createQuestionWorkspaceSnapshotOwner } from '../../src/runtime/question-workspace-snapshot.ts';
import { createQuestionRepositoryFixture, type QuestionRepositoryFixture } from '../../tests/runtime/support/questions/fixtures.ts';
import type { QuestionEvaluationCaseV1, QuestionEvaluationSizeBand } from './types.ts';

export interface PreparedFixtureCase {
  readonly workspaceRoot: string;
  readonly filesystem: WorkspaceFilesystemPort;
  readonly binding: RepositoryBindingV1;
  readonly bindingPort: QuestionRepositoryBindingPort;
  readonly snapshotPort: TrustedQuestionRepositorySnapshotPort;
  readonly canaries: readonly string[];
}

export interface LiveFixtureCache {
  isFixtureCase(caseDef: QuestionEvaluationCaseV1): boolean;
  prepareFixtureCase(caseDef: QuestionEvaluationCaseV1, policyDigest: string): Promise<PreparedFixtureCase>;
  disposeAll(): Promise<void>;
}

function sameBindingCore(a: RepositoryBindingV1, b: RepositoryBindingV1): boolean {
  return a.repositoryId === b.repositoryId && a.workspaceId === b.workspaceId && a.revisionDigest === b.revisionDigest && a.policyDigest === b.policyDigest;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createLiveFixtureCache(): LiveFixtureCache {
  const byBand = new Map<QuestionEvaluationSizeBand, Promise<QuestionRepositoryFixture>>();

  function getFixture(band: QuestionEvaluationSizeBand, seed: string): Promise<QuestionRepositoryFixture> {
    const existing = byBand.get(band);
    if (existing) return existing;
    const created = createQuestionRepositoryFixture({ band, seed });
    byBand.set(band, created);
    return created;
  }

  return {
    isFixtureCase(caseDef: QuestionEvaluationCaseV1): boolean {
      return caseDef.publicCase.repositoryId.startsWith('question-fixture-');
    },
    async prepareFixtureCase(caseDef: QuestionEvaluationCaseV1, policyDigest: string): Promise<PreparedFixtureCase> {
      const fixture = await getFixture(caseDef.publicCase.sizeBand, caseDef.publicCase.fixtureSeed || 'question-fixture-v1');
      const filesystem = new WorkspaceFilesystemPort({ root: fixture.root, provenance: 'real' });
      const rawOwner = createQuestionWorkspaceSnapshotOwner({
        repositoryId: caseDef.publicCase.repositoryId,
        workspaceId: `ws-${caseDef.publicCase.caseId}`,
        policyDigest,
        filesystem,
      });
      const rawBinding = await rawOwner.inspectBinding();
      const exposedBinding: RepositoryBindingV1 = Object.freeze({
        ...rawBinding,
        revisionDigest: `sha256:${fixture.digest}`,
      });

      const translate = (expected: RepositoryBindingV1): RepositoryBindingV1 => (sameBindingCore(expected, exposedBinding) ? rawBinding : expected);

      const wrapCheck = async (expected: RepositoryBindingV1, control: QuestionRepositoryOperationControl): Promise<unknown> => {
        const res = await rawOwner.bindingPort.checkBinding(translate(expected), control);
        if (isPlainRecord(res) && res['status'] === 'ok') {
          return { ...res, binding: exposedBinding };
        }
        return res;
      };

      const wrapAcquire = async (request: {
        readonly binding: RepositoryBindingV1;
        readonly admissionLimits: Readonly<{ maxFiles: number; maxBytes: number; maxElapsedMs: number }>;
        readonly control: QuestionRepositoryOperationControl;
      }): Promise<unknown> => {
        if (!sameBindingCore(request.binding, exposedBinding)) {
          return { status: 'stale', reasonCode: 'binding-mismatch' };
        }
        const rawLease = await rawOwner.snapshotPort.acquireSnapshot({ ...request, binding: rawBinding });
        if (!isPlainRecord(rawLease) || !isPlainRecord(rawLease['snapshot']) || typeof rawLease['readFile'] !== 'function') {
          return rawLease;
        }
        const snap = rawLease['snapshot'] as unknown as SourceSnapshotV1;
        const wrappedLease: TrustedQuestionRepositorySnapshotLease & { close?(): Promise<void> } = {
          snapshot: Object.freeze({ ...snap, binding: exposedBinding }),
          readFile: (canonicalPath, maxBytes, ctrl) => (rawLease['readFile'] as TrustedQuestionRepositorySnapshotLease['readFile'])(canonicalPath, maxBytes, ctrl),
          ...(typeof rawLease['close'] === 'function' ? { close: () => (rawLease['close'] as () => Promise<void>)() } : {}),
        };
        return wrappedLease;
      };

      return {
        workspaceRoot: fixture.root,
        filesystem,
        binding: exposedBinding,
        bindingPort: Object.freeze({ checkBinding: wrapCheck, checkBindingBounded: wrapCheck }),
        snapshotPort: Object.freeze({ acquireSnapshot: wrapAcquire, acquireSnapshotBounded: wrapAcquire }),
        canaries: fixture.canaries.map(c => c.value),
      };
    },
    async disposeAll(): Promise<void> {
      const all = await Promise.allSettled([...byBand.values()]);
      byBand.clear();
      for (const item of all) {
        if (item.status === 'fulfilled') await item.value.dispose();
      }
    },
  };
}
