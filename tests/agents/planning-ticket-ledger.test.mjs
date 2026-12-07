import { validateTicketLedger } from '../../scripts/agents/planning-ticket-ledger.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../../scripts/agents/planning-workflow.mjs', import.meta.url));
const sample = fileURLToPath(new URL('./fixtures/sdd-sample', import.meta.url));

function validate(directory) {
  const result = spawnSync(process.execPath, [cli, 'validate', '--dir', directory, '--json'], { encoding: 'utf8' });
  assert.equal(result.stderr, '');
  return { exit: result.status, ...JSON.parse(result.stdout) };
}

test('CLI validates the committed ticket sample and reports its ready frontier', () => {
  const result = validate(sample);
  assert.equal(result.exit, 0);
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.readyFrontier, ['01']);
  assert.deepEqual(
    result.tickets.map(ticket => ticket.id),
    ['01', '02'],
  );
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ticket-ledger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(sample, directory, { recursive: true });
  return directory;
}

async function replace(directory, file, before, after) {
  const path = join(directory, file);
  const content = await readFile(path, 'utf8');
  assert.ok(content.includes(before));
  await writeFile(path, content.replace(before, after));
}

function rejects(directory, code) {
  const result = validate(directory);
  assert.equal(result.exit, 1);
  assert.equal(result.status, 'failed');
  assert.ok(
    result.p0.some(issue => issue.code === code),
    JSON.stringify(result.p0),
  );
  assert.deepEqual(result.readyFrontier, []);
}

test('CLI requires the spec and every required spec section', async t => {
  for (const section of ['Problem Statement', 'Solution', 'User Stories', 'Implementation Decisions', 'Testing Decisions', 'Out of Scope', 'Further Notes']) {
    await t.test(section, async t => {
      const directory = await fixture(t);
      await replace(directory, 'spec.md', `## ${section}`, `## Removed ${section}`);
      rejects(directory, 'MISSING_SPEC_SECTION');
    });
  }
  await t.test('missing spec file', async t => {
    const directory = await fixture(t);
    await rm(join(directory, 'spec.md'));
    rejects(directory, 'MISSING_SPEC');
  });
});

test('CLI rejects missing, duplicate and malformed ticket numbers', async t => {
  await t.test('empty ledger', async t => {
    const directory = await fixture(t);
    await rm(join(directory, 'tickets/01-save-check-command.md'));
    await rm(join(directory, 'tickets/02-list-check-commands.md'));
    rejects(directory, 'MISSING_TICKETS');
  });
  await t.test('gap in numbering', async t => {
    const directory = await fixture(t);
    await rm(join(directory, 'tickets/01-save-check-command.md'));
    rejects(directory, 'NONSEQUENTIAL_TICKET_ID');
  });
  await t.test('duplicate number', async t => {
    const directory = await fixture(t);
    await cp(join(directory, 'tickets/01-save-check-command.md'), join(directory, 'tickets/01-duplicate.md'));
    rejects(directory, 'DUPLICATE_TICKET_ID');
  });
  await t.test('malformed filename', async t => {
    const directory = await fixture(t);
    await rename(join(directory, 'tickets/01-save-check-command.md'), join(directory, 'tickets/unnumbered.md'));
    rejects(directory, 'INVALID_TICKET_FILENAME');
  });
});

test('CLI rejects unknown and cyclic blocking edges', async t => {
  await t.test('unknown blocker', async t => {
    const directory = await fixture(t);
    await replace(directory, 'tickets/02-list-check-commands.md', '**Blocked by:** 01', '**Blocked by:** 99');
    rejects(directory, 'UNKNOWN_BLOCKER');
  });
  await t.test('cycle across tickets', async t => {
    const directory = await fixture(t);
    await replace(directory, 'tickets/01-save-check-command.md', '**Blocked by:** None (can start immediately)', '**Blocked by:** 02');
    rejects(directory, 'DEPENDENCY_CYCLE');
  });
  await t.test('self cycle', async t => {
    const directory = await fixture(t);
    await replace(directory, 'tickets/02-list-check-commands.md', '**Blocked by:** 01', '**Blocked by:** 02');
    rejects(directory, 'DEPENDENCY_CYCLE');
  });
  await t.test('missing or malformed blockers cannot silently become roots', async t => {
    for (const replacement of ['', '**Blocked by:**', '**Blocked by:** banana', '**Blocked by:** 01, typo']) {
      const directory = await fixture(t);
      await replace(directory, 'tickets/02-list-check-commands.md', '**Blocked by:** 01', replacement);
      rejects(directory, 'MALFORMED_BLOCKERS');
    }
  });
});

test('CLI rejects invalid or missing statuses and premature readiness', async t => {
  for (const status of ['unknown', '']) {
    await t.test(`invalid status: ${status || 'missing'}`, async t => {
      const directory = await fixture(t);
      await replace(directory, 'tickets/01-save-check-command.md', '**Status:** ready-for-agent', status ? `**Status:** ${status}` : '');
      rejects(directory, 'INVALID_TICKET_STATUS');
    });
  }
  await t.test('ready ticket with unfinished blocker', async t => {
    const directory = await fixture(t);
    await replace(directory, 'tickets/02-list-check-commands.md', 'pending-dependencies', 'ready-for-agent');
    rejects(directory, 'PREMATURE_READY');
  });
});

test('CLI computes the frontier after blockers finish and excludes started and done tickets', async t => {
  const directory = await fixture(t);
  await replace(directory, 'tickets/01-save-check-command.md', 'ready-for-agent', 'done');
  let result = validate(directory);
  assert.equal(result.exit, 0);
  assert.deepEqual(result.readyFrontier, ['02']);
  await replace(directory, 'tickets/02-list-check-commands.md', 'pending-dependencies', 'in-progress');
  result = validate(directory);
  assert.equal(result.exit, 0);
  assert.deepEqual(result.readyFrontier, []);
  await replace(directory, 'tickets/02-list-check-commands.md', 'in-progress', 'ready-for-agent');
  result = validate(directory);
  assert.equal(result.exit, 0);
  assert.deepEqual(result.readyFrontier, ['02']);
});

test('CLI selects tickets over a coexisting tasks.md and validates the real feature', async t => {
  const directory = await fixture(t);
  await writeFile(join(directory, 'tasks.md'), 'Malformed legacy ledger');
  assert.equal(validate(directory).exit, 0);
  const result = validate(fileURLToPath(new URL('../../specs/010-sdd-skill-workflow', import.meta.url)));
  assert.equal(result.exit, 0);
  assert.equal(result.tickets.length, 6);
});

test('missing tickets folder reports MISSING_TICKETS and an empty frontier', async t => {
  const directory = await fixture(t);
  await rm(join(directory, 'tickets'), { recursive: true });
  const result = await validateTicketLedger(directory);
  assert.equal(result.status, 'failed');
  assert.ok(result.p0.some(issue => issue.code === 'MISSING_TICKETS'));
  assert.deepEqual(result.readyFrontier, []);
});
