import assert from 'node:assert/strict';

// Until a reviewed full-run table is available, use equal weights.
function estimate(table) {
  const weights = table?.weights;
  const values = Object.values(weights ?? {});
  if (table?.version !== 1 || Array.isArray(weights) || !values.length || !values.every(n => Number.isSafeInteger(n) && n > 0)) return () => 1;

  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const median = (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2;
  return path => (Object.hasOwn(weights, path) ? weights[path] : median);
}

/** Distribute a verified inventory by estimated milliseconds. Never filter by timing. */
export function partitions(files, table) {
  assert(files.length && new Set(files).size === files.length, 'empty or duplicate inventory');
  const weight = estimate(table);
  const groups = [[], [], []];
  const totals = [0, 0, 0];
  for (const file of files.toSorted().sort((a, b) => weight(b) - weight(a))) {
    const index = totals.indexOf(Math.min(...totals));
    groups[index].push(file);
    totals[index] += weight(file);
  }
  return groups;
}
