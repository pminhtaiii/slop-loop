import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reviewAction, updateSelection, sourceState } from '../../scripts/agents/session-review.mjs';

test('selected 01 and 02 in a larger feature trigger one integrated review and survive correction', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'selection-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'decisions.md'), '01,02 released. 03 gated.');
  const entry = { role: 'coordinator', checkout: root, status: 'active', updatedAt: new Date().toISOString() };
  const candidate = { head: 'a'.repeat(40), dirty: false };
  const receipts = { merger: 'verified', mergerHash: 'pin' };
  const action = () => reviewAction(entry.reviewScope, candidate, receipts);
  const update = values => updateSelection(root, entry, values, candidate, { ...receipts, nextAction: entry.reviewScope && action() });
  await update({ selection: '01,02', approval: 'decisions.md' });
  await assert.rejects(update({ integrated: '03' }), /approved selection/);
  entry.status = 'blocked';
  await assert.rejects(update({ integrated: '01' }), /active work/);
  entry.status = 'active';
  await update({ integrated: '01' });
  assert.equal(action(), 'continue-selection');
  await assert.rejects(update({ event: 'reviewing' }), /Cannot claim/);
  await assert.rejects(update({ integrated: '02' }), /cumulative/);
  await update({ integrated: '01,02' });
  assert.equal(action(), 'review');
  await update({ event: 'reviewing' });
  entry.reviewScope = JSON.parse(JSON.stringify(entry.reviewScope));
  assert.equal(action(), 'recover-review');
  await assert.rejects(update({ event: 'reviewing' }), /Cannot claim/);
  receipts.review = 'verified';
  receipts.reviewId = 'first';
  assert.equal(action(), 'check-publication');
  await update({ selection: '01', approval: 'decisions.md' });
  await update({ integrated: '01' });
  assert.equal(action(), 'review');
  await update({ event: 'reviewing' });
  assert.equal(action(), 'recover-review');
  await update({ selection: '01,02', approval: 'decisions.md' });
  await update({ integrated: '01,02' });
  assert.equal(action(), 'review');
  await update({ event: 'reviewing' });
  assert.equal(action(), 'recover-review');
  await update({ selection: '02,01', approval: 'decisions.md' });
  assert.equal(action(), 'recover-review');
  receipts.reviewId = 'expanded';
  assert.equal(action(), 'check-publication');
  candidate.head = 'b'.repeat(40);
  receipts.review = 'stale';
  receipts.merger = 'stale';
  assert.equal(action(), 'reverify-integration');
  await assert.rejects(update({ integrated: '01,02' }), /merger evidence/);
  receipts.merger = 'verified';
  receipts.mergerHash = 'new';
  await update({ integrated: '01,02' });
  assert.equal(action(), 'review');
  await assert.rejects(update({ selection: '01' }), /approval/);
  await update({ selection: '01', approval: 'decisions.md' });
  assert.deepEqual(
    entry.reviewScope.history.map(d => d.selected),
    [['01', '02'], ['01'], ['01', '02'], ['01']],
  );
  await update({ integrated: '01' });
  await update({ event: 'opt-out', approval: 'decisions.md' });
  assert.equal(action(), 'confirm-opt-out');
  await writeFile(join(root, 'decisions.md'), 'changed');
  assert.equal(await sourceState(root, entry.reviewScope.approval), 'stale');
});

import { rosterDigest } from '../../scripts/agents/session-checkpoint.mjs';

test('new workers and changes beyond the visible roster invalidate recovery', () => {
  const rows = Array.from({ length: 65 }, (_, i) => ['owner' + i, 'task', 'active']);
  const pin = rosterDigest(rows);
  assert.equal(rosterDigest([...rows].reverse()), pin);
  assert.notEqual(rosterDigest([...rows, ['new', 'task', 'active']]), pin);
  rows[64][2] = 'blocked';
  assert.notEqual(rosterDigest(rows), pin);
});
