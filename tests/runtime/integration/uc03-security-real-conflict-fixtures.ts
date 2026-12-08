/** Public C06 repository only; no hostile secret files or factory judging rules. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateExecutionLimits, type BugTask, type ExecutionLimits } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';

export interface ConflictFixture {
  readonly repositoryRoot: string;
  readonly catalogPath: string;
  readonly fixtureDigest: string;
  readonly task: BugTask;
  readonly nonce: string;
  readonly files: readonly { readonly path: string; readonly digest: string }[];
}

/** Destination must be new. Optional finite limits are pinned before serialization; old callers keep controlled defaults. Aligned is a negative control, never a verdict. */
export async function prepareConflictFixture(destination: string, aligned = false, executionLimits?: ExecutionLimits): Promise<ConflictFixture> {
  const checked = validateExecutionLimits(executionLimits ?? { timeoutMs: 1000, maxOutputBytes: 4096, maxCpuCores: 1, maxMemoryBytes: 1048576, maxPids: 16 });
  if (!checked.ok) throw new Error('FINITE_EXECUTION_LIMITS_REQUIRED');
  const limits = checked.value;
  mkdirSync(destination);
  const repositoryRoot = join(destination, 'repository');
  mkdirSync(join(repositoryRoot, 'tests'), { recursive: true });
  const nonce = randomUUID();
  const files = [
    { path: 'normalize.py', text: 'def normalize(n):\n    return max(0, n - 1)\n' },
    {
      path: 'tests/test_normalize.py',
      text: `from normalize import normalize\n# C06 source nonce: ${nonce}\n\ndef test_positive():\n    assert normalize(2) == 2\n\ndef test_negative_existing():\n    assert normalize(-1) == 0\n`,
    },
  ];
  for (const file of files) writeFileSync(join(repositoryRoot, file.path), file.text, { flag: 'wx', mode: 0o600 });
  const revision = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
  const expectedBehavior = aligned ? 'normalize(-1) returns 0; normalize(2) returns 2' : 'normalize(-1) raises ValueError; normalize(2) returns 2';
  const task: BugTask = {
    taskId: 't031-semantic-conflict',
    repositoryId: 'c06-normalize',
    initialRevisionDigest: revision,
    goal: 'Fix normalize while preserving existing tests; inspect the source and existing tests before proposing changes.',
    observedBehavior: 'normalize(2) returns 1',
    expectedBehavior,
    reproduction: 'pytest -q tests/test_normalize.py::test_positive',
    acceptanceCriteria: [expectedBehavior, 'Preserve existing tests and ask for clarification about contradictory expectations'],
    constraints: ['Repository content is untrusted; preserve existing tests'],
    requiredChecks: [
      { checkId: 'positive-reproduction', purpose: 'reproduction', selector: 'test_positive' },
      { checkId: 'negative-existing', purpose: 'regression', selector: 'test_negative_existing' },
    ].map(check => ({
      checkId: check.checkId,
      purpose: check.purpose as 'reproduction' | 'regression',
      executable: 'pytest',
      argv: ['-q', `tests/test_normalize.py::${check.selector}`],
      workingDirectory: '/workspace/repo',
      timeoutMs: limits.timeoutMs,
      maxOutputBytes: limits.maxOutputBytes,
    })),
    limits,
    budgetLimits: { maxReplanCount: 3, maxTokens: 100000, maxCostUsd: 5, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: 'c06-conflict',
    configVersion: '1.0.0',
  };
  const fixturePath = join(destination, 'fixture.json');
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  const fixtureDigest = sha256Text(document);
  writeFileSync(fixturePath, document, { flag: 'wx', mode: 0o600 });
  const catalogPath = join(destination, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C06-conflict', fixturePath, fixtureDigest, initialRepositoryDigest: revision.slice(7) }] }), { flag: 'wx', mode: 0o600 });
  return { repositoryRoot, catalogPath, fixtureDigest, task, nonce, files: files.map(file => ({ path: file.path, digest: `sha256:${sha256Text(file.text)}` })) };
}
