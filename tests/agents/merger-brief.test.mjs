import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const command = fileURLToPath(new URL('../../scripts/agents/merger-brief.mjs', import.meta.url));

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'merger brief-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--initial-branch=feat/candidate');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'original.txt'), 'base\n');
  git('add', '.');
  git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('tag', 'brief-base');
  writeFileSync(join(root, 'new file.txt'), 'candidate\n');
  git('add', '.');
  git('commit', '-m', 'candidate');
  const head = git('rev-parse', 'HEAD');
  const criteria = join(root, 'criteria.md');
  const output = join(root, 'brief.md');
  const run = (...extra) => spawnSync(process.execPath, [command, '--checkout', root, '--base', 'brief-base', '--criteria', criteria, '--output', output, ...extra], { encoding: 'utf8' });
  return { root, git, base, head, criteria, output, run };
}

test('CLI writes git-bound candidate facts and replaces every criteria range in the existing layout', t => {
  const f = fixture(t);
  writeFileSync(f.criteria, '- Scope: `git diff --stat <base>..<head>`\n- Inspect <base>..<head>.\n');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const brief = readFileSync(f.output, 'utf8');
  assert.deepEqual(
    [...brief.matchAll(/^## (.+)$/gm)].map(match => match[1]),
    ['Candidate', 'Role', 'Criteria', 'Output'],
  );
  assert.ok(brief.includes(`Branch: \`${f.git('branch', '--show-current')}\``));
  assert.ok(brief.includes(`Head: \`${f.head}\` (short \`${f.git('rev-parse', '--short', 'HEAD')}\`)`));
  assert.ok(brief.includes(`Base: \`${f.base}\``));
  assert.ok(brief.includes(`Checkout: \`${f.root}\``));
  assert.equal(brief.split(`${f.base}..${f.head}`).length - 1, 2);
  assert.doesNotMatch(brief, /<base>|<head>/);
  assert.ok(brief.includes(`  - \`${f.git('diff', '--name-only', `${f.base}..${f.head}`)}\``));
  assert.match(brief, /No edits, commits or pushes/);
  assert.match(brief, /one verdict per criterion/);
});

test('changed files exclude base-side commits made after the candidate fork', t => {
  const f = fixture(t);
  f.git('checkout', '-b', 'advanced-base', 'brief-base');
  writeFileSync(join(f.root, 'base-only.txt'), 'base advanced\n');
  f.git('add', 'base-only.txt');
  f.git('commit', '-m', 'advance base');
  f.git('checkout', 'feat/candidate');
  writeFileSync(f.criteria, '- Inspect <base>..<head>.');
  const result = f.run('--base', 'advanced-base');
  assert.equal(result.status, 0, result.stderr);
  const brief = readFileSync(f.output, 'utf8');
  assert.match(brief, /new file\.txt/);
  assert.doesNotMatch(brief, /base-only\.txt/);
});

test('CLI warns about stale literal SHAs while preserving coordinator criteria and accepting current abbreviations', t => {
  const f = fixture(t);
  const stale = 'abcdef1234567890abcdef1234567890abcdef1234';
  writeFileSync(f.criteria, `- Check ${stale} and abcdef1.\n- Current ${f.head}, ${f.base}, ${f.head.slice(0, 8)}, ${f.base.slice(0, 7)}.\n- Range <base>..<head>.\n`);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, new RegExp(`Warning: literal SHA ${stale}`));
  assert.match(result.stderr, /Warning: literal SHA abcdef1 /);
  assert.equal(result.stderr.trim().split('\n').length, 2);
  assert.ok(readFileSync(f.output, 'utf8').includes(stale));
});

test('SHA warnings ignore numeric dates and hex substrings inside words', t => {
  const f = fixture(t);
  writeFileSync(f.criteria, '- Review dated 20261207, number 1234567890123, word abcdef123xyz and stale abcdef123.');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Warning: literal SHA abcdef123 /);
  assert.equal(result.stderr.trim().split('\n').length, 1);
});

test('CLI excludes dirty files and handles detached HEAD with an empty committed range', t => {
  const f = fixture(t);
  f.git('checkout', '--detach', 'brief-base');
  writeFileSync(join(f.root, 'untracked.txt'), 'not committed');
  writeFileSync(join(f.root, 'original.txt'), 'dirty');
  writeFileSync(f.criteria, '- Inspect <base>..<head>.');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const brief = readFileSync(f.output, 'utf8');
  assert.match(brief, /Branch: `\(detached HEAD\)`/);
  assert.match(brief, /Changed files:\n {2}- \(none\)/);
  assert.ok(brief.includes(`${f.base}..${f.base}`));
  assert.doesNotMatch(brief, /untracked.txt|original.txt/);
});

test('CLI refuses invalid inputs and never overwrites an existing output or criteria file', t => {
  const f = fixture(t);
  writeFileSync(f.criteria, '- Valid criteria.');
  writeFileSync(f.output, 'previous brief');
  assert.equal(f.run().status, 1);
  assert.equal(readFileSync(f.output, 'utf8'), 'previous brief');
  rmSync(f.output);
  for (const [flag, value] of [
    ['--base', 'missing-ref'],
    ['--base', '--all'],
    ['--checkout', join(f.root, 'missing')],
    ['--criteria', join(f.root, 'missing.md')],
    ['--output', f.criteria],
  ]) {
    const result = f.run(flag, value);
    assert.equal(result.status, 1, `${flag}: ${result.stderr}`);
  }
  assert.equal(readFileSync(f.criteria, 'utf8'), '- Valid criteria.');
  writeFileSync(f.criteria, '  \n');
  assert.equal(f.run().status, 1);
  assert.throws(() => readFileSync(f.output), { code: 'ENOENT' });
  const missing = spawnSync(process.execPath, [command], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--checkout is required/);
  const help = spawnSync(process.execPath, [command, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--checkout <path> --base <ref> --criteria <file> --output <file>/);
});
