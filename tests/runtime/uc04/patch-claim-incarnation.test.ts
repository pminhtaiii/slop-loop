import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { createTestAdmissionTaskStateV02, createTestExecutorIdentityV02, createTestRepositoryAdmissionContextV02 } from '../support/uc03/state-fixtures.ts';

const context = createTestRepositoryAdmissionContextV02();
const actor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });

function openPort(root: string): DurableStatePortV02 {
  return new DurableStatePortV02({
    store: new DurableStore(root),
    taskId: context.taskId,
    initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
  });
}

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'uc04-patch-claim-'));
  const port = openPort(root);
  await port.store.init();
  await port.transition(createTestAdmissionTaskStateV02(context), 0);
  const claim = await port.claim(context);
  assert.ok(claim.claimId);
  return { root, port, claim };
}

async function observe(port: DurableStatePortV02) {
  return { task: await port.loadTask(context.taskId), journal: port.getJournalSnapshot(context.taskId) };
}

function cleanup(root: string): void {
  const target = resolve(root);
  const within = relative(resolve(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':') && target.includes('uc04-patch-claim-'));
  rmSync(target, { recursive: true, force: true });
}

if (process.argv.includes('--claim-child')) {
  const root = process.argv.at(-1);
  assert.ok(root);
  const port = openPort(root);
  const claim = await port.claim(context);
  const attempt = await port.beginAttempt(claim.claimId, actor);
  process.stdout.write(JSON.stringify({ pid: process.pid, claim, attempt }));
} else {
  test('a second durable port in the issuing process consumes an exact patch claim once', async () => {
    const { root, port, claim } = await fixture();
    try {
      const next = openPort(root);
      assert.deepEqual(await next.claim(context), claim);
      const attempt = await next.beginAttempt(claim.claimId, actor);
      assert.ok(attempt.attemptId);
      assert.equal(attempt.claimId, claim.claimId);
      const after = await observe(port);
      assert.equal((await port.beginAttempt(claim.claimId, actor)).attemptId, '');
      assert.deepEqual(await observe(next), after, 'duplicate begin cannot consume another allowance or create an attempt');
    } finally {
      cleanup(root);
    }
  });

  test('a fresh process replays the same claim receipt but cannot launch its patch', async () => {
    const { root, port, claim } = await fixture();
    try {
      const before = await observe(port);
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--claim-child', root], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      assert.equal(child.error, undefined);
      assert.equal(child.status, 0, child.stderr);
      const result = JSON.parse(child.stdout) as { pid: number; claim: unknown; attempt: { attemptId: string } };
      assert.notEqual(result.pid, process.pid);
      assert.deepEqual(result.claim, claim, 'reconstruction preserves canonical idempotent claim receipts');
      assert.equal(result.attempt.attemptId, '', 'a retained receipt does not authorize a new process to launch the patch');
      assert.deepEqual(await observe(port), before, 'refusal preserves task, control, claims, attempts and all budget ledgers');
    } finally {
      cleanup(root);
    }
  });

  for (const variant of ['legacy', 'foreign', 'malformed'] as const) {
    test(`${variant} patch issuer identity grants no attempt or budget mutation`, async () => {
      const { root, port, claim } = await fixture();
      try {
        const path = port.store.getClaimPath(context.taskId, claim.claimId);
        const record = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        if (variant === 'legacy') delete record['patchClaimIncarnation'];
        else record['patchClaimIncarnation'] = variant === 'foreign' ? '00000000-0000-4000-8000-000000000000' : null;
        writeFileSync(path, JSON.stringify(record), 'utf8');
        const stored = readFileSync(path, 'utf8');
        const before = await observe(port);
        const next = openPort(root);
        if (variant === 'malformed') {
          await assert.rejects(next.claim(context), /invalid patchClaimIncarnation/u);
          await assert.rejects(next.beginAttempt(claim.claimId, actor), /invalid patchClaimIncarnation/u);
        } else {
          assert.deepEqual(await next.claim(context), claim, 'legacy and foreign receipts remain available for idempotent recovery');
          assert.equal((await next.beginAttempt(claim.claimId, actor)).attemptId, '');
        }
        assert.deepEqual(await observe(port), before);
        assert.equal(readFileSync(path, 'utf8'), stored, 'refusal never rewrites ownership on a retained claim');
      } finally {
        cleanup(root);
      }
    });
  }
}
