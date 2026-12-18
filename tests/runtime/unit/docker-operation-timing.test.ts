import test from 'node:test';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { inDockerCheck, timeDocker, reconcileDockerTime } from '../../../src/foundation/docker-operation-timing.ts';

test('six checks reconcile nested operations, waits and gaps without recording inputs', async () => {
  const events: unknown[] = [];
  const sink = (event: unknown) => {
    events.push(event);
  };
  const stream = channel('slop-loop.docker.operation');
  stream.subscribe(sink);
  try {
    for (const phase of ['baseline', 'verify'] as const)
      for (const check of [1, 2, 3]) {
        await inDockerCheck(phase, check, () =>
          timeDocker('snapshot', () => timeDocker('helper', async () => ({ timedOut: check === 2, truncated: check !== 1, exitCode: 0, stdout: '/private/secret' }))),
        );
      }
    await assert.rejects(
      inDockerCheck('verify', 3, () =>
        timeDocker('validation', async () => {
          throw Error('/private/secret');
        }),
      ),
    );
  } finally {
    stream.unsubscribe(sink);
  }
  assert.equal(events.length, 13);
  assert.equal(events.filter(e => e && typeof e === 'object' && 'outcome' in e && e.outcome === 'failure').length, 5);
  assert.doesNotMatch(JSON.stringify(events), /private|secret/);
  assert.equal(events.filter(e => e && typeof e === 'object' && 'outcome' in e && e.outcome === 'timeout').length, 4);
  assert.match(JSON.stringify(events.at(-1)), /failure/);
  assert.deepEqual(
    reconcileDockerTime(
      0,
      100,
      [
        { startMs: 10, durationMs: 40 },
        { startMs: 15, durationMs: 20 },
        { startMs: 40, durationMs: 20 },
      ],
      [{ startMs: 60, durationMs: 10 }],
      [{ startMs: 70, durationMs: 20 }],
    ),
    { dockerMs: 50, approvalMs: 10, modelMs: 20, unmeasuredMs: 20 },
  );
});
