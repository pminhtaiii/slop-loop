/** One host-owned envelope across all attempts. Prices are integer microdollars per million tokens. */
import { isObj } from './workspace-ui-repair-request.ts';
interface Tokens {
  readonly input: number;
  readonly output: number;
}
export interface PilotAuthorization {
  readonly released: boolean;
  readonly rehearsed: boolean;
  readonly credentials: boolean;
  readonly models: boolean;
  readonly docker: boolean;
  readonly maxCalls: number;
  readonly maxMs: number;
  readonly maxMicroUsd: number;
  readonly freeOnly: boolean;
  readonly prices: Readonly<Record<string, Tokens>>;
}
interface Metered<T> {
  readonly value: T;
  readonly usage: Tokens | undefined;
}
const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
function valid(t: unknown): t is Tokens {
  return isObj(t) && natural(t['input']) && natural(t['output']);
}
function cost(rate: Tokens, t: Tokens) {
  const n = BigInt(rate.input) * BigInt(t.input) + BigInt(rate.output) * BigInt(t.output);
  return Number((n + 999999n) / 1000000n);
}
export type PilotBudget = ReturnType<typeof open>;
/** Call once after offline rehearsal. Uncertain reservations require manual reconciliation outside this session. */
export function createPilotBudget(auth: PilotAuthorization): PilotBudget {
  const { released, rehearsed, credentials, models, docker, maxCalls, maxMs, maxMicroUsd, freeOnly, prices } = auth;
  if (
    ![released, rehearsed, credentials, models, docker].every(x => x === true) ||
    !natural(maxMs) ||
    !maxMs ||
    maxMs > 2147483647 ||
    !natural(maxCalls) ||
    !maxCalls ||
    !natural(maxMicroUsd) ||
    !(freeOnly === true ? maxMicroUsd === 0 : freeOnly === false && maxMicroUsd > 0) ||
    !isObj(prices) ||
    !Object.keys(prices).length
  )
    throw Error('pilot authorization');
  for (const [name, p] of Object.entries(prices)) {
    if (!/^[a-zA-Z0-9_.\/-]{1,100}$/u.test(name) || !valid(p) || (freeOnly ? p.input !== 0 || p.output !== 0 : !p.input || !p.output)) throw Error('pilot price');
  }
  return open(structuredClone(auth));
}
function open({ prices, maxMicroUsd, maxCalls, maxMs }: PilotAuthorization) {
  const start = performance.now(),
    signal = AbortSignal.timeout(maxMs);
  let reserved = 0,
    charged = 0,
    unknown = false;
  const entries: { model: string; usage: Tokens | 'unknown'; reservedMicroUsd: number; chargedMicroUsd: number | null }[] = [];
  let expiresAt = Date.now() + maxMs;
  function checkpoint() {
    if (maxMicroUsd !== 0 || unknown || reserved || charged || entries.some(row => row.usage === 'unknown')) throw Error('Unsettled pilot budget');
    return { expiresAt, maxCalls, maxMs, entries: structuredClone(entries), unknown };
  }
  function restore(value: unknown) {
    if (
      !isObj(value) ||
      maxMicroUsd !== 0 ||
      entries.length ||
      value['unknown'] !== false ||
      value['maxCalls'] !== maxCalls ||
      value['maxMs'] !== maxMs ||
      !natural(value['expiresAt']) ||
      value['expiresAt'] > expiresAt ||
      value['expiresAt'] <= Date.now()
    )
      throw Error('Invalid pilot budget');
    const rows: unknown = value['entries'];
    if (!Array.isArray(rows) || !rows.length || rows.length > maxCalls) throw Error('Invalid pilot history');
    const settled = rows.map((row: unknown) => {
      if (!isObj(row) || typeof row['model'] !== 'string' || !valid(row['usage']) || row['chargedMicroUsd'] !== 0 || row['reservedMicroUsd'] !== 0) throw Error('Unsettled pilot budget');
      const rate = check(row['model']);
      if (rate.input || rate.output) throw Error('Pilot tariff changed');
      return { model: row['model'], usage: { input: row['usage'].input, output: row['usage'].output }, chargedMicroUsd: 0, reservedMicroUsd: 0 };
    });
    entries.push(...settled);
    expiresAt = value['expiresAt'];
  }
  function check(model: string) {
    if (Date.now() >= expiresAt) throw Error('pilot deadline');
    if (signal.aborted || performance.now() - start >= maxMs) throw Error('pilot deadline');
    const rate = Object.hasOwn(prices, model) ? prices[model] : undefined;
    if (!rate) throw Error('pilot price');
    return { ...rate };
  }
  async function bounded<T>(parent: AbortSignal, send: (signal: AbortSignal) => Promise<T>) {
    parent.throwIfAborted();
    if (signal.aborted || performance.now() - start >= maxMs) throw Error('pilot deadline');
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) throw Error('pilot deadline');
    const stop = AbortSignal.any([signal, parent, AbortSignal.timeout(Math.min(maxMs, remaining))]);
    const failed = Promise.withResolvers<never>();
    // Either the session timer or the remaining wall-clock budget can expire first.
    const cancel = () => failed.reject(Error(parent.aborted ? 'pilot cancelled' : 'pilot deadline'));
    stop.addEventListener('abort', cancel, { once: true });
    try {
      const result = await Promise.race([failed.promise, send(stop)]);
      if (stop.aborted || Date.now() >= expiresAt || performance.now() - start >= maxMs) throw Error('pilot deadline');
      parent.throwIfAborted();
      return result;
    } finally {
      stop.removeEventListener('abort', cancel);
    }
  }
  async function dispatch<T>(model: string, bound: Tokens, parent: AbortSignal, send: (signal: AbortSignal) => Promise<Metered<T>>): Promise<T> {
    parent.throwIfAborted();
    const rate = check(model);
    if (!valid(bound) || !bound.input || !bound.output) throw Error('pilot bound');
    const { input, output } = bound;
    const worst = cost(rate, bound);
    if (unknown || entries.length >= maxCalls || worst > maxMicroUsd - charged - reserved) throw Error('pilot limit');
    const row: (typeof entries)[number] = { model, usage: 'unknown', reservedMicroUsd: worst, chargedMicroUsd: null };
    entries.push(row);
    reserved += worst;
    let settled = false;
    try {
      const { value, usage } = await bounded(parent, send);
      if (!valid(usage) || usage.input > input || usage.output > output) throw Error('pilot unknown usage');
      row.usage = { input: usage.input, output: usage.output };
      row.chargedMicroUsd = cost(rate, usage);
      reserved -= worst;
      charged += row.chargedMicroUsd;
      settled = true;
      return value;
    } finally {
      if (!settled) unknown = true;
    }
  }
  return {
    checkpoint,
    restore,
    bounded,
    signal,
    dispatch,
    check,
    snapshot: () => ({ calls: entries.length, chargedMicroUsd: charged, reservedMicroUsd: reserved, unknown, elapsedMs: Math.round(performance.now() - start), entries: structuredClone(entries) }),
  };
}
