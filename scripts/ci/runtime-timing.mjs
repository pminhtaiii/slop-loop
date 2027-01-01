// Pure timing projections. All durations use GitHub timestamps, never the collector's clock.

const seconds = (end, start) => {
  const delta = Date.parse(end) - Date.parse(start);
  return Number.isFinite(delta) && delta >= 0 ? delta / 1000 : null;
};

function project(jobs, expected, errors) {
  const missing = expected.filter(name => !jobs.some(job => job.name === name));
  const invalid = jobs.filter(job => [job.queueSeconds, job.runnerSeconds, job.feedbackSeconds].includes(null) || !job.conclusion);
  const failures = jobs.filter(job => ['failure', 'timed_out'].includes(job.conclusion));
  const seen = new Set();
  const duplicate = jobs.some(job => {
    const key = JSON.stringify([job.name, job.run_attempt]);
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
  const timed = !missing.length && !invalid.length && !duplicate && !errors.length && jobs.length > 0;
  // A partial rerun replaces only checks it actually ran. Keep the first all-green instant.
  const latest = new Map();
  let latencySeconds = null;
  for (const job of jobs.toSorted((a, b) => a.feedbackSeconds - b.feedbackSeconds)) {
    latest.set(job.name, job.conclusion);
    if (timed && expected.every(name => latest.get(name) === 'success')) latencySeconds ??= job.feedbackSeconds;
  }
  return {
    missing,
    duplicate,
    unavailable: invalid.map(job => job.name),
    complete: timed && expected.every(name => latest.get(name) === 'success'),
    wallSeconds: timed ? Math.max(...jobs.map(job => job.feedbackSeconds)) : null,
    latencySeconds,
    firstFailureSeconds: failures.length && failures.every(job => job.feedbackSeconds !== null) ? Math.min(...failures.map(job => job.feedbackSeconds)) : null,
    runnerMinutes: timed ? jobs.reduce((sum, job) => sum + job.runnerSeconds, 0) / 60 : null,
    failed: failures.length > 0,
    retried: jobs.some(job => job.run_attempt > 1),
    cancelled: jobs.some(job => job.conclusion === 'cancelled'),
  };
}

/** Project one enrolled head. Job names are unique per attempt across the event. */
export function measure(sample) {
  const { repo, pr, head, cohort, shadow, errors = [], excluded = [] } = sample;
  // Older enrollments recorded the baseline build among shared checks.
  const shared = sample.shared.filter(name => name !== 'build');
  const baseline = [...shared, 'build', 'runtime-tests'];
  const event = sample.event ?? sample.created?.toSorted()[0];
  const jobs = sample.jobs.map(job => ({
    ...job,
    queueSeconds: seconds(job.started_at, job.created_at),
    runnerSeconds: seconds(job.completed_at, job.started_at),
    feedbackSeconds: seconds(job.completed_at, event),
  }));
  const route = names =>
    project(
      jobs.filter(job => names.includes(job.name)),
      names,
      errors,
    );
  return {
    repo,
    pr,
    head,
    cohort,
    event,
    clock: sample.event ? 'PR event' : 'workflow creation proxy',
    jobs,
    excluded,
    errors,
    baseline: route(baseline),
    shadow: shadow.length ? route([...shared, ...shadow]) : null,
    actual: route([...baseline, ...shadow]),
  };
}

function stats(heads, route, paired) {
  const rows = heads.map(head => head[route]);
  const times = heads
    .filter(head => !paired || (head.baseline.complete && head.shadow?.complete))
    .map(head => head[route]?.latencySeconds)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const medianSeconds = !times.length ? null : times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
  const known = rows.length > 0 && rows.every(row => Number.isFinite(row?.runnerMinutes));
  const runnerMinutes = known ? rows.reduce((sum, row) => sum + row.runnerMinutes * 60, 0) / 60 : null;
  return {
    observations: times.length,
    medianSeconds,
    p95Seconds: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    underFiveMinutes: medianSeconds === null ? null : medianSeconds <= 300,
    runnerMinutes,
    minutesPerHead: known ? runnerMinutes / rows.length : null,
    retryRate: known ? rows.filter(row => row.retried).length / rows.length : null,
    failureRate: known ? rows.filter(row => row.failed).length / rows.length : null,
    cancelledHeads: rows.filter(row => row?.cancelled).length,
  };
}

/** Report paired latency and all-enrollment usage. Standalone baselines cannot establish a pair. */
export function report(samples) {
  const heads = samples.map(measure);
  const identities = heads.map(head => JSON.stringify([head.repo, head.pr, head.head]));
  if (new Set(identities).size !== heads.length) throw new Error('Duplicate enrolled head');
  const cohorts = {};
  for (const name of ['full', 'prose']) {
    const group = heads.filter(head => head.cohort === name);
    const incomplete = group.filter(head => !head.baseline.complete || !head.shadow?.complete).map(head => head.head);
    const pairs = group.length - incomplete.length;
    cohorts[name] = {
      enrolled: group.length,
      pairs,
      incomplete,
      shortSample: pairs < 5,
      insufficientEvidence: pairs < 5 || incomplete.length > 0,
      standaloneBaseline: stats(group, 'baseline', false),
      baseline: stats(group, 'baseline', true),
      shadow: stats(group, 'shadow', true),
      actual: stats(group, 'actual', false),
    };
  }
  return { heads, cohorts };
}
