#!/usr/bin/env node
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ISSUES_ROOT = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(ISSUES_ROOT, '../..');
const FEATURES_DIR = join(ISSUES_ROOT, 'features');

export async function listFeatureIds() {
  const entries = await readdir(FEATURES_DIR, { withFileTypes: true });
  return entries
    .filter(e => e.isDirectory())
    .map(e => e.name)
    .sort();
}

export async function setupFeatureWorkspace({ feature = 'all', targetDir, repoRoot = REPO_ROOT }) {
  const allFeatures = await listFeatureIds();
  const selected = feature === 'all' ? allFeatures : [feature];
  for (const id of selected) {
    if (!allFeatures.includes(id)) throw new Error(`Unknown feature ID: ${id}`);
  }

  const dest = resolve(targetDir);
  await mkdir(dest, { recursive: true });
  for (const item of ['package.json', 'tsconfig.json', 'src']) {
    const srcPath = join(repoRoot, item);
    if (existsSync(srcPath)) {
      await cp(srcPath, join(dest, item), { recursive: true, force: true });
    }
  }
  // Ensure hidden grading tests are never present inside the agent workspace.
  await rm(join(dest, 'evals'), { recursive: true, force: true });

  const prompts = [];
  for (const id of selected) {
    prompts.push({
      featureId: id,
      issueMarkdown: await readFile(join(FEATURES_DIR, id, 'issue.md'), 'utf8'),
    });
  }
  return { workspaceDir: dest, features: selected, prompts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      feature: { type: 'string', default: 'all' },
      'target-dir': { type: 'string' },
    },
  });
  if (!values['target-dir']) {
    console.error('Usage: node evals/issues/setup-issues.mjs --feature <FEAT-01|all> --target-dir <dir>');
    process.exit(1);
  }
  const result = await setupFeatureWorkspace({ feature: values.feature, targetDir: values['target-dir'] });
  console.log(JSON.stringify({ ok: true, workspaceDir: result.workspaceDir, features: result.features, prompts: result.prompts }, null, 2));
}
