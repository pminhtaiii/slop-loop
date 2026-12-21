/** Launch each controlled journey in a fresh process. Retain structured results only. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, select } from './journeys.mjs';

export function execute(args, timeout) {
  const start = Date.now();
  const env = {};
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'XDG_RUNTIME_DIR', 'CI'])
    if (process.env[key]) env[key] = process.env[key];
  const child = spawnSync(process.execPath, args, { cwd: root, timeout, killSignal: 'SIGKILL', encoding: 'utf8', env, maxBuffer: 4 * 1024 * 1024 });
  const status = child.error?.code === 'ETIMEDOUT' ? 'timeout' : child.error || child.status !== 0 ? 'failed' : 'passed';
  const frame = (child.stderr + child.stdout).match(/(?:[\w-]+\.)+(?:mjs|ts):\d+:\d+/u)?.[0];
  return { status, code: child.status, elapsedMs: Date.now() - start, ...(status !== 'passed' && frame ? { frame } : {}) };
}

if (import.meta.main) {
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
