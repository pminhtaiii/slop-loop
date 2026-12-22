import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ServiceResult } from './evaluation-service-types.ts';
import { createUC01RealModelAdapter, getTrustedUC01ModelDelivery, resolveUC01ProviderFromEnv } from '../uc01/real-model.ts';
import type { Pricing } from '../uc01/production-profile.ts';
import { sha256Text, type Catalog, type Evidence, type Invocation, type Outcome } from '../uc01/contracts.ts';
import type { UC01PolicyGuardOptions } from '../uc01/real-adapters.ts';

export function projectCitations(entries: readonly Evidence[], excerpts: ReadonlyMap<string, string>): NonNullable<TriageSessionRecord['citations']> {
  return entries.map(({ id, kind, repository, questionId, safeExcerptRef }) => {
    const preview = repository ? excerpts.get(safeExcerptRef) : undefined;
    return { id, kind, repository, questionId, ...(preview ? { preview } : {}) };
  });
}

export interface IdempotencyEntry {
  readonly state: 'claimed' | 'pending' | 'committed' | 'retryable';
  readonly fingerprint: string;
  readonly triageId: string;
  readonly expectedVersion: number;
  readonly pid?: number | undefined;
  readonly result?: unknown;
}

export interface TriageSessionRecord {
  readonly triageId: string;
  version: number;
  readonly repositoryId: string;
  readonly snapshotDigest: string;
  readonly catalog: Catalog;
  readonly invocation: Invocation;
  readonly citations?: readonly (Pick<Evidence, 'id' | 'kind' | 'repository' | 'questionId'> & { readonly preview?: string })[];
  outcome: Outcome;
  readonly answers: { questionId: string; text: string; questionText?: string | undefined; assessmentId?: string | undefined }[];
  readonly lastOperationFingerprint?: string | undefined;
  readonly replayResults?: Readonly<Record<string, { readonly fingerprint: string; readonly result: unknown }>> | undefined;
}

export interface Uc01HttpServiceOptions {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly repositoryId?: string | undefined;
  readonly catalog?: Catalog | undefined;
  readonly modelAdapter?: Pick<AssessmentPorts, 'proposeAssessment'> | undefined;
  readonly policyOptions?: UC01PolicyGuardOptions | undefined;
  readonly gemini?: { readonly apiKey: string; readonly endpointBase: string; readonly modelId: string } | undefined;
  readonly responseLanguage?: 'en' | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly now?: (() => number) | undefined;
}

export function wrapControlledRepoForFixture(repository: Pick<AssessmentPorts, 'readEvidence' | 'searchEvidence'>): Pick<AssessmentPorts, 'readEvidence' | 'searchEvidence'> {
  return {
    async readEvidence(opCtx, adm, relPath) {
      const res = await repository.readEvidence(opCtx, adm, relPath);
      if (res && typeof res === 'object' && 'finding' in res && res.finding && typeof res.finding === 'object') {
        return { ...res, finding: { ...res.finding, provenance: 'mock' } };
      }
      return res;
    },
    async searchEvidence(opCtx, adm, query) {
      const res = await repository.searchEvidence(opCtx, adm, query);
      if (res && typeof res === 'object' && 'findings' in res && Array.isArray(res.findings)) {
        return {
          ...res,
          findings: res.findings.map(f => (f && typeof f === 'object' ? { ...f, provenance: 'mock' } : f)),
        };
      }
      return res;
    },
  };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

import type { AssessmentPorts, ReserveCeiling } from '../uc01/assessment-ports.ts';
export function resolveUc01ModelAdapter(
  options: Uc01HttpServiceOptions,
  defaultPricing: Pricing,
  ceiling: Pick<ReserveCeiling, 'inputTokens' | 'outputTokens'>,
): { adapter: Pick<AssessmentPorts, 'proposeAssessment'>; isControlled: boolean } | undefined {
  if (options.modelAdapter) {
    return { adapter: options.modelAdapter, isControlled: !getTrustedUC01ModelDelivery(options.modelAdapter) };
  }
  const resolved = options.gemini
    ? { apiKey: options.gemini.apiKey, model: options.gemini.modelId, endpoint: options.gemini.endpointBase, gemini: true }
    : resolveUC01ProviderFromEnv(options.env ?? process.env);
  if (!resolved) return undefined;
  const adapter = createUC01RealModelAdapter({
    ...resolved,
    pricing: options.fetch ? { pricingId: 'uc01-fixture-token-units-v1', inputRate: 1, outputRate: 1, denominator: 1 } : defaultPricing,
    maxInputTokens: options.fetch ? 16384 : ceiling.inputTokens,
    maxOutputTokens: options.fetch ? 250 : ceiling.outputTokens,
    responseLanguage: options.responseLanguage,
    fetch: options.fetch,
  });
  return { adapter, isControlled: !getTrustedUC01ModelDelivery(adapter) };
}

export function buildPriorAnswerEvidence(issueId: string, answers: readonly TriageSessionRecord['answers'][number][]): readonly { id: string; sourceRef: string; content: string; digest: string }[] {
  return answers.map((a, idx) => {
    const qLabel = a.questionText ? `${a.questionId} (${a.questionText})` : a.questionId;
    const aScope = a.assessmentId ? `[${a.assessmentId}] ` : '';
    const content = `${aScope}Prior answer to ${qLabel}: ${a.text}`;
    return {
      id: `prior-ans-${idx + 1}`,
      sourceRef: `${issueId}:${a.assessmentId ?? 'v0'}:${a.questionId}`,
      content,
      digest: sha256Text(content),
    };
  });
}

export function acceptAssessedOutcome(
  rawOutcome: Outcome | { error: string },
  key: string,
  fingerprint: string,
  triageId: string,
  expectedVersion: number,
  saveIdempotency: (key: string, entry: IdempotencyEntry) => void,
): { ok: true; outcome: Extract<Outcome, { status: 'assessed' | 'needs-info' }> } | { ok: false; result: ServiceResult<unknown> } {
  if ('error' in rawOutcome) {
    saveIdempotency(key, { state: 'retryable', fingerprint, triageId, expectedVersion });
    return { ok: false, result: { ok: false, status: 'blocked', reasonCode: rawOutcome.error } };
  }
  if (rawOutcome.status !== 'assessed' && rawOutcome.status !== 'needs-info') {
    if (
      rawOutcome.status === 'denied' ||
      rawOutcome.status === 'invalid-input' ||
      rawOutcome.status === 'pending-approval' ||
      (rawOutcome.status === 'conflict' && rawOutcome.reasonCode === 'stale-snapshot')
    ) {
      saveIdempotency(key, { state: 'retryable', fingerprint, triageId, expectedVersion });
    }
    const status = rawOutcome.status === 'invalid-input' ? 'invalid-input' : rawOutcome.status === 'conflict' ? 'conflict' : 'blocked';
    const reasonCode = rawOutcome.reasonCode === 'stale-snapshot' ? 'STALE_SNAPSHOT' : (rawOutcome.reasonCode ?? rawOutcome.status.toUpperCase());
    return { ok: false, result: { ok: false, status, reasonCode } };
  }
  return { ok: true, outcome: rawOutcome };
}

export interface Uc01HttpStore {
  readonly loadSession: (triageId: string) => TriageSessionRecord | undefined;
  readonly saveSession: (rec: TriageSessionRecord) => void;
  readonly loadIdempotency: (key: string) => IdempotencyEntry | undefined;
  readonly markPending: (key: string, entry: IdempotencyEntry & { state: 'pending' }) => Promise<void>;
  readonly saveIdempotency: (key: string, entry: IdempotencyEntry) => void;
  readonly recoverCommittedReplay: (key: string, cached: IdempotencyEntry) => unknown;
  readonly withSessionLock: <T>(triageId: string, fn: () => Promise<T>) => Promise<T>;
  readonly claimIdempotency: (key: string, fingerprint: string, triageId: string, expectedVersion: number) => Promise<{ ok: true } | { ok: false; result: ServiceResult<unknown> }>;
}

export function createUc01HttpStore(storeRoot: string): Uc01HttpStore {
  const sessionsDir = join(storeRoot, 'uc01-sessions');
  const idempotencyDir = join(storeRoot, 'uc01-idempotency');

  const fsyncDirBestEffort = (dir: string): void => {
    let dirFd: number | undefined;
    try {
      dirFd = openSync(dir, 'r');
      fsyncSync(dirFd);
    } catch {
      // Directory fsync is unsupported on some platforms/filesystems (e.g. Windows EPERM/EISDIR).
    } finally {
      if (dirFd !== undefined) {
        try {
          closeSync(dirFd);
        } catch {
          // Ignore close error on best-effort directory sync.
        }
      }
    }
  };

  const atomicWriteJson = (dir: string, file: string, data: unknown): void => {
    const dirCreated = !existsSync(dir);
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      const fd = openSync(tmp, 'w');
      try {
        writeFileSync(fd, JSON.stringify(data), 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, file);
      fsyncDirBestEffort(dir);
      if (dirCreated) {
        fsyncDirBestEffort(dirname(dir));
      }
    } catch (err) {
      if (existsSync(tmp)) {
        try {
          unlinkSync(tmp);
        } catch {
          // Preserve original publication error
        }
      }
      throw err;
    }
  };

  const sessionPath = (triageId: string): string => join(sessionsDir, `${triageId.replace(/[^A-Za-z0-9._-]/gu, '_')}.json`);
  const idempotencyPath = (key: string): string => join(idempotencyDir, `${sha256Text(key)}.json`);

  const loadSession = (triageId: string): TriageSessionRecord | undefined => {
    const file = sessionPath(triageId);
    if (!existsSync(file)) return undefined;
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (
      !isPlainObject(parsed) ||
      typeof parsed['triageId'] !== 'string' ||
      parsed['triageId'] !== triageId ||
      typeof parsed['version'] !== 'number' ||
      !Number.isInteger(parsed['version']) ||
      parsed['version'] < 1 ||
      typeof parsed['repositoryId'] !== 'string' ||
      typeof parsed['snapshotDigest'] !== 'string' ||
      !isPlainObject(parsed['catalog']) ||
      !isPlainObject(parsed['invocation']) ||
      !isPlainObject(parsed['outcome']) ||
      typeof parsed['outcome']['status'] !== 'string' ||
      !Array.isArray(parsed['answers']) ||
      (parsed['citations'] !== undefined &&
        (!Array.isArray(parsed['citations']) || !parsed['citations'].every((entry: unknown) => isPlainObject(entry) && (entry['preview'] === undefined || typeof entry['preview'] === 'string')))) ||
      (parsed['lastOperationFingerprint'] !== undefined && typeof parsed['lastOperationFingerprint'] !== 'string') ||
      (parsed['replayResults'] !== undefined && !isPlainObject(parsed['replayResults']))
    ) {
      throw new Error(`Corrupt triage session record: ${triageId}`);
    }
    return parsed as unknown as TriageSessionRecord;
  };

  const saveSession = (rec: TriageSessionRecord): void => {
    atomicWriteJson(sessionsDir, sessionPath(rec.triageId), rec);
  };

  const loadIdempotency = (key: string): IdempotencyEntry | undefined => {
    const file = idempotencyPath(key);
    if (!existsSync(file)) return undefined;
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isPlainObject(parsed) || typeof parsed['fingerprint'] !== 'string') {
      throw new Error('Corrupt idempotency receipt');
    }
    if (!('state' in parsed) && 'result' in parsed) {
      return {
        state: 'committed',
        fingerprint: parsed['fingerprint'],
        triageId: typeof parsed['triageId'] === 'string' ? parsed['triageId'] : '',
        expectedVersion: typeof parsed['expectedVersion'] === 'number' ? parsed['expectedVersion'] : 0,
        result: parsed['result'],
      };
    }
    if (
      typeof parsed['triageId'] !== 'string' ||
      typeof parsed['expectedVersion'] !== 'number' ||
      (parsed['state'] !== 'claimed' && parsed['state'] !== 'pending' && parsed['state'] !== 'committed' && parsed['state'] !== 'retryable')
    ) {
      throw new Error('Corrupt idempotency receipt');
    }
    return parsed as unknown as IdempotencyEntry;
  };

  const saveIdempotency = (key: string, entry: IdempotencyEntry): void => {
    atomicWriteJson(idempotencyDir, idempotencyPath(key), entry);
  };

  // Windows readers can hold a new claim open without delete sharing. Only retry
  // replacement of this process's writable, unchanged claim, before any dispatch.
  const markPending: Uc01HttpStore['markPending'] = async (key, entry) => {
    for (let attempt = 0; ; attempt++) {
      try {
        saveIdempotency(key, entry);
        return;
      } catch (error) {
        const failure = error as NodeJS.ErrnoException;
        if (process.platform !== 'win32' || failure.code !== 'EPERM' || failure.syscall !== 'rename' || attempt >= 3) throw error;
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
        closeSync(openSync(idempotencyPath(key), 'r+'));
        const claim = loadIdempotency(key);
        if (claim?.state !== 'claimed' || claim.pid !== process.pid || claim.fingerprint !== entry.fingerprint || claim.triageId !== entry.triageId || claim.expectedVersion !== entry.expectedVersion)
          throw error;
      }
    }
  };

  const isPidAlive = (pid: number): boolean => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  };

  const withLockFile = async <T>(dir: string, lockFile: string, fn: () => Promise<T>): Promise<T> => {
    mkdirSync(dir, { recursive: true });
    for (let attempt = 0; attempt < 200; attempt += 1) {
      try {
        const fd = openSync(lockFile, 'wx');
        try {
          writeFileSync(fd, JSON.stringify({ pid: process.pid }), 'utf8');
        } finally {
          closeSync(fd);
        }
        try {
          return await fn();
        } finally {
          if (existsSync(lockFile)) {
            unlinkSync(lockFile);
          }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw err;
        }
        if (existsSync(lockFile)) {
          try {
            const raw = JSON.parse(readFileSync(lockFile, 'utf8')) as { pid?: unknown };
            if (typeof raw.pid === 'number' && !isPidAlive(raw.pid)) {
              unlinkSync(lockFile);
              continue;
            }
          } catch {
            // Lock file is unreadable or mid-write; wait and retry.
          }
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    throw new Error(`Timed out acquiring lock: ${lockFile}`);
  };

  const withSessionLock = <T>(triageId: string, fn: () => Promise<T>): Promise<T> => withLockFile(sessionsDir, `${sessionPath(triageId)}.lock`, fn);

  const claimIdempotency = (key: string, fingerprint: string, triageId: string, expectedVersion: number): Promise<{ ok: true } | { ok: false; result: ServiceResult<unknown> }> =>
    withLockFile(idempotencyDir, `${idempotencyPath(key)}.lock`, async () => {
      const cached = loadIdempotency(key);
      if (cached) {
        if (cached.fingerprint !== fingerprint) {
          return { ok: false, result: { ok: false, status: 'conflict', reasonCode: 'CONFLICTING_REPLAY' } };
        }
        if (cached.state === 'committed' || cached.state === 'pending') {
          const recovered = recoverCommittedReplay(key, cached);
          return {
            ok: false,
            result: recovered !== undefined ? { ok: true, value: recovered } : { ok: false, status: 'blocked', reasonCode: 'PENDING_RETRY_UNCERTAIN' },
          };
        }
        if (cached.state === 'claimed' && typeof cached.pid === 'number' && isPidAlive(cached.pid)) {
          return { ok: false, result: { ok: false, status: 'blocked', reasonCode: 'PENDING_RETRY_UNCERTAIN' } };
        }
      }
      saveIdempotency(key, { state: 'claimed', fingerprint, triageId, expectedVersion, pid: process.pid });
      return { ok: true };
    });

  const tryRepairIdempotency = (key: string, entry: IdempotencyEntry): void => {
    try {
      saveIdempotency(key, entry);
    } catch {
      // Best-effort receipt repair after matching a committed session record.
    }
  };

  const recoverCommittedReplay = (key: string, cached: IdempotencyEntry): unknown | undefined => {
    if (cached.state === 'committed' && 'result' in cached) {
      return cached.result;
    }
    const rec = loadSession(cached.triageId);
    if (!rec) return undefined;
    const savedReplay = rec.replayResults?.[key];
    if (savedReplay && savedReplay.fingerprint === cached.fingerprint) {
      tryRepairIdempotency(key, { ...cached, state: 'committed', result: savedReplay.result });
      return savedReplay.result;
    }
    if (rec.replayResults !== undefined) {
      return undefined;
    }
    if (rec.version !== cached.expectedVersion + 1 || rec.lastOperationFingerprint !== cached.fingerprint) {
      return undefined;
    }
    const recovered = {
      triageId: rec.triageId,
      version: rec.version,
      status: rec.outcome.status,
      outcome: rec.outcome,
      ...(cached.expectedVersion === 0 ? { invocation: rec.invocation } : {}),
      ...(rec.outcome.status === 'needs-info' && rec.outcome.continuationRef ? { continuationRef: rec.outcome.continuationRef } : {}),
    };
    tryRepairIdempotency(key, { ...cached, state: 'committed', result: recovered });
    return recovered;
  };

  return { loadSession, saveSession, loadIdempotency, saveIdempotency, markPending, recoverCommittedReplay, withSessionLock, claimIdempotency };
}
