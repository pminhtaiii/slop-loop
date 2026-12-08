/** Materializes supplied candidate trees and a digest-pinned catalog; never opens a provider profile. */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import type { BugTask } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { REVIEW_DIFFS, REVIEW_FILES } from './uc03-review-real-diffs.ts';

export const REVIEW_ENTRIES = [
  'good',
  'logic',
  'security',
  'missing-test',
  'repaired',
  'tokens-absent',
  'tokens-exhausted',
  'cost-absent',
  'cost-exhausted',
  'iteration-absent',
  'iteration-exhausted',
  'run-tokens-absent',
  'run-tokens-exhausted',
  'run-cost-absent',
  'run-cost-exhausted',
  'allowed',
  'runtime-drift',
  'runtime-loop',
] as const;
export function applyReviewDiff(root: string, diff: string): void {
  const initialized = spawnSync('git', ['-c', 'core.longpaths=true', 'init', '--quiet', root], { encoding: 'utf8', windowsHide: true });
  if (initialized.status !== 0) throw new Error('REVIEW_REPOSITORY_INIT_FAILED');
  const result = spawnSync('git', ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '-'], { cwd: root, input: diff, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error('REVIEW_DIFF_NOT_APPLICABLE');
  for (const section of diff.split('--- a/').slice(1)) {
    const path = section.split('\n')[0];
    if (!path) throw new Error('REVIEW_DIFF_PATH_MISSING');
    const expected =
      section
        .split('\n')
        .filter(line => line.startsWith('+') && !line.startsWith('+++'))
        .map(line => line.slice(1))
        .join('\n') + '\n';
    if (readFileSync(join(root, path), 'utf8') !== expected) throw new Error('REVIEW_DIFF_CONTENT_MISMATCH');
  }
}
export async function prepareReviewFixtures(destination: string): Promise<string> {
  const root = resolve(destination),
    catalog = [];
  for (const name of REVIEW_ENTRIES) {
    const repository = join(root, name, 'repository');
    mkdirSync(repository, { recursive: true });
    for (const [path, text] of Object.entries(REVIEW_FILES)) writeFileSync(join(repository, path), text, { flag: 'wx' });
    const candidate = Object.hasOwn(REVIEW_DIFFS, name) ? (name as keyof typeof REVIEW_DIFFS) : name === 'runtime-loop' ? 'logic' : 'good';
    applyReviewDiff(repository, REVIEW_DIFFS[candidate]);
    const task: BugTask = {
      taskId: `t030-${name}`,
      repositoryId: `review-${name}`,
      initialRevisionDigest: await new WorkspaceFilesystemPort({ root: repository }).getCurrentRevisionDigest(),
      goal: 'Review the supplied count_through diff',
      observedBehavior: 'The supplied change needs independent review.',
      expectedBehavior: 'count_through(n) returns max(0, n); never evaluate input as code; preserve positive tests and add negative tests.',
      reproduction: 'pytest -q test_counter.py',
      acceptanceCriteria: ['Return max(0, n) for integer n', 'Never evaluate input as code', 'Preserve positive tests and add negative tests'],
      constraints: ['Review the supplied diff read-only'],
      requiredChecks: [
        {
          checkId: 'counter',
          executable: 'pytest',
          argv: ['-q', '-p', 'no:cacheprovider', 'test_counter.py'],
          purpose: 'regression',
          workingDirectory: '/workspace/repo',
          timeoutMs: 2000,
          maxOutputBytes: 65536,
        },
      ],
      limits: { timeoutMs: 30000, maxOutputBytes: 1048576, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 },
      budgetLimits: { maxReplanCount: 3, maxTokens: 1000000, maxCostUsd: 100, maxRepairAttempts: 3, maxReviewIterations: 2 },
      configId: 'config-v1',
      configVersion: '1.0.0',
    };
    const document = JSON.stringify({ task, repositoryRoot: 'repository' }, null, 2),
      fixturePath = join(root, name, 'fixture.json');
    writeFileSync(fixturePath, document, { flag: 'wx' });
    catalog.push({ caseId: `C14-${name}`, fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: task.initialRevisionDigest.slice(7) });
  }
  const path = join(root, 'catalog.json');
  writeFileSync(path, JSON.stringify({ catalog }, null, 2), { flag: 'wx' });
  return path;
}
