import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createQuestionRateLimiter, pacificDayKey } from '../../../src/runtime/question-rate-limiter.ts';

test('question-rate-limiter enforces RPM, TPM, PT-midnight RPD rollover, and durable counter without sleeping real wall clock', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'slop-rate-'));
  try {
    const storePath = join(dir, 'rpd.json');
    let clock = Date.UTC(2026, 11, 9, 12, 0, 0); // 2026-12-09 04:00 PT
    const sleeps: number[] = [];
    const limiter = createQuestionRateLimiter({
      maxRpm: 2,
      maxTpm: 1_000,
      maxRpd: 3,
      countTokensMaxRpm: 2,
      rpdStorePath: storePath,
      now: () => clock,
      async sleep(ms) {
        sleeps.push(ms);
        clock += ms;
      },
    });

    // :countTokens paces separately and never consumes generate RPD
    const ct1 = await limiter.acquireCountTokens(new AbortController().signal, clock + 120_000);
    const ct2 = await limiter.acquireCountTokens(new AbortController().signal, clock + 120_000);
    const ct3 = await limiter.acquireCountTokens(new AbortController().signal, clock + 120_000);
    assert.deepEqual(
      [ct1, ct2, ct3],
      [
        { ok: true, waitedMs: 0 },
        { ok: true, waitedMs: 0 },
        { ok: true, waitedMs: 60_001 },
      ],
    );
    assert.equal(limiter.snapshot().generateCallsToday, 0);

    // 2 generate calls fit inside 1 minute; 3rd waits past 60s RPM window
    const g1 = await limiter.acquireGenerate(400, new AbortController().signal, clock + 200_000);
    const g2 = await limiter.acquireGenerate(400, new AbortController().signal, clock + 200_000);
    assert.equal(g1.ok && g1.waitedMs === 0, true);
    assert.equal(g2.ok && g2.waitedMs === 0, true);
    const g3 = await limiter.acquireGenerate(300, new AbortController().signal, clock + 200_000);
    assert.equal(g3.ok, true);
    if (g3.ok) assert.ok(g3.waitedMs >= 60_000);

    // Durable store persisted 3 calls for PT day 2026-12-09
    const saved = JSON.parse(await readFile(storePath, 'utf8')) as { dayKey: string; generateCount: number };
    assert.equal(saved.dayKey, '2026-12-09');
    assert.equal(saved.generateCount, 3);

    // 4th call hits RPD cap (maxRpd = 3)
    const g4 = await limiter.acquireGenerate(100, new AbortController().signal, clock + 200_000);
    assert.deepEqual(g4, { ok: false, reasonCode: 'rate-limited' });
    assert.equal(limiter.snapshot().lastPauseReason, 'rpd-exhausted');

    // New limiter instance reads persisted RPD and refuses same PT day, then resets after midnight PT (UTC 08:00 next day in PST)
    const resumed = createQuestionRateLimiter({
      maxRpm: 12,
      maxTpm: 220_000,
      maxRpd: 3,
      rpdStorePath: storePath,
      now: () => clock,
    });
    assert.deepEqual(await resumed.acquireGenerate(100, new AbortController().signal, clock + 10_000), { ok: false, reasonCode: 'rate-limited' });

    clock = Date.UTC(2026, 11, 10, 8, 5, 0); // 2026-12-10 00:05 PT
    assert.equal(pacificDayKey(clock), '2026-12-10');
    const nextDay = await resumed.acquireGenerate(100, new AbortController().signal, clock + 10_000);
    assert.deepEqual(nextDay, { ok: true, waitedMs: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('question-rate-limiter stops immediately on 429, cancellation, or deadline overflow without sleeping past deadline', async () => {
  let clock = Date.UTC(2026, 11, 9, 15, 0, 0);
  const limiter = createQuestionRateLimiter({
    maxRpm: 1,
    maxTpm: 500,
    maxRpd: 10,
    now: () => clock,
    async sleep(ms) {
      clock += ms;
    },
  });
  const first = await limiter.acquireGenerate(450, new AbortController().signal, clock + 120_000);
  assert.deepEqual(first, { ok: true, waitedMs: 0 });
  // Tight deadline cannot accommodate 60s RPM wait -> returns elapsed-deadline immediately
  const tight = await limiter.acquireGenerate(100, new AbortController().signal, clock + 5_000);
  assert.deepEqual(tight, { ok: false, reasonCode: 'elapsed-deadline' });

  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await limiter.acquireGenerate(100, aborted.signal, clock + 120_000), { ok: false, reasonCode: 'cancelled' });

  limiter.recordRateLimitResponse();
  assert.deepEqual(await limiter.acquireGenerate(100, new AbortController().signal, clock + 120_000), { ok: false, reasonCode: 'rate-limited' });
  assert.equal(limiter.snapshot().lastPauseReason, '429-rate-limited');
  await limiter.resetDailyQuota();
  assert.equal(limiter.snapshot().lastPauseReason, null);
});
