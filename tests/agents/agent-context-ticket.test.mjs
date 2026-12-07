import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { fixture, git, run } from './support/agent-context-fixture.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const feature = 'specs/sample';
const ticket = `${feature}/tickets/01-save-check-command.md`;

async function sample(t) {
  const current = await fixture(t);
  await cp(join(root, 'tests/agents/fixtures/sdd-sample'), join(current.root, feature), { recursive: true });
  // The fixture copies the historical helpers; include the ticket adapter and validator too.
  for (const name of ['agent-context-ticket.mjs', 'planning-ticket-ledger.mjs']) {
    const source = join(root, 'scripts/agents', name);
    await cp(source, join(current.root, 'scripts/agents', name));
  }
  return current;
}

test('sample dry run computes frontier and supplies worker and candidate-bound merger briefs', async t => {
  const current = await sample(t);
  const result = run(current, ['assignment', '--ticket', ticket]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Ready frontier: \["01"\]\n/);
  assert.match(result.stdout, /Ticket: 01\n/);
  assert.match(result.stdout, /tdd/);
  assert.match(result.stdout, /fresh implementer/);
  assert.match(result.stdout, /merge the integration branch tip/i);
  assert.match(result.stdout, /Blank names or commands fail/);
  assert.match(result.stdout, /specs\/sample\/contracts\/decisions.md/);
  assert.doesNotMatch(result.stdout, /Listing after a CLI restart/);
  assert.match(result.stdout, /coordinator.*owned paths/i);

  const output = join(current.root, 'merger.md');
  const merger = spawnSync(
    process.execPath,
    [join(root, 'scripts/agents/merger-brief.mjs'), '--checkout', current.root, '--base', 'HEAD', '--criteria', join(current.root, ticket), '--output', output],
    { encoding: 'utf8' },
  );
  assert.equal(merger.status, 0, merger.stderr);
  const brief = await readFile(output, 'utf8');
  assert.ok(brief.includes(git(current.root, ['rev-parse', 'HEAD'])));
  assert.match(brief, /Blank names or commands fail/);
  assert.match(brief, /do not change the criteria/);
  assert.equal(git(current.root, ['diff', '--', 'specs/feature/tasks.md']), '');
});

test('ticket source tracks sibling completion, rejects invalid graphs and preserves legacy task context', async t => {
  const current = await sample(t);
  const child = `${feature}/tickets/02-list-check-commands.md`;
  const blocked = run(current, ['task', '--ticket', child]);
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.match(blocked.stdout, /Dependency ready: no/);
  const first = join(current.root, ticket);
  const before = await readFile(first, 'utf8');
  await writeFile(first, before.replace('ready-for-agent', 'done'));
  const ready = run(current, ['task', '--ticket', child]);
  assert.equal(ready.status, 0, ready.stderr);
  assert.match(ready.stdout, /Ready frontier: \["02"\]\n/);
  assert.match(ready.stdout, /Dependency ready: yes/);
  assert.equal(await readFile(first, 'utf8'), before.replace('ready-for-agent', 'done'), 'context generation is read-only');
  await writeFile(first, before.replace('ready-for-agent', 'invented'));
  const invalid = run(current, ['assignment', '--ticket', child]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /INVALID_TICKET_STATUS/);
  assert.equal(invalid.stdout, '');
  for (const args of [
    ['task', '--ticket', '../escape.md'],
    ['assignment', '--ticket', ticket, '--uc', 'UC-03'],
    ['task', '--ticket', ticket, '--tasks', 'specs/feature/tasks.md', '--task', 'T002'],
  ])
    assert.equal(run(current, args).status, 1);
  const legacy = run(current, ['task', '--tasks', 'specs/feature/tasks.md', '--task', 'T017']);
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(legacy.stdout, /Task: T017/);
});

test('adapted skill exposes the repository execution contract and upstream pin', async () => {
  const skill = await readFile(join(root, '.agents/skills/implement-spec/SKILL.md'), 'utf8');
  for (const phrase of [
    'upstream-commit: 3e16bfae',
    'validateTicketLedger',
    'agent-context.mjs assignment --ticket',
    'merger-brief.mjs',
    'workspace.md',
    'tdd',
    'code-review',
    'publish --mode push-only',
    'paired-publication.md',
    'update-context.mjs',
  ]) {
    assert.ok(skill.includes(phrase), `Missing ${phrase}`);
  }
  const legacy = await readFile(join(root, '.agents/skills/build-spec/SKILL.md'), 'utf8');
  assert.match(legacy, /Legacy.*001.009/);
  assert.match(legacy, /\/implement-spec/);
});
