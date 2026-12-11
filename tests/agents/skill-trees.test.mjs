import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../../scripts/ci/skill-trees.mjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'skill-trees-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.agents/skills/sample'), { recursive: true });
  writeFileSync(join(root, '.agents/skills/sample/SKILL.md'), '# Sample\n');
  return root;
}

function run(root, command = 'check') {
  const result = spawnSync(process.execPath, [cli, command, '--root', root], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function assertLinked(root) {
  assert.equal(lstatSync(join(root, '.claude/skills')).isSymbolicLink(), true);
  assert.equal(realpathSync(join(root, '.claude/skills')), realpathSync(join(root, '.agents/skills')));
}

test('check accepts absent local skills without creating them; sync creates the link', t => {
  const root = fixture(t);
  assert.equal(run(root).status, 0);
  assert.equal(lstatSync(join(root, '.claude/skills'), { throwIfNoEntry: false }), undefined);
  const result = run(root, 'sync');
  assert.equal(result.status, 0, result.stderr);
  assertLinked(root);
  assert.equal(readFileSync(join(root, '.claude/skills/sample/SKILL.md'), 'utf8'), '# Sample\n');
});

test('sync and check leave an existing canonical link unchanged', t => {
  const root = fixture(t);
  const link = join(root, '.claude/skills');
  const target = join(root, '.agents/skills');
  mkdirSync(join(root, '.claude'));
  symlinkSync(process.platform === 'win32' ? target : relative(join(root, '.claude'), target), link, process.platform === 'win32' ? 'junction' : 'dir');
  const before = lstatSync(link).mtimeMs;
  for (const command of ['sync', 'check']) {
    const result = run(root, command);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /already points.*no changes/);
    assertLinked(root);
    assert.equal(lstatSync(link).mtimeMs, before);
  }
});

test('check accepts an identical directory read-only and sync converts it to the link', t => {
  const root = fixture(t);
  mkdirSync(join(root, '.claude/skills/sample'), { recursive: true });
  writeFileSync(join(root, '.claude/skills/sample/SKILL.md'), '# Sample\n');
  assert.equal(run(root).status, 0);
  assert.equal(lstatSync(join(root, '.claude/skills')).isSymbolicLink(), false);
  const result = run(root, 'sync');
  assert.equal(result.status, 0, result.stderr);
  assertLinked(root);
});

test('sync converts an incomplete directory without changing canonical content', t => {
  const root = fixture(t);
  mkdirSync(join(root, '.claude/skills'), { recursive: true });
  const check = run(root);
  assert.equal(check.status, 1);
  assert.match(check.stderr, /Missing mirror file: sample\/SKILL.md/);
  const result = run(root, 'sync');
  assert.equal(result.status, 0, result.stderr);
  assertLinked(root);
  assert.equal(readFileSync(join(root, '.agents/skills/sample/SKILL.md'), 'utf8'), '# Sample\n');
});

for (const kind of ['drifted', 'mirror-only']) {
  test(`check and sync refuse a ${kind} directory, naming files without modifying either tree`, t => {
    const root = fixture(t);
    mkdirSync(join(root, '.claude/skills/sample'), { recursive: true });
    writeFileSync(join(root, '.claude/skills/sample/SKILL.md'), kind === 'drifted' ? '# Local\n' : '# Sample\n');
    if (kind === 'mirror-only') writeFileSync(join(root, '.claude/skills/sample/local.md'), 'Keep local\n');
    for (const command of ['check', 'sync']) {
      const result = run(root, command);
      assert.equal(result.status, 1);
      assert.match(result.stderr, kind === 'drifted' ? /Content drift: sample\/SKILL.md/ : /Mirror-only file: sample\/local.md/);
      assert.equal(lstatSync(join(root, '.claude/skills')).isSymbolicLink(), false);
      assert.equal(readFileSync(join(root, '.claude/skills/sample/SKILL.md'), 'utf8'), kind === 'drifted' ? '# Local\n' : '# Sample\n');
      if (kind === 'mirror-only') assert.equal(readFileSync(join(root, '.claude/skills/sample/local.md'), 'utf8'), 'Keep local\n');
      assert.equal(readFileSync(join(root, '.agents/skills/sample/SKILL.md'), 'utf8'), '# Sample\n');
    }
  });
}

test('sync refuses a wrong link without changing its target', t => {
  const root = fixture(t);
  mkdirSync(join(root, '.claude'));
  const other = join(root, 'other');
  mkdirSync(other);
  writeFileSync(join(other, 'local.md'), 'Keep target\n');
  symlinkSync(other, join(root, '.claude/skills'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const command of ['check', 'sync']) {
    const result = run(root, command);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Wrong local skill link/);
    assert.equal(realpathSync(join(root, '.claude/skills')), realpathSync(other));
    assert.equal(readFileSync(join(other, 'local.md'), 'utf8'), 'Keep target\n');
  }
});
