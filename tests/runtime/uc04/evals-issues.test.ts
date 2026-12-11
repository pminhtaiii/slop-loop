import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

test('UC-04 evals/issues: setup hides grading tests and gradeFeatures passes FEAT-01..FEAT-03', async () => {
  const setupMod = (await import(pathToFileURL(resolve(process.cwd(), 'evals/issues/setup-issues.mjs')).href)) as {
    setupFeatureWorkspace: (opts: { feature?: string; targetDir: string }) => Promise<{ workspaceDir: string; features: string[]; prompts: { featureId: string; issueMarkdown: string }[] }>;
  };
  const gradeMod = (await import(pathToFileURL(resolve(process.cwd(), 'evals/issues/grade-issues.mjs')).href)) as {
    gradeFeatures: (opts: { feature?: string; workspaceDir: string }) => Promise<{ total: number; passed: number; allPassed: boolean; results: { featureId: string; passed: boolean }[] }>;
  };

  const wsDir = await mkdtemp(join(tmpdir(), 'uc04-issues-ws-'));
  try {
    const setup = await setupMod.setupFeatureWorkspace({ feature: 'all', targetDir: wsDir });
    assert.deepEqual(setup.features, ['FEAT-01', 'FEAT-02', 'FEAT-03']);
    assert.equal(setup.prompts.length, 3);
    assert.equal(existsSync(join(wsDir, 'evals')), false, 'Hidden grading tests must not be exposed inside agent workspace');
    assert.equal(existsSync(join(wsDir, 'src', 'persistence', 'store.ts')), true);

    const report = await gradeMod.gradeFeatures({ feature: 'all', workspaceDir: wsDir });
    assert.equal(report.total, 3);
    assert.equal(report.passed, 3, JSON.stringify(report.results));
    assert.equal(report.allPassed, true);
  } finally {
    await rm(wsDir, { recursive: true, force: true });
  }
});
