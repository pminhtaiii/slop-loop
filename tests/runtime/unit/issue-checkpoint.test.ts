import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openIssueCheckpoints } from '../../../src/runtime/issue-pilot-checkpoint.ts';

const proof = {
  operatorDigest: 'a'.repeat(64),
  issueId: '72',
  reportDigest: 'b'.repeat(64),
  revision: 'c'.repeat(64),
  taskId: 'repair-task',
  runId: 'repair-run',
  experimentId: 'repair-experiment',
  workspaceId: 'isolated-workspace',
  diffDigest: 'd'.repeat(64),
  workspaceDigest: 'e'.repeat(64),
  taskVersion: 14,
  controlVersion: 3,
  effectsDigest: 'f'.repeat(64),
};

test('only the same operator and unchanged owner state can reopen a post-application repair', t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'issue-checkpoint-')));
  const remove = () => rmSync(root, { recursive: true, force: true });
  const source = openIssueCheckpoints(root);
  assert.equal(source.pause(proof), true);
  source.close();
  const restored = openIssueCheckpoints(root);
  t.after(() => {
    restored.close();
    remove();
  });
  assert.equal(restored.pending({ ...proof, operatorDigest: '0'.repeat(64) }), false);
  assert.equal(restored.pending({ ...proof, workspaceDigest: '0'.repeat(64) }), false);
  assert.equal(restored.pending({ ...proof, taskVersion: proof.taskVersion + 1 }), false);
  assert.equal(restored.pending(proof), true);
  const peer = openIssueCheckpoints(root);
  try {
    assert.equal(peer.claim({ ...proof, effectsDigest: '0'.repeat(64) }), false);
    assert.equal(restored.claim(proof), true);
    assert.equal(peer.claim(proof), false);
    assert.equal(peer.pause(proof), false);
    assert.equal(peer.pending(proof), false);
  } finally {
    peer.close();
  }
});

import { DatabaseSync } from 'node:sqlite';

test('an older store stays untouched, a single delivery survives restart and corrupt facts refuse replay', () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'issue-checkpoint-')));
  try {
    assert.throws(() => openIssueCheckpoints(root, 'read'), /Missing/);
    const db = openIssueCheckpoints(root);
    const delivered = { ...proof, taskVersion: 19, effectsDigest: 'e'.repeat(64) };
    try {
      assert.ok(db.pause(proof, 'pending'));
      assert.equal(db.complete(proof, delivered, 'receipt'), false);
      assert.ok(db.claim(proof));
      assert.ok(db.complete(proof, delivered, 'receipt'));
      assert.equal(db.complete(proof, delivered, 'duplicate'), false);
    } finally {
      db.close();
    }
    const restored = openIssueCheckpoints(root, 'read');
    try {
      const row = restored.read(proof.reportDigest);
      assert.equal(row?.status, 'delivered');
      assert.equal(row?.facts, 'receipt');
      assert.ok(restored.matches(delivered, row.proof));
    } finally {
      restored.close();
    }
    const corrupt = new DatabaseSync(join(root, 'issue-checkpoints.sqlite'));
    try {
      corrupt.exec("UPDATE issue_checkpoint_v1 SET facts='tampered',status='paused'");
    } finally {
      corrupt.close();
    }
    const damaged = openIssueCheckpoints(root, 'update');
    try {
      assert.throws(() => damaged.read(proof.reportDigest), /Uncertain/);
      assert.equal(damaged.claim(delivered), false);
    } finally {
      damaged.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { createPilotBudget } from '../../../src/runtime/issue-pilot-budget.ts';
const budgetConfig = {
  released: true,
  rehearsed: true,
  credentials: true,
  models: true,
  docker: true,
  maxCalls: 1,
  maxMs: 60000,
  maxMicroUsd: 0,
  freeOnly: true,
  prices: { test: { input: 0, output: 0 } },
};
test('restarting a free-only repair never replenishes calls or accepts an unsettled charge', async () => {
  const budget = createPilotBudget(budgetConfig);
  const call = (b: typeof budget) => b.dispatch('test', { input: 2, output: 2 }, b.signal, async () => ({ value: 'ok', usage: { input: 1, output: 1 } }));
  await call(budget);
  const saved = budget.checkpoint();
  const fresh = createPilotBudget(budgetConfig);
  assert.throws(() => fresh.restore({ ...saved, unknown: true }));
  fresh.restore(saved);
  assert.equal(fresh.snapshot().calls, 1);
  assert.throws(() => fresh.restore(saved));
  await assert.rejects(call(fresh), /limit/);
});
