// Publishes repository ticket ledgers as stable issue pairs and reconciles their blocking edges.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPairedIssues } from './paired-issues.mjs';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const usage = 'Usage: node scripts/agents/publish-tickets.mjs --feature specs/<feature> --key-prefix <prefix> [--dry-run] [--root <checkout>]';
const triageLabels = ['needs-triage', 'needs-info', 'ready-for-agent', 'ready-for-human', 'wontfix'];

function execute(binary, args, cwd, timeout = 30_000) {
  const result = spawnSync(binary, args, { cwd, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || result.stdout || `${binary} failed (${result.status})`);
  return result.stdout.trim();
}

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index++) {
    const name = args[index].slice(2);
    if (!args[index].startsWith('--') || !['feature', 'key-prefix', 'dry-run', 'root'].includes(name) || Object.hasOwn(values, name)) throw new Error(usage);
    const value = name === 'dry-run' ? true : args[++index];
    if (!value || (typeof value === 'string' && value.startsWith('--'))) throw new Error(usage);
    values[name] = value;
  }
  if (!/^specs\/[a-z0-9][a-z0-9-]*$/.test(values.feature ?? '') || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values['key-prefix'] ?? '') || values['key-prefix'].length > 77) throw new Error(usage);
  return values;
}

async function loadTickets(root, feature) {
  const directory = resolve(root, feature, 'tickets');
  const files = (await readdir(directory)).filter(file => /^\d{2}-.+\.md$/.test(file)).sort();
  if (!files.length) throw new Error('No tickets/NN-*.md files found.');
  const tickets = await Promise.all(
    files.map(async file => {
      const body = (await readFile(resolve(directory, file), 'utf8')).replaceAll('\r\n', '\n');
      const nn = file.slice(0, 2);
      const title = body.match(/^# (\d{2}): (.+)$/m);
      const blocked = body.match(/^\*\*Blocked by:\*\*[^\S\n]*(.+)$/m)?.[1];
      const status = body.match(/^\*\*Status:\*\*[^\S\n]*`?([a-z-]+)`?[^\S\n]*$/m)?.[1];
      if (title?.[1] !== nn || !blocked || !['ready-for-agent', 'pending-dependencies', 'in-progress', 'done'].includes(status)) throw new Error(`Invalid ticket metadata: ${file}`);
      const blockers = /^None\b/i.test(blocked) ? [] : [...new Set(blocked.match(/\b\d{2}\b/g) ?? [])];
      if (!/^None\b/i.test(blocked) && !blockers.length) throw new Error(`Invalid blockers: ${file}`);
      return { nn, title: title[2].trim(), body, status, blockers, file: relative(root, resolve(directory, file)).split(sep).join('/') };
    }),
  );
  const byNumber = new Map(tickets.map(ticket => [ticket.nn, ticket]));
  if (byNumber.size !== tickets.length) throw new Error('Duplicate ticket numbers.');
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();
  function visit(nn) {
    const ticket = byNumber.get(nn);
    if (!ticket) throw new Error(`Unknown blocker: ${nn}`);
    if (visiting.has(nn)) throw new Error(`Cyclic ticket dependencies: ${nn}`);
    if (visited.has(nn)) return;
    visiting.add(nn);
    ticket.blockers.forEach(visit);
    visiting.delete(nn);
    visited.add(nn);
    ordered.push(ticket);
  }
  tickets.forEach(ticket => visit(ticket.nn));
  return ordered;
}

/** Publishes through the paired helper; dry-run validates the graph without executing commands or writing receipts. */
export async function runPublishTickets(args, dependencies = {}) {
  const values = parseArgs(args);
  const root = resolve(values.root ?? defaultRoot);
  const tickets = await loadTickets(root, values.feature);
  const done = new Set(tickets.filter(ticket => ticket.status === 'done').map(ticket => ticket.nn));
  const call = argv => (dependencies.execute ?? execute)('gh', argv, root, 30_000);
  const results = [];
  const published = new Map();
  const ids = new Map();
  const scratch = values['dry-run'] ? null : await mkdtemp(resolve(tmpdir(), 'publish-tickets-'));
  try {
    for (const ticket of tickets) {
      const key = `${values['key-prefix']}-${ticket.nn}`;
      const ready = ['done', 'in-progress'].includes(ticket.status) || ticket.blockers.every(nn => done.has(nn));
      const summary = { key, file: ticket.file, primary: null, submission: null, label: ready ? 'ready-for-agent' : null, blockers: ticket.blockers };
      if (!values['dry-run']) {
        const bodyFile = resolve(scratch, key + '.md');
        await writeFile(bodyFile, `Repository ticket file: \`${ticket.file}\`. Spec: \`${values.feature}/spec.md\`.\n\n${ticket.body}`);
        const pair = await runPairedIssues(
          [
            'publish',
            '--key',
            key,
            '--title',
            `${values.feature.split('/').at(-1).replace(/^\d+-/, '').replaceAll('-', ' ')} ${ticket.nn}: ${ticket.title}`,
            '--body-file',
            bodyFile,
            '--label',
            summary.label ?? 'needs-triage',
            '--root',
            root,
          ],
          dependencies,
        );
        summary.primary = pair.primary;
        summary.submission = pair.submission;
        for (const side of ['primary', 'submission']) {
          const issue = pair[side];
          const remote = JSON.parse(call(['api', `repos/${issue.repository}/issues/${issue.number}`]));
          if (!Number.isSafeInteger(remote.id) || remote.id < 1 || !Array.isArray(remote.labels)) throw new Error('GitHub returned invalid issue metadata.');
          ids.set(`${ticket.nn}/${side}`, remote.id);
          const unwanted = remote.labels.map(label => (typeof label === 'string' ? label : label.name)).filter(label => triageLabels.includes(label) && label !== summary.label);
          if (unwanted.length) call(['issue', 'edit', String(issue.number), '--repo', issue.repository, ...unwanted.flatMap(label => ['--remove-label', label])]);
        }
      }
      results.push(summary);
      published.set(ticket.nn, summary);
    }
    if (!values['dry-run']) {
      for (const ticket of tickets) {
        for (const side of ['primary', 'submission']) {
          if (!ticket.blockers.length) continue;
          const issue = published.get(ticket.nn)[side];
          const endpoint = `repos/${issue.repository}/issues/${issue.number}/dependencies/blocked_by`;
          const pages = JSON.parse(call(['api', '--paginate', '--slurp', '--method', 'GET', endpoint + '?per_page=100']));
          if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page))) throw new Error('Could not confirm complete blocked_by pagination.');
          const existing = new Set(pages.flat().map(edge => edge.id));
          for (const blocker of ticket.blockers) {
            const id = ids.get(`${blocker}/${side}`);
            if (!existing.has(id)) {
              call(['api', '--method', 'POST', endpoint, '-F', `issue_id=${id}`]);
              existing.add(id);
            }
          }
        }
      }
    }
    return results;
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPublishTickets(process.argv.slice(2))
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
