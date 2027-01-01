import assert from 'node:assert/strict';
import test from 'node:test';
import { measure } from '../../scripts/ci/runtime-timing.mjs';

const time = seconds => new Date(Date.UTC(2027, 0, 1) + seconds * 1000).toISOString();
const job = (name, start, end, conclusion = 'success', attempt = 1) => ({
  name,
  created_at: time(start - 3),
  started_at: time(start),
  completed_at: time(end),
  conclusion,
  run_attempt: attempt,
});
const sample = {
  repo: 'example/project',
  pr: 753,
  head: 'a'.repeat(40),
  event: time(0),
  cohort: 'full',
  shared: ['build', 'e2e-core'],
  shadow: ['pilot'],
  jobs: [job('build', 10, 70), job('e2e-core', 20, 140), job('runtime-tests', 80, 110, 'failure'), job('pilot', 90, 150)],
};

test('overlapping jobs contribute independent costs, queue and failure times', () => {
  const { baseline, shadow, actual, jobs } = measure(sample);
  assert.equal(baseline.wallSeconds, 140);
  assert.equal(baseline.firstFailureSeconds, 110);
  assert.equal(baseline.runnerMinutes, 3.5);
  assert.equal(shadow.wallSeconds, 150);
  assert.equal(shadow.runnerMinutes, 3);
  assert.equal(actual.runnerMinutes, 4.5);
  assert.equal(jobs[0].queueSeconds, 3);
});
test('a timeout, cancellation and retry remain in usage and reliability even after a later rerun', () => {
  const result = measure({
    ...sample,
    event: null,
    created: [time(2), time(1)],
    jobs: [
      ...sample.jobs.slice(0, 2),
      job('runtime-tests', 80, 110, 'timed_out'),
      job('runtime-tests', 120, 150, 'cancelled', 2),
      job('runtime-tests', 160, 220, 'success', 3),
      job('runtime-tests', 240, 300, 'success', 4),
    ],
  });
  assert.equal(result.clock, 'workflow creation proxy');
  assert.equal(result.baseline.latencySeconds, 219);
  assert.equal(result.baseline.wallSeconds, 299);
  assert.equal(result.baseline.runnerMinutes, 6);
  assert.equal(result.baseline.failed, true);
  assert.equal(result.baseline.retried, true);
  assert.equal(result.baseline.cancelled, true);
  assert.equal(result.shadow.latencySeconds, null);
  assert.deepEqual(result.shadow.missing, ['pilot']);
});

test('duplicate jobs, absent starts and skipped applicable journeys cannot qualify', () => {
  for (const jobs of [
    [...sample.jobs, sample.jobs[0]],
    [{ ...sample.jobs[0], started_at: null }, ...sample.jobs.slice(1)],
    [sample.jobs[0], job('e2e-core', 90, 90, 'skipped'), ...sample.jobs.slice(2)],
  ]) {
    const result = measure({ ...sample, jobs });
    assert.equal(result.baseline.latencySeconds, null);
    assert.equal(result.baseline.complete, false);
    assert.equal(result.shadow.complete, jobs[1].conclusion !== 'skipped');
  }
});
test('one head per enrollment, including unsuccessful work, across unequal cohorts', async () => {
  const { report } = await import('../../scripts/ci/runtime-timing.mjs');
  const pair = { ...sample, jobs: [...sample.jobs, job('runtime-tests', 120, 180, 'success', 2)] };
  const other = { ...sample, head: 'b'.repeat(40), jobs: [...sample.jobs.slice(0, 2), job('runtime-tests', 90, 150), job('pilot', 100, 160, 'cancelled')] };
  const third = { ...other, head: 'c'.repeat(40), jobs: [...other.jobs.slice(0, 3), job('pilot', 100, 170)] };
  const { full, prose } = report([pair, other, third, { ...pair, head: 'd'.repeat(40), cohort: 'prose' }]).cohorts;
  assert.equal(full.pairs, 2);
  assert.equal(full.enrolled, 3);
  assert.equal(full.baseline.retryRate, 1 / 3);
  assert.equal(full.baseline.failureRate, 1 / 3);
  assert.equal(full.shadow.cancelledHeads, 1);
  assert.equal(full.baseline.minutesPerHead, 12.5 / 3);
  assert.equal(full.actual.runnerMinutes, 15 + 40 / 60);
  assert.equal(full.baseline.medianSeconds, 165);
  assert.equal(full.shadow.p95Seconds, 170);
  assert.equal(prose.enrolled, 1);
  assert.equal(prose.shortSample, true);
  assert.throws(() => report([pair, pair]), /duplicate/i);
});
test('hosted collection keeps pinned runs, excludes metadata edits and refuses stale, duplicate or inaccessible runs', async () => {
  const { collect } = await import('../../scripts/ci/runtime-samples.mjs');
  const enrollment = { ...sample, runs: [7], studio: [], journeys: true, shadow: [] };
  const run = { id: 7, repository: { full_name: sample.repo }, head_sha: sample.head, event: 'pull_request', pull_requests: [{ number: 753 }], created_at: time(0), run_attempt: 1 };
  const get = rows => async path => (path.includes('/jobs') ? [{ jobs: [{ ...sample.jobs[0], run_id: 7, head_sha: sample.head }] }] : [{ workflow_runs: rows }]);
  const data = await collect(enrollment, get([run, { ...run, id: 8, created_at: time(800) }]));
  assert.equal(data.jobs.length, 1);
  assert.equal(data.jobs[0].link, 'https://github.com/example/project/actions/runs/7/attempts/1');
  assert.deepEqual(data.excluded, [8]);
  assert.deepEqual(data.errors, []);
  assert(!data.shared.includes('build'));
  const separate = measure({
    ...data,
    shadow: ['shadow-build', 'pilot'],
    jobs: [
      ...data.shared.map(name => job(name, 10, 70)),
      job('build', 10, 190, 'failure'),
      job('runtime-tests', 190, 190, 'skipped'),
      job('shadow-build', 10, 40),
      job('pilot', 40, 100),
    ],
  });
  assert.equal(separate.shadow.latencySeconds, 100);
  assert.equal(separate.shadow.runnerMinutes, data.shared.length + 1.5);
  assert.equal(separate.baseline.failed, true);
  assert.equal(separate.actual.runnerMinutes, data.shared.length + 4.5);
  for (const read of [
    get([{ ...run, head_sha: 'b'.repeat(40) }]),
    get([run, run]),
    async () => {
      throw new Error('denied');
    },
  ]) {
    const result = measure(await collect(enrollment, read));
    assert.equal(result.baseline.runnerMinutes, null);
    assert.ok(result.errors.length);
  }
});
