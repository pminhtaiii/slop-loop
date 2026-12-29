import assert from 'node:assert/strict';
import test from 'node:test';
import { summarize } from '../../scripts/agents/evidence-summary.mjs';

for (const [source, error] of Object.entries({ git: 'fatal', CI: 'missing', browser: 'failed', reviewer: 'stale' })) {
  test(source + ' output preserves blockers and resets at candidate changes', async () => {
    const lines = [...Array(250).fill('sensitive command output'), error + ' private detail'];
    const options = { candidate: 'A', exit: 1, evidence: 'check.log' };
    const report = await summarize(lines, options);
    assert.equal(report.blockers[error], 1);
    assert.equal(report.omittedLines, 250);
    assert.ok(JSON.stringify(report).length < lines.join('\n').length / 10);
    assert.doesNotMatch(JSON.stringify(report), /sensitive|private/);
    options.previous = report.digest;
    assert.equal((await summarize(lines, options)).changed, false);
    assert.equal((await summarize(lines, { ...options, candidate: 'B' })).changed, true);
  });
}

import { watchStep } from '../../scripts/agents/pr-workflow-status.mjs';

test('unchanged CI backs off, new head or new pending check resets', () => {
  const summary = { status: 'WAITING_CI', head: 'a', pendingChecks: ['build'] };
  let state;
  let elapsed = 0;
  let calls = 0;
  while (elapsed < 600_000) {
    state = watchStep(summary, state);
    elapsed += state.delay;
    calls++;
  }
  assert.equal(calls, 12);
  assert.equal(state.changed, false);
  assert.equal(watchStep({ ...summary, head: 'b' }, state).delay, 15_000);
  assert.equal(watchStep({ ...summary, pendingChecks: ['test'] }, state).changed, true);
});
