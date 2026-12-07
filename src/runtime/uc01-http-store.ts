import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ServiceResult } from './evaluation-service-types.ts';
import type { AssessmentPorts } from '../uc01/assessment-ports.ts';
import { sha256Text, type Catalog, type Invocation, type Outcome } from '../uc01/contracts.ts';
import type { UC01PolicyGuardOptions } from '../uc01/real-adapters.ts';

export interface IdempotencyEntry {
  readonly state: 'pending' | 'committed' | 'retryable';
  readonly fingerprint: string;
  readonly triageId: string;
  readonly expectedVersion: number;
  readonly result?: unknown;
}

export interface TriageSessionRecord {
  readonly triageId: string;
  version: number;
  readonly repositoryId: string;
  readonly snapshotDigest: string;
  readonly catalog: Catalog;
  readonly invocation: Invocation;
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
  readonly saveIdempotency: (key: string, entry: IdempotencyEntry) => void;
  readonly recoverCommittedReplay: (key: string, cached: IdempotencyEntry) => unknown;
  readonly withSessionLock: <T>(triageId: string, fn: () => Promise<T>) => Promise<T>;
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
      (parsed['state'] !== 'pending' && parsed['state'] !== 'committed' && parsed['state'] !== 'retryable')
    ) {
      throw new Error('Corrupt idempotency receipt');
    }
    return parsed as unknown as IdempotencyEntry;
  };

  const saveIdempotency = (key: string, entry: IdempotencyEntry): void => {
    atomicWriteJson(idempotencyDir, idempotencyPath(key), entry);
  };

  const withSessionLock = async <T>(triageId: string, fn: () => Promise<T>): Promise<T> => {
    mkdirSync(sessionsDir, { recursive: true });
    const lockFile = `${sessionPath(triageId)}.lock`;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      try {
        const fd = openSync(lockFile, 'wx');
        closeSync(fd);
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
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    throw new Error(`Timed out acquiring session lock for ${triageId}`);
  };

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

  return { loadSession, saveSession, loadIdempotency, saveIdempotency, recoverCommittedReplay, withSessionLock };
}
