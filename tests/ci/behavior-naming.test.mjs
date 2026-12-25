import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { forbiddenPath } from '../../scripts/ci/behavior-naming.mjs';

const script = resolve('scripts/ci/behavior-naming.mjs');
const evidence = resolve('.agent-work/review012/repair03');
mkdirSync(evidence, { recursive: true });

function fixture(paths, exceptions = [], combinedBaseline = false) {
  const root = mkdtempSync(`${evidence}/fixture-`);
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe' });
  const write = (path, content = '') => {
    mkdirSync(resolve(root, path, '..'), { recursive: true });
    writeFileSync(resolve(root, path), content);
  };
  git('init');
  for (const path of paths) write(path);
  write('scripts/ci/legacy-paths.json', JSON.stringify(exceptions.filter(path => combinedBaseline || !path.startsWith('tests/'))));
  if (!combinedBaseline) write('scripts/ci/legacy-test-paths.json', JSON.stringify(exceptions.filter(path => path.startsWith('tests/'))));
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'baseline');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { root, write, run: () => spawnSync(process.execPath, [script, '--root', root, '--base', 'HEAD'], { encoding: 'utf8', windowsHide: true }) };
}

test('lint rejects numbered paths anywhere, including non-TypeScript files', () => {
  const repo = fixture(['behavior/readme.md']);
  repo.write('docs/prefixUc03suffix/notes.txt');
  const result = repo.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /docs\/prefixUc03suffix\/notes.txt/);
});

test('version suffix exemption is limited to versioned contract folders on either path separator', () => {
  for (const path of ['docs/report-v02.md', 'src/UC09thing.json', 'src/contracts/v02/Uc01-v02.ts', 'src/v02/report-v01.ts', 'src/contracts/v2/report-v01.ts']) {
    assert.equal(forbiddenPath(path), true, path);
    assert.equal(forbiddenPath(path.replaceAll('/', '\\')), true, path);
  }
  for (const path of [
    'docs/behavior.md',
    'contracts/v02/report-v01.ts',
    'src/contracts/v02/report-v01.ts',
    'src/contracts/approvals/v02/report-v01.ts',
    'src/contracts/v99/nested/report-v09.json',
    'docs/report-v012.md',
  ]) {
    assert.equal(forbiddenPath(path), false, path);
    assert.equal(forbiddenPath(path.replaceAll('/', '\\')), false, path);
  }
});

test('legacy baseline may shrink but cannot grow, swap paths or retain stale entries', () => {
  const repo = fixture(['src/uc03/old.ts', 'docs/old-v02.md'], ['src/uc03/old.ts', 'docs/old-v02.md']);
  assert.equal(repo.run().status, 0);
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['src\\uc03\\old.ts', 'docs/old-v02.md']));
  assert.equal(repo.run().status, 0, 'separators normalize before base comparison');
  repo.write('docs/new-uc01.txt');
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['src/uc03/old.ts', 'docs/old-v02.md', 'docs/new-uc01.txt']));
  assert.match(repo.run().stderr, /docs\/new-uc01.txt:.*baseline addition/);
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['src/uc03/old.ts', 'docs/new-uc01.txt']));
  assert.equal(repo.run().status, 1, 'equal-size swap is rejected');
  rmSync(resolve(repo.root, 'docs/new-uc01.txt'));
  rmSync(resolve(repo.root, 'docs/old-v02.md'));
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['src/uc03/old.ts', 'docs/old-v02.md']));
  assert.match(repo.run().stderr, /docs\/old-v02.md:.*stale/);
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['src/uc03/old.ts']));
  assert.equal(repo.run().status, 0, 'removal passes');
  renameSync(resolve(repo.root, 'src/uc03/old.ts'), resolve(repo.root, 'src/uc03/new.ts'));
  const moved = repo.run();
  assert.equal(moved.status, 1);
  assert.match(moved.stderr, /src\/uc03\/new.ts:.*behavior-based/);
});

test('split baselines preserve legacy test exemptions and reject paths in the wrong file', () => {
  const repo = fixture(['src/uc03/old.ts', 'tests/uc03/old.test.ts'], ['src/uc03/old.ts', 'tests/uc03/old.test.ts'], true);
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['src/uc03/old.ts']));
  repo.write('scripts/ci/legacy-test-paths.json', JSON.stringify(['tests\\uc03\\old.test.ts']));
  assert.equal(repo.run().status, 0, 'splitting a pre-existing baseline preserves exemptions');
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['tests/uc03/old.test.ts']));
  repo.write('scripts/ci/legacy-test-paths.json', JSON.stringify(['src/uc03/old.ts']));
  const result = repo.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tests\/uc03\/old.test.ts:.*wrong baseline file/);
  assert.match(result.stderr, /src\/uc03\/old.ts:.*wrong baseline file/);
});

test('test baseline rejects additions, swaps and stale paths while allowing removals', () => {
  const repo = fixture(['tests/uc03/old.ts'], ['tests/uc03/old.ts']);
  assert.equal(repo.run().status, 0);
  repo.write('tests/uc03/new.ts');
  repo.write('scripts/ci/legacy-test-paths.json', JSON.stringify(['tests/uc03/old.ts', 'tests/uc03/new.ts']));
  assert.match(repo.run().stderr, /tests\/uc03\/new.ts:.*baseline addition/);
  repo.write('scripts/ci/legacy-test-paths.json', JSON.stringify(['tests/uc03/new.ts']));
  assert.match(repo.run().stderr, /tests\/uc03\/new.ts:.*baseline addition/);
  rmSync(resolve(repo.root, 'tests/uc03/new.ts'));
  rmSync(resolve(repo.root, 'tests/uc03/old.ts'));
  repo.write('scripts/ci/legacy-test-paths.json', JSON.stringify(['tests/uc03/old.ts']));
  assert.match(repo.run().stderr, /tests\/uc03\/old.ts:.*stale baseline/);
  repo.write('scripts/ci/legacy-test-paths.json', '[]');
  assert.equal(repo.run().status, 0);
});

test('pnpm run lint checks isolated good and bad paths and baseline changes', () => {
  const repo = fixture(['behavior/readme.md']);
  repo.write('package.json', JSON.stringify({ type: 'module', scripts: { lint: JSON.parse(readFileSync('package.json', 'utf8')).scripts.lint } }));
  repo.write('scripts/ci/behavior-naming.mjs', readFileSync(script, 'utf8'));
  repo.write('eslint.config.mjs', readFileSync('eslint.config.mjs', 'utf8'));
  const lint = label => {
    const result = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['run', 'lint'], {
      cwd: repo.root,
      // The outer PR may target a stacked branch absent from this isolated repository.
      env: { ...process.env, GITHUB_BASE_REF: 'main' },
      encoding: 'utf8',
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    writeFileSync(resolve(evidence, `lint-${label}.log`), `exit=${result.status}\n${result.stdout}\n${result.stderr}`);
    return result;
  };
  const good = lint('good');
  assert.equal(good.status, 0, good.stderr);
  repo.write('behavior/nestedUc02file.txt');
  const bad = lint('bad');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /behavior\/nestedUc02file.txt/);
  repo.write('scripts/ci/legacy-paths.json', JSON.stringify(['behavior/nestedUc02file.txt']));
  assert.match(lint('addition').stderr, /baseline addition/);
  rmSync(resolve(repo.root, 'behavior/nestedUc02file.txt'));
  assert.match(lint('stale').stderr, /stale baseline/);
  repo.write('scripts/ci/legacy-paths.json', '[]');
  assert.equal(lint('removed').status, 0);
});
