#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ISSUES_ROOT = dirname(fileURLToPath(import.meta.url));
const FEATURES_DIR = join(ISSUES_ROOT, 'features');

async function listFeatureIds() {
  const entries = await readdir(FEATURES_DIR, { withFileTypes: true });
  return entries
    .filter(e => e.isDirectory())
    .map(e => e.name)
    .sort();
}

const DEFAULT_FEATURE_TIMEOUT_MS = 30_000;

export async function gradeFeatures({ feature = 'all', workspaceDir, timeoutMs = DEFAULT_FEATURE_TIMEOUT_MS }) {
  const workspace = resolve(workspaceDir);
  if (!existsSync(workspace)) throw new Error(`Workspace does not exist: ${workspace}`);

  const allFeatures = await listFeatureIds();
  const selected = feature === 'all' ? allFeatures : [feature];
  for (const id of selected) {
    if (!allFeatures.includes(id)) throw new Error(`Unknown feature ID: ${id}`);
  }

  const stageDir = await mkdtemp(join(tmpdir(), 'uc04-grade-stage-'));
  const results = [];
  try {
    for (const id of selected) {
      const hiddenDir = join(FEATURES_DIR, id, 'hidden-tests');
      const stagedTestDir = join(stageDir, id);
      await cp(hiddenDir, stagedTestDir, { recursive: true });
      const testFile = join(stagedTestDir, 'acceptance.test.mjs');
      const run = spawnSync(process.execPath, ['--test', testFile], {
        cwd: workspace,
        env: { ...process.env, UC04_WORKSPACE_ROOT: workspace },
        encoding: 'utf8',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
      });
      const timedOut = (run.error && 'code' in run.error && run.error.code === 'ETIMEDOUT') || run.signal === 'SIGKILL';
      results.push({
        featureId: id,
        passed: !timedOut && run.status === 0,
        timedOut,
        exitCode: run.status ?? 1,
        output: (run.stdout || '') + (run.stderr || '') + (timedOut ? `\nTimed out after ${timeoutMs}ms` : ''),
      });
    }
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }

  const passedCount = results.filter(r => r.passed).length;
  return {
    total: results.length,
    passed: passedCount,
    failed: results.length - passedCount,
    allPassed: passedCount === results.length,
    results,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      feature: { type: 'string', default: 'all' },
      workspace: { type: 'string', default: '.' },
      json: { type: 'boolean', default: false },
    },
  });
  const report = await gradeFeatures({ feature: values.feature, workspaceDir: values.workspace });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const r of report.results) {
      console.log(`${r.featureId}: ${r.passed ? 'PASS' : 'FAIL'} (exit ${r.exitCode})`);
    }
  }
  process.exit(report.allPassed ? 0 : 1);
}
