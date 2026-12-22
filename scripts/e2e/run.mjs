import { fileURLToPath } from 'node:url';
/** Launch each controlled journey in a fresh process. Retain structured results only. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { root, select } from './journeys.mjs';

export function execute(args, timeout) {
  const start = Date.now();
  const env = {};
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'XDG_RUNTIME_DIR', 'CI'])
    if (process.env[key]) env[key] = process.env[key];
  const child = spawnSync(process.execPath, [join(root, 'scripts/e2e/supervise.mjs'), String(timeout), ...args], { cwd: root, encoding: 'utf8', env });
  if (child.status !== 0) throw Error('Journey supervisor failed. Stopping the suite before starting another file.');
  return { ...JSON.parse(child.stdout), elapsedMs: Date.now() - start };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const selected = select(args);
  if (!selected.length) throw Error('No journeys selected');
  const dir = join(root, '.agent-work/e2e');
  mkdirSync(dir, { recursive: true });
  const summary = join(dir, (args[1] ?? 'all') + '.json');
  const results = [];
  for (const { path, ids } of selected) {
    const label = ids.join(',') + ' ' + path;
    console.log('RUN', label);
    const test = path.endsWith('.test.ts');
    const result = execute(test ? ['--test', path] : [path], 180000);
    results.push({ path, ids, ...result });
    writeFileSync(summary, JSON.stringify({ planned: selected.length, results }, null, 2) + '\n');
    console.log(result.status.toUpperCase(), label, result.elapsedMs + 'ms', result.frame ?? '');
    if (result.status !== 'passed') process.exitCode = 1;
  }
  console.log('Summary:', summary);
}
