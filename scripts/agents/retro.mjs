// Local aggregate reports only. Writes require explicit --record or foreground --watch.
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { atomicWrite, dataDirectory, readJson, repository, withLock } from './agent-store.mjs';
import { definitions, metrics } from './retro-metrics.mjs';
import { scan, sessionsDirectory } from './session-history.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fields = Object.keys(definitions).filter(k => k !== 'unknown');
function sum(items) {
  return Object.fromEntries(
    fields.map(k => {
      const observed = items.map(item => item.totals[k]).filter(Number.isFinite);
      return [k, observed.length ? observed.reduce((a, b) => a + b, 0) : null];
    }),
  );
}

function grouped(items) {
  const groups = {};
  for (const task of new Set(items.map(item => item.task))) {
    const matches = items.filter(item => item.task === task);
    groups[task] = { sample: matches.length, totals: sum(matches) };
  }
  return groups;
}
function compare(previous, current) {
  const result = {};
  for (const [task, after] of Object.entries(current)) {
    const before = previous[task];
    if (!before) continue;
    if (!Number.isSafeInteger(before.sample) || before.sample < 1) throw new Error('Invalid baseline sample');
    const deltaPerSession = {};
    for (const key of fields) {
      const a = after.totals[key],
        b = before.totals[key];
      const partial = key === 'tokens' && (after.totals.missingUsage || before.totals.missingUsage);
      deltaPerSession[key] = partial || !Number.isFinite(a) || !Number.isFinite(b) ? null : Number((a / after.sample - b / before.sample).toFixed(3));
    }
    result[task] = { before: before.sample, after: after.sample, deltaPerSession };
  }
  return result;
}
function rank(items) {
  return ['compactions', 'failedCommands', 'retries', 'repeatedReads', 'truncations', 'ciPolls', 'repairs', 'recoveries']
    .map(metric => ({ metric, sessions: items.filter(item => item.totals[metric] > 0).length }))
    .filter(row => row.sessions > 1)
    .sort((a, b) => b.sessions - a.sessions);
}

async function select({ root, sessions, threads, last = 10 }) {
  if (!Number.isSafeInteger(last) || last < 1 || threads?.some(t => !t.trim())) throw new Error('Invalid selection');
  const { results, exclusions } = await scan({ root, sessions, threads, consumer: metrics });
  const items = [];
  for (const { id, value, status, endedAt } of results.values()) {
    const reason = status !== 'complete' ? 'incomplete' : !endedAt && !threads ? 'undated' : null;
    if (reason) exclusions[reason] = (exclusions[reason] ?? 0) + 1;
    else items.push({ ...value, key: digest(id), endedAt });
  }
  items.sort((a, b) => b.endedAt - a.endedAt || a.key.localeCompare(b.key));
  if (!threads && items.length > last) {
    exclusions.older = items.length - last;
    items.length = last;
  }
  const view = { source: 'root rollouts', sample: items.length, exclusions, totals: sum(items), groups: grouped(items), recurring: rank(items), definitions };
  return { items, view };
}

/** Read-only aggregate for a rolling window or exact thread selection. */
export async function report(options) {
  return (await select(options)).view;
}

/** Persist only a fixed aggregate baseline, opaque membership keys and the latest report.
 * A new window replaces the previous report. An unchanged window returns null. */
export async function record(options, state) {
  return withLock(state + '.lock', async () => {
    const { items, view } = await select(options);
    if (!items.length) return view;
    const previous = await readJson(state).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const fingerprint = digest(items);
    if (previous?.fingerprint === fingerprint) return null;
    const baseline = previous?.baseline ?? { groups: view.groups, keys: items.map(item => item.key) };
    const known = new Set(baseline.keys);
    const fresh = items.filter(item => !known.has(item.key));
    view.comparison = compare(baseline.groups, grouped(fresh));
    view.newSessions = fresh.length;
    await atomicWrite(state, JSON.stringify({ baseline, fingerprint, latest: view }) + '\n');
    return view;
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      last: { type: 'string' },
      thread: { type: 'string', multiple: true },
      root: { type: 'string', default: process.cwd() },
      sessions: { type: 'string', default: sessionsDirectory },
      record: { type: 'boolean' },
      watch: { type: 'string' },
    },
  });
  if (values.thread && values.last !== undefined) throw new Error('Conflicting selection');
  const seconds = Number(values.watch ?? 300);
  if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86400) throw new Error('Invalid seconds');
  const options = { root: resolve(values.root), sessions: resolve(values.sessions), threads: values.thread, last: Number(values.last ?? 10) };
  if (!values.record && !values.watch) {
    console.log(JSON.stringify(await report(options)));
    return;
  }
  const store = await dataDirectory(await repository(options.root), 'retro');
  const state = join(store, digest(options) + '.json');
  let lastEmpty;
  do {
    const view = await record(options, state);
    if (view && (view.sample || digest(view) !== lastEmpty)) console.log(JSON.stringify(view));
    lastEmpty = view?.sample === 0 ? digest(view) : undefined;
    if (values.watch) await pause(seconds * 1000);
  } while (values.watch);
}
if (import.meta.main)
  main().catch(() => {
    console.error('Check read access, repository root, local retro state/lock and options: [--last N | --thread ID ...] [--root CHECKOUT] [--sessions DIRECTORY] [--record | --watch 60..86400]');
    process.exitCode = 2;
  });
