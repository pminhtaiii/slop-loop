import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inventory, select } from './journeys.mjs';
import { execute } from './run.mjs';

test('every approved journey has runnable browser evidence, unknown selections refuse', () => {
  const full = select([]);
  assert.equal(full.length, inventory.length);
  for (let i = 1; i <= 35; i++) {
    const id = 'E' + String(i).padStart(2, '0');
    assert.ok(
      select(['--focus', id]).some(row => row.path.endsWith('.browser.mjs')),
      id,
    );
  }
  assert.deepEqual(
    select(['--tier', 'smoke']).map(r => r.path),
    ['tests/e2e/pricing.browser.mjs'],
  );
  assert.throws(() => select(['--focus', 'E99']));
  assert.throws(() => select(['--tier', 'typo']));
  assert.throws(() =>
    select(
      [],
      inventory.filter(r => !r.ids.includes('E35')),
    ),
  );
  assert.throws(() =>
    select(
      [],
      inventory.map((r, i) => (i ? r : { ...r, path: 'tests/e2e/not-found.browser.mjs' })),
    ),
  );
  assert.throws(() =>
    select(
      [],
      inventory.map((r, i) => (i ? r : { ...r, anchor: 'removed named assertion' })),
    ),
  );
});
test('exit failures and deadlines are reported without exposing subprocess output', () => {
  const result = execute(['-e', 'console.error("credential");process.exitCode=7'], 10000);
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 7);
  assert.doesNotMatch(JSON.stringify(result), /credential/);
  assert.equal(execute(['-e', 'setTimeout(()=>{},5000)'], 50).status, 'timeout');
  assert.equal(execute(['-e', 'process.exit(0)'], 10000).status, 'passed');
});
