import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('every candidate job shares the frozen install after verifying the checkout', () => {
  for (const lane of ['contributor', 'runtime']) {
    const workflow = read('.github/workflows/' + lane + '-checks.yml');
    const jobs = workflow
      .split('\njobs:\n')[1]
      .split(/^  [a-z-]+:$/m)
      .slice(1);
    assert.equal(jobs.length, lane === 'contributor' ? 4 : 2);
    for (const job of jobs) {
      assert.match(job, /node-version: '24'/);
      assert.match(job, /git rev-parse HEAD[\s\S]*exit 1[\s\S]*\n      - name: Install dependencies\n        run: node scripts\/ci\/setup\.mjs\n/);
      assert.doesNotMatch(job, /actions\/cache@|pnpm install/);
    }
  }
  assert.match(read('.github/workflows/contributor-checks.yml'), /run: node scripts\/ci\/setup\.mjs[\s\S]*run: node scripts\/ci\/check-dependency-install\.mjs/);
});

test('cold and warm installs accept a consistent lockfile and refuse stale dependencies', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ci-setup-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts/ci'), { recursive: true });
  for (const name of ['setup', 'check-dependency-install']) {
    const path = 'scripts/ci/' + name + '.mjs';
    copyFileSync(new URL('../../' + path, import.meta.url), join(cwd, path));
  }
  const manifest = join(cwd, 'package.json');
  writeFileSync(manifest, '{"private":true}');
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\nimporters:\n  .: {}\n");
  const env = { ...process.env, PNPM_CONFIG_OFFLINE: 'true', PNPM_CONFIG_CACHE_DIR: join(cwd, 'cache'), PNPM_CONFIG_STORE_DIR: join(cwd, 'store') };
  function run(script) {
    const result = spawnSync(process.execPath, ['scripts/ci/' + script + '.mjs'], { cwd, env, encoding: 'utf8', windowsHide: true });
    assert.ifError(result.error);
    return { status: result.status, output: result.stdout + result.stderr };
  }
  for (const state of ['cold', 'warm']) {
    const start = Date.now();
    const install = run('setup');
    t.diagnostic(state + ' setup including Node startup (ms) ' + (Date.now() - start));
    assert.equal(install.status, 0, install.output);
  }
  const fresh = run('check-dependency-install');
  assert.equal(fresh.status, 0, fresh.output);
  assert.match(fresh.output, /fresh metadata/);
  writeFileSync(manifest, '{"private":true,"dependencies":{"stale":"1.0.0"}}');
  const stale = run('setup');
  assert.notEqual(stale.status, 0);
  assert.match(stale.output, /ERR_PNPM_OUTDATED_LOCKFILE/);
});
