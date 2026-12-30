import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkpointPublication } from '../../scripts/agents/session-checkpoint.mjs';
import { repository } from '../../scripts/agents/agent-store.mjs';
import { sessionStatus } from '../../scripts/agents/session-status.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('offline recovery rechecks current assignment, candidate, receipts and CI without chat', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'checkpoint-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = (exe, args) => execFileSync(exe, args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
  const git = (...args) => run('git', args);
  const cli = (name, ...args) => run(process.execPath, [fileURLToPath(new URL('../../scripts/agents/' + name + '.mjs', import.meta.url)), ...args, '--root', root]);
  const ids = ['--owner', 'coord', '--task', 'batch'];
  const update = (...args) => cli('active-task', 'update', ...ids, ...args);
  const path = p => join(root, p);
  const write = (p, value) => writeFile(path(p), typeof value === 'string' ? value : JSON.stringify(value));
  const registry = '.agent-work/state/active-tasks.json';
  const load = async () => JSON.parse(await readFile(path(registry)));
  const branch = 'feat/tooling-status';
  const session = '2026-12-30/checkpoint';
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  await mkdir(path('context'));
  await mkdir(path('.agent-work/pr-workflow'), { recursive: true });
  await write('.gitignore', '.agent-work/\n');
  await write('context/active_task.md', '# Navigation\n');
  await write('AGENTS.md', 'Instructions');
  await write('context/workflow.md', 'Rules');
  git('add', '.');
  git('commit', '-qm', 'initial');
  const head = git('rev-parse', 'HEAD');
  const repo = await repository(root);
  const report = async () => {
    const entries = await load();
    return sessionStatus(repo, entries[0], entries);
  };
  const record = { schemaVersion: 1, branch, head, publishedHead: head, status: 'PUBLISHED', pr: 9 };
  await checkpointPublication(repo, record);
  await write('.agent-work/snapshot.json', { schemaVersion: 1, root, branch, head, files: [{ path: 'AGENTS.md', sha256: sha('Instructions') }] });
  cli(
    'active-task',
    'start',
    ...ids,
    '--session',
    session,
    '--summary',
    'objective-private',
    '--next',
    'worker-private',
    '--selection',
    '01,02',
    '--approval',
    'context/workflow.md',
    '--snapshot',
    '.agent-work/snapshot.json',
  );
  const initial = await report();
  assert.equal(initial.offline, true);
  assert.equal(initial.snapshot, 'current');
  assert.equal(initial.nextAction, 'continue-selection');
  assert.equal(initial.liveness, 'unknown');
  assert.equal(initial.candidate.dirty, false);
  assert.doesNotMatch(JSON.stringify(initial), /private/);
  const original = await readFile(path(registry), 'utf8');
  await write('.agent-work/state/.agent-interrupted.tmp', '{');
  const compact = cli('agent-context', 'status', ...ids);
  assert.equal(JSON.parse(cli('agent-context', 'resume', ...ids, '--json')).nextAction, initial.nextAction);
  assert.equal(await readFile(path(registry), 'utf8'), original);
  const previous = cli('active-task', 'list', ...ids) + cli('agent-context', 'resume') + JSON.stringify(record);
  assert.ok(compact.length < previous.length);
  t.diagnostic('Compact 1 call ' + compact.length + ' chars, list + resume + offline PR fixture ' + previous.length + ' chars');
  await write('AGENTS.md', 'Changed');
  const changed = await report();
  assert.equal(changed.candidate.dirty, true);
  assert.deepEqual(changed.drift.sort(), ['dirty', 'instructions', 'snapshot']);
  await write('AGENTS.md', 'Instructions');
  await assert.rejects(async () => update('--integrated', '01'), /merger evidence/);
  update('--status', 'blocked', '--next', 'resolve');
  assert.equal((await report()).nextAction, 'resolve-blocker');
  const saved = JSON.parse(cli('agent-context', 'resume', ...ids, '--json', '--guidance')).guidance;
  assert.equal(saved.next, 'resolve');
  assert.equal(saved.objective, 'objective-private');
  const extended = await load();
  extended.push({ role: 'worker', owner: 'later', task: 'later', session, status: 'active' });
  assert.ok((await sessionStatus(repo, extended[0], extended)).drift.includes('workers-changed'));
  update('--status', 'active');
  const merger = { owner: 'merger', task: 'verify', session, agentId: 'merger-agent' };
  cli('active-task', 'start', '--owner', merger.owner, '--task', merger.task, '--session', session, '--role', 'worker', '--summary', 'verify', '--next', 'check', '--owned-path', 'evidence.md');
  const source = { path: 'AGENTS.md', sha256: sha('Instructions') };
  const manifestPath = '.agent-work/manifest.json';
  const receiptPath = '.agent-work/receipt.json';
  const coordinator = { owner: 'coord', agentId: 'coordinator-agent' };
  const manifest = {
    schemaVersion: 1,
    head,
    coordinator,
    merger,
    implementers: [coordinator],
    sources: [source],
    inputs: [source],
    criteria: [{ id: 'all', source: source.path, expected: 'combined', allowedTiers: ['controlled'], requiredChecks: ['test'] }],
  };
  const manifestSha256 = sha(JSON.stringify(manifest));
  const receipt = {
    schemaVersion: 1,
    head,
    manifestSha256,
    criteria: [{ id: 'all', status: 'passed', tier: 'controlled', observed: 'combined', checks: [{ id: 'test', status: 'passed', command: 'test', exitCode: 0, artifacts: [source] }] }],
  };
  await write(manifestPath, manifest);
  await write(receiptPath, receipt);
  record.verification = { schemaVersion: 1, head, manifestPath, receiptPath, manifestSha256, receiptSha256: sha(JSON.stringify(receipt)) };
  const pr = '.agent-work/pr-workflow/tooling-status.json';
  await write(pr, record);
  await checkpointPublication(repo, record);
  assert.equal((await report()).event, 'publication');
  update('--integrated', '01,02');
  assert.equal((await report()).nextAction, 'review');
  update('--event', 'reviewing');
  assert.equal((await report()).nextAction, 'recover-review');
  const reportHashes = [source, { path: 'context/workflow.md', sha256: sha('Rules') }];
  record.codeReview = { head, reportHashes };
  record.status = 'WAITING_CI';
  record.observation = { status: 'WAITING_CI' };
  await write(pr, record);
  assert.equal((await report()).nextAction, 'wait-ci');
  record.status = record.observation.status = 'READY_FOR_HUMAN';
  await write(pr, record);
  assert.equal((await report()).human, 'pending');
  const rows = await load();
  rows[1].status = 'blocked';
  rows.push({ ...rows[0], owner: 'other' });
  await write(registry, rows);
  assert.deepEqual((await report()).drift, ['conflicting-assignment', 'workers-changed']);
  git('commit', '--allow-empty', '-qm', 'correction');
  const stale = await report();
  assert.equal(stale.review, 'stale');
  assert.equal(stale.merger, 'stale');
  assert.equal(stale.ci, 'unknown');
  assert.ok(stale.drift.includes('head'));
});
