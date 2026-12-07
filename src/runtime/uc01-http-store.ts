import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  readonly answers: { questionId: string; text: string }[];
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

export interface Uc01HttpStore {
  readonly loadSession: (triageId: string) => TriageSessionRecord | undefined;
  readonly saveSession: (rec: TriageSessionRecord) => void;
  readonly loadIdempotency: (key: string) => IdempotencyEntry | undefined;
  readonly saveIdempotency: (key: string, entry: IdempotencyEntry) => void;
  readonly recoverCommittedReplay: (key: string, cached: IdempotencyEntry) => unknown;
}

export function createUc01HttpStore(storeRoot: string): Uc01HttpStore {
  const sessions = new Map<string, TriageSessionRecord>();
  const idempotency = new Map<string, IdempotencyEntry>();
  const sessionsDir = join(storeRoot, 'uc01-sessions');
  const idempotencyDir = join(storeRoot, 'uc01-idempotency');

  const atomicWriteJson = (dir: string, file: string, data: unknown): void => {
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(data), 'utf8');
      renameSync(tmp, file);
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
    const cached = sessions.get(triageId);
    if (cached) return cached;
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
    const rec = parsed as unknown as TriageSessionRecord;
    sessions.set(triageId, rec);
    return rec;
  };

  const saveSession = (rec: TriageSessionRecord): void => {
    atomicWriteJson(sessionsDir, sessionPath(rec.triageId), rec);
    sessions.set(rec.triageId, rec);
  };

  const loadIdempotency = (key: string): IdempotencyEntry | undefined => {
    const cached = idempotency.get(key);
    if (cached) return cached;
    const file = idempotencyPath(key);
    if (!existsSync(file)) return undefined;
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isPlainObject(parsed) || typeof parsed['fingerprint'] !== 'string') {
      throw new Error('Corrupt idempotency receipt');
    }
    if (!('state' in parsed) && 'result' in parsed) {
      const legacyEntry: IdempotencyEntry = {
        state: 'committed',
        fingerprint: parsed['fingerprint'],
        triageId: typeof parsed['triageId'] === 'string' ? parsed['triageId'] : '',
        expectedVersion: typeof parsed['expectedVersion'] === 'number' ? parsed['expectedVersion'] : 0,
        result: parsed['result'],
      };
      idempotency.set(key, legacyEntry);
      return legacyEntry;
    }
    if (
      typeof parsed['triageId'] !== 'string' ||
      typeof parsed['expectedVersion'] !== 'number' ||
      (parsed['state'] !== 'pending' && parsed['state'] !== 'committed' && parsed['state'] !== 'retryable')
    ) {
      throw new Error('Corrupt idempotency receipt');
    }
    const entry = parsed as unknown as IdempotencyEntry;
    idempotency.set(key, entry);
    return entry;
  };

  const saveIdempotency = (key: string, entry: IdempotencyEntry): void => {
    atomicWriteJson(idempotencyDir, idempotencyPath(key), entry);
    idempotency.set(key, entry);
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

  return { loadSession, saveSession, loadIdempotency, saveIdempotency, recoverCommittedReplay };
}
