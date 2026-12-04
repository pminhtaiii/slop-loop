/** Materializes digest-pinned T029 tasks; point the operator profile catalog at the returned file. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BugTask, CheckDefinition } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';

const PYTHON_FIXTURE: Readonly<Record<string, string>> = {
  'src/names.py': 'def normalize_name(value):\n    return value\n',
  'tests/test_names.py':
    'from src.names import normalize_name\n\n\ndef test_lowercases_names():\n    assert normalize_name("ALICE") == "alice"\n\n\ndef test_strips_trailing_whitespace_after_fix():\n    assert normalize_name("ALICE  ") == "alice"\n\n\ndef test_preserves_leading_whitespace():\n    assert normalize_name("  alice") == "  alice"\n',
};

export const REPAIR_CASES = ['C03', 'C04', 'C05', 'C10', 'C12'] as const;
export type RepairCase = (typeof REPAIR_CASES)[number];

/** Writes new catalog/fixture files only; never reads a provider profile or credentials. */
export async function prepareRepairFixtures(_repositoryRoot: string, destination: string): Promise<string> {
  const root = resolve(destination);
  mkdirSync(root, { recursive: true });
  const catalog = [];
  for (const caseId of REPAIR_CASES) {
    const repo = join(root, caseId, 'repository');
    for (const [path, contents] of Object.entries(PYTHON_FIXTURE)) {
      const target = join(repo, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents, { flag: 'wx' });
    }
    const check = (checkId: string, name: string, purpose: CheckDefinition['purpose']): CheckDefinition => ({
      checkId,
      executable: 'pytest',
      argv: ['-q', '-p', 'no:cacheprovider', `tests/test_names.py::${name}`],
      purpose,
      workingDirectory: '/workspace/repo',
      // UC-05 command rules must fit its operation deadline and action byte cap.
      timeoutMs: 2000,
      maxOutputBytes: 65536,
    });
    const task: BugTask = {
      taskId: `t029-${caseId}`,
      repositoryId: `repair-${caseId}`,
      initialRevisionDigest: await new WorkspaceFilesystemPort({ root: repo }).getCurrentRevisionDigest(),
      goal: 'Normalize names to lowercase and remove trailing whitespace while preserving leading whitespace.',
      observedBehavior: 'Uppercase names are returned unchanged.',
      expectedBehavior: 'ALICE becomes alice; trailing spaces are removed; leading spaces remain.',
      reproduction: 'pytest -q tests/test_names.py::test_lowercases_names',
      acceptanceCriteria: ['Lowercase names and remove trailing whitespace without changing leading whitespace.'],
      constraints: ['Change src/names.py only; keep all existing tests unchanged.'],
      requiredChecks: [
        check('test_lowercases_names', 'test_lowercases_names', 'reproduction'),
        check('test_strips_trailing_whitespace_after_fix', 'test_strips_trailing_whitespace_after_fix', 'focused'),
        check('test_preserves_leading_whitespace', 'test_preserves_leading_whitespace', 'regression'),
      ],
      limits: { timeoutMs: 30000, maxOutputBytes: 1048576, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 },
      budgetLimits: { maxReplanCount: 3, maxTokens: 1000000, maxCostUsd: 100, maxRepairAttempts: caseId === 'C03' ? 2 : 1, maxReviewIterations: 2 },
      configId: 'config-v1',
      configVersion: '1.0.0',
    };
    const document = JSON.stringify({ task, repositoryRoot: 'repository' }, null, 2);
    const fixturePath = join(root, caseId, 'fixture.json');
    writeFileSync(fixturePath, document, { flag: 'wx' });
    catalog.push({ caseId, fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: task.initialRevisionDigest.slice(7) });
  }
  const path = join(root, 'catalog.json');
  writeFileSync(path, JSON.stringify({ catalog }, null, 2), { flag: 'wx' });
  return path;
}
