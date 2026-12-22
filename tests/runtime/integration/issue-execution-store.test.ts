import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkoutChecks, matchesRepairStore, matchesStore } from '../../../src/runtime/issue-pilot-checkout.ts';
import { issueFixture } from './issue-pilot-fixture.ts';

test('only the execution copy admits the pinned checkout checks and still requires all four original files', t => {
  const { source, config, close } = issueFixture();
  t.after(close);
  const check = () => matchesRepairStore(source, config.revision);
  assert.equal(check(), true);
  const tests = join(source, 'tests');
  mkdirSync(tests);
  assert.equal(check(), false);
  const path = join(tests, 'test_checkout.py');
  writeFileSync(path, checkoutChecks);
  assert.equal(check(), true);
  assert.equal(matchesStore(source, config.revision), false);
  appendFileSync(path, '\n');
  assert.equal(check(), false);
  writeFileSync(path, checkoutChecks);
  appendFileSync(join(source, 'orders.py'), '\n');
  assert.equal(check(), false);
});

test('extra files in the execution test directory invalidate the binding', t => {
  const { source, config, close } = issueFixture();
  t.after(close);
  const tests = join(source, 'tests');
  mkdirSync(tests);
  writeFileSync(join(tests, 'test_checkout.py'), checkoutChecks);
  writeFileSync(join(tests, 'conftest.py'), '');
  assert.equal(matchesRepairStore(source, config.revision), false);
});
