// Generates a read-only worker brief from a validated repository ticket graph.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkout, fail, normalizedRepoPath, repoFile } from './agent-context-common.mjs';
import { validateTicketLedger } from './planning-ticket-ledger.mjs';

export async function ticketContext(root, input) {
  const file = await repoFile(root, input, '--ticket');
  if (dirname(file).split(/[\\/]/).at(-1) !== 'tickets') fail('--ticket must name a file in a feature tickets/ folder.');
  const feature = dirname(dirname(file));
  const ledger = await validateTicketLedger(feature);
  if (ledger.status !== 'passed') fail(`Invalid ticket ledger: ${ledger.p0.map(item => `${item.code}: ${item.message}`).join('; ')}`);
  const ticket = ledger.tickets.find(item => join(feature, item.file) === file);
  if (!ticket) fail(`Ticket is not in the validated ledger: ${input}`);
  const source = normalizedRepoPath(root, file);
  const featurePath = normalizedRepoPath(root, feature);
  const decisions = `${featurePath}/contracts/decisions.md`;
  await repoFile(root, decisions, 'authorization record');
  const current = await checkout(root);
  process.stdout.write(`# Ticket worker brief

Ticket: ${ticket.id}
Source: ${source}
Integration branch: ${current.branch ?? '(detached; coordinator must identify the integration branch)'}
Integration head: ${current.head}
Status: ${ticket.status}
Blocked by: ${ticket.blockers.join(', ') || 'None'}
Ready frontier: ${ledger.readyFrontier.join(', ') || '(empty)'}
Dependency ready: ${ledger.readyFrontier.includes(ticket.id) ? 'yes' : 'no'} (not implementation authorization)

## Read first

- ${source}
- ${featurePath}/spec.md (Implementation and Testing Decisions are binding)
- ${decisions} (confirm this ticket's release separately from readiness)
- context/code_standard.md and the tdd skill

## Assignment prerequisites

The coordinator supplies the exact owned paths, verification commands, reserved worktree, ticket branch, integration branch and approved base before dispatch. This source brief does not grant ownership or authorize work. Verify the source snapshot and passing factory dispatch check before consuming it.

## Worker contract

Use one fresh implementer for this ticket in its own reserved worktree through docs/agents/workspace.md. Confirm the recorded base before edits; report a mismatch for coordinator recovery. Use tdd at the spec's agreed seam. Build only the approved ticket; report gaps instead of changing acceptance criteria. Merge the integration branch tip before handoff. Report candidate SHA, each criterion's evidence and verification commands with exit codes. Leave integration acceptance to the independent merger under docs/agents/task-verification.md. Workers have no remote authority.

## Canonical ticket

${(await readFile(file, 'utf8')).trimEnd()}
`);
}
