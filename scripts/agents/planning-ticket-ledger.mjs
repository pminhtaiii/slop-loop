// Validates repository-file SDD specs and ticket graphs without changing status.
// readyFrontier contains unstarted ticket IDs whose blockers are done; invalid input returns an empty frontier.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { statSync } from 'node:fs';

export const TICKET_STATUSES = ['ready-for-agent', 'pending-dependencies', 'in-progress', 'done'];

const requiredSections = ['Problem Statement', 'Solution', 'User Stories', 'Implementation Decisions', 'Testing Decisions', 'Out of Scope', 'Further Notes'];

export async function validateTicketLedger(directory) {
  const p0 = [];
  const specPath = join(directory, 'spec.md');
  if (!statSync(specPath, { throwIfNoEntry: false })?.isFile()) {
    p0.push({ code: 'MISSING_SPEC', message: 'spec.md is missing from feature directory', file: 'spec.md' });
  } else {
    const spec = await readFile(specPath, 'utf8');
    const headings = [...spec.matchAll(/^##\s+([^\r\n]+?)\s*$/gm)].map(match => match[1]);
    for (const section of requiredSections) {
      if (!headings.includes(section)) p0.push({ code: 'MISSING_SPEC_SECTION', message: `spec.md requires section: ${section}`, file: 'spec.md' });
    }
  }
  const tickets = [];
  const seen = new Set();
  const ticketDirectory = join(directory, 'tickets');
  const entries = statSync(ticketDirectory, { throwIfNoEntry: false })?.isDirectory() ? await readdir(ticketDirectory, { withFileTypes: true }) : [];
  for (const entry of entries.filter(entry => entry.isFile() && entry.name.endsWith('.md')).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = `tickets/${entry.name}`;
    const id = entry.name.match(/^(\d{2,})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/)?.[1];
    if (!id || !Number.isSafeInteger(Number(id)) || Number(id) < 1) {
      p0.push({ code: 'INVALID_TICKET_FILENAME', message: 'Expected NN-slug.md with a positive ticket number', file });
      continue;
    }
    if (seen.has(Number(id))) p0.push({ code: 'DUPLICATE_TICKET_ID', message: `Ticket ${id} is declared more than once`, file });
    seen.add(Number(id));
    const content = await readFile(join(directory, 'tickets', entry.name), 'utf8');
    const status = content.match(/^\*\*Status:\*\*\s*([^\r\n]*)/m)?.[1].trim();
    if (!TICKET_STATUSES.includes(status)) {
      p0.push({ code: 'INVALID_TICKET_STATUS', message: `Ticket ${id} requires one allowed Status`, file });
    }
    const blockedBy = content.match(/^\*\*Blocked by:\*\*\s*([^\r\n]*)/m)?.[1].trim();
    let blockers = [];
    if (/^None(?:\s+\([^\r\n]*\))?\.?$/i.test(blockedBy ?? '')) {
      blockers = [];
    } else if (/^\d{2,}(?:\s*,\s*\d{2,})*$/.test(blockedBy ?? '')) {
      blockers = blockedBy.split(/\s*,\s*/);
    } else {
      p0.push({ code: 'MALFORMED_BLOCKERS', message: `Ticket ${id} requires Blocked by: None or comma-separated ticket numbers`, file });
    }
    tickets.push({ id, file, status, blockers, title: content.match(/^# \d+: ([^\r\n]+)\r?$/m)?.[1]?.trim() ?? id, body: content });
  }
  tickets.sort((a, b) => Number(a.id) - Number(b.id));
  if (!tickets.length) p0.push({ code: 'MISSING_TICKETS', message: 'Feature requires at least one ticket', file: 'tickets/' });
  [...seen]
    .sort((a, b) => a - b)
    .forEach((number, index) => {
      if (number !== index + 1) p0.push({ code: 'NONSEQUENTIAL_TICKET_ID', message: `Expected ticket ${index + 1} but found ${number}`, file: 'tickets/' });
    });
  const byId = new Map(tickets.map(ticket => [ticket.id, ticket]));
  for (const ticket of tickets) {
    for (const blocker of ticket.blockers) {
      if (!byId.has(blocker)) p0.push({ code: 'UNKNOWN_BLOCKER', message: `Ticket ${ticket.id} names unknown blocker ${blocker}`, file: ticket.file });
    }
    if (ticket.status === 'ready-for-agent' && ticket.blockers.some(id => byId.get(id)?.status !== 'done')) {
      p0.push({ code: 'PREMATURE_READY', message: `Ticket ${ticket.id} is ready-for-agent before all blockers are done`, file: ticket.file });
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = id => {
    if (visiting.has(id)) {
      p0.push({ code: 'DEPENDENCY_CYCLE', message: `Blocking cycle includes ticket ${id}`, file: byId.get(id).file });
      return;
    }
    if (visited.has(id) || !byId.has(id)) return;
    visiting.add(id);
    for (const blocker of byId.get(id).blockers) visit(blocker);
    visiting.delete(id);
    visited.add(id);
  };
  for (const ticket of tickets) visit(ticket.id);
  const readyFrontier = tickets.filter(ticket => TICKET_STATUSES.slice(0, 2).includes(ticket.status) && ticket.blockers.every(id => byId.get(id)?.status === 'done')).map(ticket => ticket.id);
  return { action: 'validate', status: p0.length ? 'failed' : 'passed', p0, p1: [], p2: [], tickets, readyFrontier: p0.length ? [] : readyFrontier };
}
