// .agents/skills is canonical. Sync manages only an untracked local link;
// check is read-only, and conversion refuses any differing local content.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const [command, flag, rootArg] = args;
if (!['check', 'sync'].includes(command) || (args.length !== 1 && (args.length !== 3 || flag !== '--root'))) {
  console.error('Usage: node scripts/ci/skill-trees.mjs <check|sync> [--root <checkout>]');
  process.exit(1);
}
const root = rootArg ? resolve(rootArg) : resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const canonical = join(root, '.agents/skills');
const mirror = join(root, '.claude/skills');
if (!lstatSync(canonical, { throwIfNoEntry: false })?.isDirectory()) {
  console.error('Canonical skill tree is missing: .agents/skills');
  process.exit(1);
}
const local = lstatSync(mirror, { throwIfNoEntry: false });

function files(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? files(join(directory, entry.name), name) : [name];
  });
}

function link() {
  mkdirSync(dirname(mirror), { recursive: true });
  symlinkSync(process.platform === 'win32' ? canonical : relative(dirname(mirror), canonical), mirror, process.platform === 'win32' ? 'junction' : 'dir');
  console.log('Linked .claude/skills -> .agents/skills');
}

if (local?.isSymbolicLink()) {
  if (!existsSync(mirror) || realpathSync(mirror) !== realpathSync(canonical)) {
    console.error('Wrong local skill link: .claude/skills');
    process.exit(1);
  }
  console.log('Skill link already points to .agents/skills; no changes');
} else if (local) {
  if (!local.isDirectory()) {
    console.error('Local skill path is not a directory: .claude/skills');
    process.exit(1);
  }
  const canonicalFiles = files(canonical);
  const localFiles = files(mirror);
  const failures = [];
  for (const file of localFiles) {
    if (!canonicalFiles.includes(file)) failures.push(`Mirror-only file: ${file}`);
    else if (!lstatSync(join(mirror, file)).isFile() || !lstatSync(join(canonical, file)).isFile() || !readFileSync(join(mirror, file)).equals(readFileSync(join(canonical, file))))
      failures.push(`Content drift: ${file}`);
  }
  if (command === 'check') {
    for (const file of canonicalFiles) {
      if (!localFiles.includes(file)) failures.push(`Missing mirror file: ${file}`);
    }
  }
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  if (command === 'sync') {
    // mirror is the fixed absolute child of the selected checkout, checked as a
    // real directory above; all local files were compared before any deletion.
    rmSync(mirror, { recursive: true });
    link();
  } else console.log('Local skill directory agrees; no changes');
} else if (command === 'check') {
  console.log('Local skill link absent; no changes');
} else {
  link();
}
