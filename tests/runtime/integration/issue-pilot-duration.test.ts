import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createIssuePilot } from '../../../src/runtime/issue-pilot.ts';
import { createPilot } from '../../../src/runtime/issue-pilot-live.ts';
import { issueFixture } from './issue-pilot-fixture.ts';
import { free, reply, setup } from './issue-replay-fixture.ts';

test('an explicit twenty-minute Docker operation remains bounded by the live pilot window', async t => {
  const f = issueFixture();
  t.after(f.close);
  const pilot = createPilot({
    ...setup(f, async () => reply('repair')),
    source: { ...f.config, operationTimeoutMs: 1_200_000 },
    authorization: { ...free, maxMs: 50 },
  });
  t.after(pilot.close);
  assert.doesNotThrow(() => createIssuePilot(pilot.issues));
  assert.doesNotThrow(() => createIssuePilot(pilot.fresh()));
  assert.throws(() => createIssuePilot({ ...pilot.issues, operationTimeoutMs: 1_200_001 }), /INVALID_OPERATION_TIMEOUT/);

  const read = (signal: AbortSignal) => pilot.issues.mcp({ project: f.config.project, issue_number: 42, method: 'get', page: 1 }, signal);
  await assert.rejects(read(AbortSignal.abort()), { name: 'AbortError' });
  await delay(60);
  await assert.rejects(read(new AbortController().signal), /pilot deadline/);
  assert.equal(f.calls.length, 0);
});
