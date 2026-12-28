import assert from 'node:assert/strict';
import test from 'node:test';
import { audit } from '../../scripts/ci/assurance-inventory.mjs';

const path = 'tests/e2e/price.browser.mjs';
const row = { path, job: 'core', ids: ['E01'] };
test('account for every tracked browser even if the runner misses it', () => {
  for (const entry of ['tests/new.browser.mjs', 'tests/browser-thread.ts', 'tests/new.browser.spec.js']) assert.throws(() => audit([row], [row], [path, entry]), /Unclassified/);
});
test('keep every baseline entry exactly once, preserving job, trigger and scenarios', () => {
  for (const candidate of [[], [row, row], [{ ...row, job: 'integration' }], [{ ...row, ids: [] }], [{ ...row, job: 'excluded', owner: 'ops', reason: 'manual' }]]) {
    assert.throws(() => audit(candidate, [row], [path]));
  }
  assert.throws(() => audit([row], [], []));
  const addition = { path: 'tests/new.browser.mjs', job: 'additional', ids: ['extra'], when: 'thread' };
  assert.throws(() => audit([row, { ...addition, when: '' }], [row], [path, addition.path]));
  assert.doesNotThrow(() => audit([row, addition], [row], [path, addition.path]));
});

import { collect } from '../../scripts/ci/assurance-collect.mjs';
import { applies, readPlan } from '../../scripts/ci/assurance-inventory.mjs';
const context = { head: 'a'.repeat(40), tree: 'b'.repeat(40), run: '191', attempt: '2', job: 'core' };
const result = { path, ids: ['E01'], status: 'passed', code: 0, elapsedMs: 5 };
const report = { ...context, results: [result] };
test('refuse stale, partial, duplicate or unsuccessful results', () => {
  const check = data => collect([row], context, data);
  assert.match(check(report), /E01/);
  for (const delta of [{ job: 'integration' }, { run: '192' }, { attempt: '1' }, { head: 'c'.repeat(40) }, { tree: 'd'.repeat(40) }, { results: [] }, { results: [result, result] }]) {
    assert.throws(() => check({ ...report, ...delta }));
  }
  for (const delta of [{ status: 'skipped' }, { code: 1 }, { ids: ['E02'] }, { path: 'other' }, { elapsedMs: -1 }]) assert.throws(() => check({ ...report, results: [{ ...result, ...delta }] }));
});
test('show justified exclusions, trigger intake and include thread coverage', () => {
  const { rows } = readPlan();
  assert.ok(rows.find(row => row.path.endsWith('thread-journey.browser.mjs') && applies(row, ['src/runtime/thread-chat.ts'])));
  assert.ok(rows.find(row => row.path.endsWith('studio-auto-repair.browser.mjs') && applies(row, ['src/runtime/issue-x.ts'])));
  assert.match(
    collect(
      rows.filter(r => r.job === 'excluded'),
      { ...context, job: 'additional' },
      { ...report, job: 'additional', results: [] },
    ),
    /Studio maintainers/,
  );
});
