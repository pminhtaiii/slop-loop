// Writes a local merger brief; git supplies candidate facts, the coordinator supplies criteria.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const usage = 'node scripts/agents/merger-brief.mjs --checkout <path> --base <ref> --criteria <file> --output <file>';

function main() {
  const { values } = parseArgs({
    options: {
      checkout: { type: 'string' },
      base: { type: 'string' },
      criteria: { type: 'string' },
      output: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  for (const name of ['checkout', 'base', 'criteria', 'output']) {
    if (!values[name]?.trim()) throw new Error(`--${name} is required.\n${usage}`);
  }
  const criteria = readFileSync(values.criteria, 'utf8');
  if (!criteria.trim()) throw new Error('The criteria body must not be empty.');
  const checkout = realpathSync(values.checkout);
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const head = git('rev-parse', '--verify', 'HEAD^{commit}').trim();
  const shortHead = git('rev-parse', '--short', head).trim();
  const base = git('rev-parse', '--verify', '--end-of-options', `${values.base}^{commit}`).trim();
  const branch = git('branch', '--show-current').trim() || '(detached HEAD)';
  const files = git('diff', '--name-only', '-z', `${base}...${head}`, '--').split('\0').filter(Boolean);
  const body = criteria.replaceAll('<base>..<head>', `${base}..${head}`);
  const brief = `# Merger brief

## Candidate

- Branch: \`${branch}\`
- Head: \`${head}\` (short \`${shortHead}\`)
- Base: \`${base}\`
- Checkout: \`${checkout}\`. It is already on the candidate; do not switch branches.
- Changed files:
${files.length ? files.map(file => `  - \`${file}\``).join('\n') : '  - (none)'}

## Role

You are the merger. Check integration and the definition of done only. No defect hunting. No edits, commits or pushes, no credentials, no network calls.

## Criteria

${body.trimEnd()}

## Output

Return one verdict per criterion with observed evidence, candidate head and verification commands with exit codes. Report gaps to the coordinator; do not change the criteria.
`;
  // Exclusive creation prevents accidentally replacing criteria, tracked files or an earlier brief.
  writeFileSync(values.output, brief, { flag: 'wx' });
  for (const sha of new Set(criteria.match(/\b[0-9a-f]{7,64}\b/gi) ?? [])) {
    if (/[a-f]/i.test(sha) && ![head, base].some(actual => actual.startsWith(sha.toLowerCase()))) {
      console.error(`Warning: literal SHA ${sha} differs from candidate head and base; review the criteria.`);
    }
  }
  console.log(`Wrote ${values.output}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
