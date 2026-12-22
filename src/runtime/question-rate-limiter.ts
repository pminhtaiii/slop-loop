/** Pre-dispatch client-side rate pacer for Google AI Studio free-tier RPM/TPM/PT-RPD ceilings. */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { QuestionPaceDecisionV1 } from '../questions/model-types.ts';

export type QuestionRateLimitRefusalReason = 'rpd-exhausted' | '429-rate-limited' | 'tpm-limit';

export interface QuestionRateLimiterOptions {
  readonly maxRpm?: number;
  readonly maxTpm?: number;
  readonly maxRpd?: number;
  readonly countTokensMaxRpm?: number;
  readonly rpdStorePath?: string;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface QuestionRateLimiterSnapshot {
  readonly dayKey: string;
  readonly generateCallsToday: number;
  readonly countTokensCallsLastMinute: number;
  readonly generateCallsLastMinute: number;
  readonly tokensLastMinute: number;
  readonly lastPauseReason: QuestionRateLimitRefusalReason | null;
}

export interface QuestionRateLimiter {
  acquireGenerate(estimatedTokens: number, signal: AbortSignal, deadlineEpochMs?: number): Promise<QuestionPaceDecisionV1>;
  acquireCountTokens(signal: AbortSignal, deadlineEpochMs?: number): Promise<QuestionPaceDecisionV1>;
  recordActualTokens(estimatedTokens: number, actualTokens: number): void;
  recordRateLimitResponse(): void;
  resetDailyQuota(): Promise<void>;
  nowMs?(): number;
  snapshot(): QuestionRateLimiterSnapshot;
}

interface PersistedRpdRecord {
  readonly dayKey: string;
  readonly generateCount: number;
}

const DEFAULT_MAX_RPM = 12;
const DEFAULT_MAX_TPM = 220_000;
const DEFAULT_MAX_RPD = 480;
const DEFAULT_COUNT_TOKENS_MAX_RPM = 30;
const WINDOW_MS = 60_000;

export function pacificDayKey(epochMs: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(epochMs));
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('ABORTED'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('ABORTED'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function readRpdStore(path: string | undefined, expectedDayKey: string): number {
  if (!path || !existsSync(path)) return 0;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'dayKey' in parsed &&
      'generateCount' in parsed &&
      parsed.dayKey === expectedDayKey &&
      typeof parsed.generateCount === 'number' &&
      Number.isSafeInteger(parsed.generateCount) &&
      parsed.generateCount >= 0
    ) {
      return parsed.generateCount;
    }
    return 0;
  } catch {
    return 0;
  }
}

async function writeRpdStore(path: string | undefined, record: PersistedRpdRecord): Promise<void> {
  if (!path) return;
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, JSON.stringify(record), 'utf8');
  await rename(tempPath, path);
}

/** Serializes pre-dispatch quota pacing outside ledger reservations; zero automatic retries. */
export function createQuestionRateLimiter(options: QuestionRateLimiterOptions = {}): QuestionRateLimiter {
  const maxRpm = options.maxRpm ?? DEFAULT_MAX_RPM;
  const maxTpm = options.maxTpm ?? DEFAULT_MAX_TPM;
  const maxRpd = options.maxRpd ?? DEFAULT_MAX_RPD;
  const countTokensMaxRpm = options.countTokensMaxRpm ?? DEFAULT_COUNT_TOKENS_MAX_RPM;
  if (![maxRpm, maxTpm, maxRpd, countTokensMaxRpm].every(v => Number.isSafeInteger(v) && v > 0)) {
    throw new TypeError('INVALID_RATE_LIMITER_CONFIG');
  }
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const rpdStorePath = options.rpdStorePath;

  let dayKey = pacificDayKey(now());
  let generateCallsToday = readRpdStore(rpdStorePath, dayKey);
  let lastPauseReason: QuestionRateLimitRefusalReason | null = null;
  const generateWindow: { readonly ts: number; tokens: number }[] = [];
  const countTokensWindow: number[] = [];
  let queue: Promise<void> = Promise.resolve();

  function refreshDay(): void {
    const currentDay = pacificDayKey(now());
    if (currentDay !== dayKey) {
      dayKey = currentDay;
      generateCallsToday = readRpdStore(rpdStorePath, dayKey);
      lastPauseReason = null;
    }
  }

  function prune(currentMs: number): void {
    const cutoff = currentMs - WINDOW_MS;
    while (generateWindow[0] && generateWindow[0].ts <= cutoff) generateWindow.shift();
    while (countTokensWindow[0] !== undefined && countTokensWindow[0] <= cutoff) countTokensWindow.shift();
  }

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function waitUntil(
    waitMs: number,
    signal: AbortSignal,
    deadlineEpochMs?: number,
  ): Promise<{ readonly ok: true; readonly waitedMs: number } | { readonly ok: false; readonly reasonCode: 'cancelled' | 'elapsed-deadline' }> {
    if (waitMs <= 0) return { ok: true, waitedMs: 0 };
    const start = now();
    if (deadlineEpochMs !== undefined && start + waitMs >= deadlineEpochMs) {
      return { ok: false, reasonCode: 'elapsed-deadline' };
    }
    try {
      await sleep(waitMs, signal);
    } catch {
      return { ok: false, reasonCode: signal.aborted ? 'cancelled' : 'elapsed-deadline' };
    }
    if (signal.aborted) return { ok: false, reasonCode: 'cancelled' };
    if (deadlineEpochMs !== undefined && now() >= deadlineEpochMs) return { ok: false, reasonCode: 'elapsed-deadline' };
    return { ok: true, waitedMs: Math.max(0, Math.ceil(now() - start)) };
  }

  return Object.freeze({
    acquireGenerate(estimatedTokens: number, signal: AbortSignal, deadlineEpochMs?: number) {
      if (!Number.isSafeInteger(estimatedTokens) || estimatedTokens < 0) {
        return Promise.resolve({ ok: false, reasonCode: 'rate-limited' } as const);
      }
      return serialize(async () => {
        if (signal.aborted) return { ok: false, reasonCode: 'cancelled' } as const;
        if (deadlineEpochMs !== undefined && now() >= deadlineEpochMs) return { ok: false, reasonCode: 'elapsed-deadline' } as const;
        refreshDay();
        if (lastPauseReason === '429-rate-limited') return { ok: false, reasonCode: 'rate-limited' } as const;
        if (generateCallsToday >= maxRpd) {
          lastPauseReason = 'rpd-exhausted';
          return { ok: false, reasonCode: 'rate-limited' } as const;
        }
        if (estimatedTokens > maxTpm) {
          lastPauseReason = 'tpm-limit';
          return { ok: false, reasonCode: 'rate-limited' } as const;
        }
        let waitedMs = 0;
        while (true) {
          if (signal.aborted) return { ok: false, reasonCode: 'cancelled' } as const;
          const current = now();
          if (deadlineEpochMs !== undefined && current >= deadlineEpochMs) return { ok: false, reasonCode: 'elapsed-deadline' } as const;
          prune(current);
          let neededWait = 0;
          const headGenerate = generateWindow[0];
          if (generateWindow.length >= maxRpm && headGenerate) {
            neededWait = Math.max(neededWait, headGenerate.ts + WINDOW_MS - current + 1);
          }
          let tpm = generateWindow.reduce((sum, item) => sum + item.tokens, 0);
          if (tpm + estimatedTokens > maxTpm) {
            for (const entry of generateWindow) {
              neededWait = Math.max(neededWait, entry.ts + WINDOW_MS - current + 1);
              tpm -= entry.tokens;
              if (tpm + estimatedTokens <= maxTpm) break;
            }
          }
          if (neededWait <= 0) break;
          const slept = await waitUntil(neededWait, signal, deadlineEpochMs);
          if (!slept.ok) return slept;
          waitedMs += slept.waitedMs;
        }
        const dispatchTs = now();
        refreshDay();
        if (generateCallsToday >= maxRpd) {
          lastPauseReason = 'rpd-exhausted';
          return { ok: false, reasonCode: 'rate-limited' } as const;
        }
        generateCallsToday += 1;
        generateWindow.push({ ts: dispatchTs, tokens: estimatedTokens });
        await writeRpdStore(rpdStorePath, { dayKey, generateCount: generateCallsToday });
        return { ok: true, waitedMs } as const;
      });
    },

    acquireCountTokens(signal: AbortSignal, deadlineEpochMs?: number) {
      return serialize(async () => {
        if (signal.aborted) return { ok: false, reasonCode: 'cancelled' } as const;
        if (deadlineEpochMs !== undefined && now() >= deadlineEpochMs) return { ok: false, reasonCode: 'elapsed-deadline' } as const;
        if (lastPauseReason === '429-rate-limited') return { ok: false, reasonCode: 'rate-limited' } as const;
        let waitedMs = 0;
        while (true) {
          if (signal.aborted) return { ok: false, reasonCode: 'cancelled' } as const;
          const current = now();
          if (deadlineEpochMs !== undefined && current >= deadlineEpochMs) return { ok: false, reasonCode: 'elapsed-deadline' } as const;
          prune(current);
          const headCount = countTokensWindow[0];
          if (countTokensWindow.length < countTokensMaxRpm || headCount === undefined) break;
          const neededWait = headCount + WINDOW_MS - current + 1;
          const slept = await waitUntil(neededWait, signal, deadlineEpochMs);
          if (!slept.ok) return slept;
          waitedMs += slept.waitedMs;
        }
        countTokensWindow.push(now());
        return { ok: true, waitedMs } as const;
      });
    },

    recordActualTokens(_estimatedTokens: number, actualTokens: number) {
      const latest = generateWindow[generateWindow.length - 1];
      if (!latest || !Number.isSafeInteger(actualTokens) || actualTokens < 0) return;
      latest.tokens = actualTokens;
    },

    recordRateLimitResponse() {
      lastPauseReason = '429-rate-limited';
    },

    async resetDailyQuota() {
      dayKey = pacificDayKey(now());
      generateCallsToday = 0;
      lastPauseReason = null;
      await writeRpdStore(rpdStorePath, { dayKey, generateCount: 0 });
    },

    nowMs() {
      return now();
    },

    snapshot() {
      refreshDay();
      prune(now());
      return Object.freeze({
        dayKey,
        generateCallsToday,
        countTokensCallsLastMinute: countTokensWindow.length,
        generateCallsLastMinute: generateWindow.length,
        tokensLastMinute: generateWindow.reduce((sum, entry) => sum + entry.tokens, 0),
        lastPauseReason,
      });
    },
  });
}
