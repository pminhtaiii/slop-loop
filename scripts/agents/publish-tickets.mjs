// Publishes repository ticket ledgers as stable issue pairs and reconciles their blocking edges.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { labels, runPairedIssues } from './paired-issues.mjs';
import { execute } from './pr-workflow.mjs';
import { validateTicketLedger } from './planning-ticket-ledger.mjs';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const usage = 'Usage: node scripts/agents/publish-tickets.mjs --feature specs/<feature> --key-prefix <prefix> [--dry-run] [--root <checkout>]';
const triageLabels = Object.keys(labels);
const MAX_KEY_PREFIX_LENGTH = 77;

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index++) {
    const name = args[index].slice(2);
    if (!args[index].startsWith('--') || !['feature', 'key-prefix', 'dry-run', 'root'].includes(name) || Object.hasOwn(values, name)) throw new Error(usage);
    const value = name === 'dry-run' ? true : args[++index];
    if (!value || (typeof value === 'string' && value.startsWith('--'))) throw new Error(usage);
    values[name] = value;
  }
  if (!/^specs\/[a-z0-9][a-z0-9-]*$/.test(values.feature ?? '') || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values['key-prefix'] ?? '') || values['key-prefix'].length > MAX_KEY_PREFIX_LENGTH)
    throw new Error(usage);
  return values;
}

/** Publishes through the paired helper; dry-run validates the graph without executing commands or writing receipts. */
export async function runPublishTickets(args, dependencies = {}) {
  const values = parseArgs(args);
  const root = resolve(values.root ?? defaultRoot);
  const ledger = await validateTicketLedger(resolve(root, values.feature));
  if (ledger.status !== 'passed') throw new Error(`Invalid ticket ledger: ${ledger.p0.map(item => `${item.code}: ${item.message}`).join('; ')}`);
  const tickets = [];
  const byId = new Map(ledger.tickets.map(ticket => [ticket.id, ticket]));
  const visited = new Set();
  const visit = id => {
    if (visited.has(id)) return;
    const ticket = byId.get(id);
    ticket.blockers.forEach(visit);
    visited.add(id);
    tickets.push({ ...ticket, nn: ticket.id, file: `${values.feature}/${ticket.file}` });
  };
  ledger.tickets.forEach(ticket => visit(ticket.id));
  const done = new Set(tickets.filter(ticket => ticket.status === 'done').map(ticket => ticket.nn));
  const call = argv => (dependencies.execute ?? execute)('gh', argv, root, 30_000);
  const results = [];
  const published = new Map();
  const ids = new Map();
  const scratch = values['dry-run'] ? null : await mkdtemp(resolve(tmpdir(), 'publish-tickets-'));
  try {
    for (const ticket of tickets) {
      const key = `${values['key-prefix']}-${ticket.nn}`;
      const ready = ticket.status === 'ready-for-agent' || (ticket.status === 'pending-dependencies' && ticket.blockers.every(nn => done.has(nn)));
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
            summary.label ?? 'none',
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
          const issue = published.get(ticket.nn)[side];
          const endpoint = `repos/${issue.repository}/issues/${issue.number}/dependencies/blocked_by`;
          const pages = JSON.parse(call(['api', '--paginate', '--slurp', '--method', 'GET', endpoint + '?per_page=100']));
          if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page))) throw new Error('Could not confirm complete blocked_by pagination.');
          const existing = new Set(pages.flat().map(edge => edge.id));
          const desired = new Set(ticket.blockers.map(blocker => ids.get(`${blocker}/${side}`)));
          for (const id of existing) {
            if (!desired.has(id)) call(['api', '--method', 'DELETE', `${endpoint}/${id}`]);
          }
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
