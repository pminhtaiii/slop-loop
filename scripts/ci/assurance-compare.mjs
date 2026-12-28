import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function key(scope, m) {
  const { start, end } = m.location;
  assert.ok([start.line, start.column, end.line, end.column].every(n => Number.isSafeInteger(n) && n > 0));
  assert.equal(typeof m.replacement, 'string');
  assert.match(m.mutatorName, /^[A-Za-z]+$/);
  return digest(JSON.stringify([scope.source, start.line, start.column, end.line, end.column, m.mutatorName, m.replacement]));
}

function index(sample) {
  assert.match(sample.scope.source, /^[0-9a-f]{64}$/);
  const byKey = new Map();
  const counts = { Killed: 0, Survived: 0, Timeout: 0, Invalid: 0 };
  for (const m of sample.mutants) {
    const id = key(sample.scope, m);
    byKey.set(id, m);
    counts[['Killed', 'Survived', 'Timeout'].includes(m.status) ? m.status : 'Invalid']++;
  }
  return { byKey, counts, valid: byKey.size > 0 && byKey.size === sample.mutants.length && !counts.Timeout && !counts.Invalid };
}

// Only exact, reviewed non-behavioral changes qualify as equivalent.
function remaining(m, original) {
  if (
    m.mutatorName === 'StringLiteral' &&
    ['""', "''"].includes(m.replacement) &&
    ["'Incorrect planned tier size'", "'Incomplete E2E report'", "'Unexpected journey'", "'Incorrect journey IDs'"].includes(original)
  )
    return 'equivalent-message-only';
  if (m.mutatorName === 'OptionalChaining' && original === 'report?.planned' && m.replacement === 'report.planned') return 'equivalent-nullish-still-rejected';
  return 'unresolved';
}

export function compare(before, after, replay) {
  const baseline = index(before),
    current = index(after);
  const survivors = baseline.counts.Survived;
  let complete =
    baseline.valid && current.valid && isDeepStrictEqual(before.scope, after.scope) && baseline.byKey.size === current.byKey.size && [...baseline.byKey.keys()].every(id => current.byKey.has(id));
  let assertionKills = 0,
    regressions = 0,
    newSurvivors = 0,
    unresolved = 0;
  const ledger = [];
  for (const id of new Set([...baseline.byKey.keys(), ...current.byKey.keys()])) {
    const old = baseline.byKey.get(id),
      next = current.byKey.get(id);
    const m = old ?? next;
    let disposition = 'unchanged';
    if (next?.status === 'Survived' && old?.status !== 'Survived') {
      newSurvivors++;
      disposition = 'new-survivor';
      if (old?.status === 'Killed') {
        regressions++;
        disposition = 'regression';
      }
    }
    if (old?.status === 'Survived') {
      disposition = 'unresolved';
      if (next?.status === 'Killed' && complete) {
        const result = replay(m);
        if (result === 'assertion') {
          assertionKills++;
          disposition = 'assertion-kill';
        } else {
          complete = false;
          disposition = 'replay-inconclusive';
        }
      } else if (next?.status === 'Survived') disposition = remaining(m, m.original);
      if (['unresolved', 'replay-inconclusive'].includes(disposition)) unresolved++;
    }
    const diagnostic = status => (['Killed', 'Survived', 'Timeout'].includes(status) ? status : status === undefined ? 'missing' : 'invalid');
    ledger.push({ id, line: m.location.start.line, column: m.location.start.column, operator: m.mutatorName, before: diagnostic(old?.status), after: diagnostic(next?.status), disposition });
  }
  return {
    complete,
    baseline: baseline.counts,
    current: current.counts,
    survivors,
    assertionKills,
    ratio: complete && survivors ? assertionKills / survivors : null,
    regressions,
    newSurvivors,
    unresolved,
    ledger,
  };
}
