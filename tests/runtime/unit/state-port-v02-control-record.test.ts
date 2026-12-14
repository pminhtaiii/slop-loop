/**
 * The durable control head is authoritative: only a missing file falls back to the seed. A present
 * but malformed control record must fail closed, never be read as runnable.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DurableStore } from '../../../src/persistence/store.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { DEFAULT_CONTROL } from '../../../src/persistence/adapters/state-port-test-support.ts';

const taskId = 'task-control';

async function openState(baseDir: string): Promise<StatePortStore> {
  const store = new DurableStore(baseDir);
  await store.init();
  return new StatePortStore(store);
}

async function withState(control: unknown, assertBody: (state: StatePortStore) => Promise<void>): Promise<void> {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-control-'));
  try {
    const state = await openState(baseDir);
    await state.writeJson(state.statePath(taskId, 'control.json'), control);
    await assertBody(state);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
}

test('durable control record: a missing file still returns the fallback seed', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-control-missing-'));
  try {
    const state = await openState(baseDir);
    assert.deepEqual(await state.readControl(taskId, DEFAULT_CONTROL), DEFAULT_CONTROL);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable control record: a null root is refused instead of silently seeding runnable', async () => {
  await withState(null, async state => {
    await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record/);
  });
});

test('durable control record: an array root is refused', async () => {
  await withState([], async state => {
    await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record/);
  });
});

test('durable control record: a scalar root is refused', async () => {
  await withState('runnable', async state => {
    await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record/);
  });
});

test('durable control record: an invalid mode is refused', async () => {
  await withState({ ...DEFAULT_CONTROL, mode: 'bogus' }, async state => {
    await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record: invalid mode/);
  });
});

test('durable control record: runnable mode retaining a hold is refused', async () => {
  await withState({ ...DEFAULT_CONTROL, holdRef: 'hold-1' }, async state => {
    await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record: runnable mode cannot retain a hold/);
  });
});

test('durable control record: a missing activeClaimId is refused', async () => {
  const missingClaimId: Record<string, unknown> = { ...DEFAULT_CONTROL };
  delete missingClaimId['activeClaimId'];
  await withState(missingClaimId, async state => {
    await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record: activeClaimId must be a safe id or null/);
  });
});

test('durable control record: a non-string activeClaimId is refused', async () => {
  await withState({ ...DEFAULT_CONTROL, activeClaimId: 42 }, async state => {
    await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record: activeClaimId must be a safe id or null/);
  });
});

test('durable control record: a valid paused hold is read back unchanged', async () => {
  const held = { ...DEFAULT_CONTROL, mode: 'paused' as const, holdRef: 'hold-1' };
  await withState(held, async state => {
    assert.deepEqual(await state.readControl(taskId, DEFAULT_CONTROL), held);
  });
});

for (const [field, values] of Object.entries({
  holdEventDigest: [undefined, 42, {}, 'invalid-digest'],
  activeAuthorityRef: [undefined, 42, [], {}, { policyId: 'policy' }],
})) {
  for (const value of values) {
    test(`control head refuses malformed ${field}: ${JSON.stringify(value)}`, async () => {
      await withState({ ...DEFAULT_CONTROL, [field]: value }, async state => {
        assert.equal(state.readControlHead(taskId), null);
        await assert.rejects(state.readControl(taskId, DEFAULT_CONTROL), /Corrupted UC-03 control record/);
      });
    });
  }
}

test('control head accepts nullable fields and valid authority and digest values', async () => {
  for (const control of [
    DEFAULT_CONTROL,
    {
      ...DEFAULT_CONTROL,
      mode: 'paused',
      holdRef: 'hold-valid',
      holdEventDigest: `sha256:${'a'.repeat(64)}`,
      activeAuthorityRef: { policyId: 'policy', policyVersion: '1', configId: 'config', configVersion: '1', issuerKeyRef: 'issuer', decisionAuthorityGeneration: 1 },
    },
  ]) {
    await withState(control, async state => {
      assert.deepEqual(state.readControlHead(taskId), control);
    });
  }
});
