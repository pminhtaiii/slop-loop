// Matched scenario replay for comparing coordination strategies, never dispatches work.
export const cases = [
  ['read-only', 0],
  ['mechanical', 1],
  ['bounded-fix', 1, 'failed-check'],
  ['multi-ticket', 2, 'overlap'],
  ['high-risk', 2, 'stale-head'],
];

export function replay([task, assignments, fault], reuse = false) {
  const steps = ['scope'];
  let workers = 0;
  if (assignments) {
    steps.push('reserve-merger');
    for (let i = 0; i < assignments; i++) {
      steps.push('isolate', 'brief', 'implement');
      workers++;
    }
    if (fault === 'overlap') steps.push('serialize', 'resolve', 'retest');
    steps.push('verify');
    if (fault === 'failed-check') {
      if (!reuse) {
        workers++;
        steps.push('isolate', 'brief');
      } else steps.push('validate-owner');
      steps.push('repair', 'verify');
    }
    if (fault === 'stale-head') steps.push('invalidate', 'refresh', 'verify');
    steps.push('review', 'ci', 'human');
  }
  return { task, reuse, workers, steps, rework: steps.filter(s => s === 'repair').length };
}

/** Compare only paired observations for the same task and fixture. No imputation. */
export function compare(samples) {
  const metrics = ['seconds', 'calls', 'compactions', 'workers', 'rework', 'defects', 'missedGates'];
  return cases.map(([task]) => {
    const pairs = samples.filter(row => row.task === task && row.fixture);
    const complete = pairs.filter(row => metrics.every(key => [row.fresh?.[key], row.reuse?.[key]].every(value => Number.isFinite(value) && value >= 0)));
    const delta = Object.fromEntries(metrics.map(key => [key, complete.length ? complete.reduce((sum, row) => sum + row.reuse[key] - row.fresh[key], 0) / complete.length : null]));
    const regression = pairs.some(row => row.reuse?.missedGates > 0 || (Number.isFinite(row.fresh?.defects) && row.reuse?.defects > row.fresh.defects));
    return { task, matched: complete.length, excluded: pairs.length - complete.length, delta, recommendation: regression ? 'reject' : complete.length ? 'review evidence' : 'insufficient data' };
  });
}
