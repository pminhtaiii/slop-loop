// Checks repository paths (including non-code files) and the shrinking legacy baseline.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const baselinePaths = ['scripts/ci/legacy-paths.json', 'scripts/ci/legacy-test-paths.json'];
const normalize = path => posix.normalize(path.replaceAll('\\', '/'));

export function forbiddenPath(input) {
  const path = normalize(input);
  return /uc0\d/i.test(path) || (/-v0\d$/i.test(posix.parse(path).name) && !/(?:^|\/)contracts\/(?:[^/]+\/)*v\d{2}\//.test(path));
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
}

export function checkRepository(root, base) {
  const revision = base ?? git(root, ['merge-base', 'HEAD', `origin/${process.env.GITHUB_BASE_REF || 'development'}`]).trim();
  const basePaths = git(root, ['ls-tree', '-rz', '--name-only', revision]).split('\0').filter(Boolean);
  const paths = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0')
    .filter(path => path && existsSync(resolve(root, path)));
  const diagnostics = [];
  const exceptions = baselinePaths.flatMap((baselinePath, index) => {
    const entries = readBaseline(readFileSync(resolve(root, baselinePath), 'utf8'));
    for (const path of entries) {
      if (path.startsWith('tests/') !== (index === 1)) diagnostics.push(`${path}: wrong baseline file (${baselinePath})`);
    }
    return entries;
  });
  // The first introduction may exempt only paths already present in the base tree.
  const previous = basePaths.includes(baselinePaths[0])
    ? baselinePaths.filter(path => basePaths.includes(path)).flatMap(path => readBaseline(git(root, ['show', `${revision}:${path}`])))
    : basePaths.filter(forbiddenPath);
  for (const path of exceptions) {
    if (!previous.includes(path)) diagnostics.push(`${path}: forbidden baseline addition`);
    if (!paths.includes(path) || !forbiddenPath(path)) diagnostics.push(`${path}: stale baseline entry`);
  }
  for (const path of paths) {
    if (forbiddenPath(path) && !exceptions.includes(path)) diagnostics.push(`${path}: use a behavior-based name`);
  }
  return diagnostics;
}

function readBaseline(text) {
  const value = JSON.parse(text);
  if (!Array.isArray(value) || value.some(path => typeof path !== 'string' || !path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || normalize(path).startsWith('../'))) {
    throw new Error('Legacy baseline must contain repository-relative paths.');
  }
  const paths = value.map(normalize);
  if (new Set(paths).size !== paths.length) throw new Error('Legacy baseline contains duplicate normalized paths.');
  return paths;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    let root = process.cwd();
    let base;
    for (let index = 0; index < args.length; index += 2) {
      if (!['--root', '--base'].includes(args[index]) || !args[index + 1]) throw new Error('Usage: behavior-naming.mjs [--root <checkout>] [--base <revision>]');
      if (args[index] === '--root') root = resolve(args[index + 1]);
      else base = args[index + 1];
    }
    const diagnostics = checkRepository(root, base);
    if (diagnostics.length) throw new Error(diagnostics.join('\n'));
    console.log('Behavior naming check passed.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
