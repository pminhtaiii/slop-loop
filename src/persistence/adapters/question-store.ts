/** UC-04-owned, question-specific records. Schema and accounting semantics remain with the host. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { atomicWrite } from '../store.ts';
import { executeWithLockRetry } from '../lock.ts';
export interface QuestionStoreOptions {
  readonly root: string;
  readonly targetRoots: readonly string[];
  readonly quotas: Readonly<{ maxRecords: number; maxRecordBytes: number; maxTotalBytes: number }>;
  readonly validatePayload?: (value: unknown) => boolean;
}
export interface QuestionStoreRecord {
  readonly version: number;
  readonly payload: unknown;
}
export type QuestionStoreReason = 'conflict' | 'quota-exhausted' | 'store-unavailable' | 'invalid-record';
export type QuestionStoreWriteResult = { readonly ok: true; readonly value: QuestionStoreRecord } | { readonly ok: false; readonly reasonCode: QuestionStoreReason };
export interface QuestionStore {
  load(id: string): Promise<QuestionStoreRecord | null>;
  compareAndSet(id: string, expectedVersion: number, payload: unknown, options?: Readonly<{ reserveBytes?: number }>): Promise<QuestionStoreWriteResult>;
  list(input: Readonly<{ cursor?: string; limit: number }>): Promise<Readonly<{ records: readonly Readonly<{ id: string; version: number }>[]; nextCursor: string | null }>>;
}
export class QuestionStoreError extends Error {
  readonly reasonCode: QuestionStoreReason;
  constructor(reasonCode: QuestionStoreReason) {
    super('QUESTION_STORE_' + reasonCode.toUpperCase().replaceAll('-', '_'));
    this.reasonCode = reasonCode;
  }
}
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const TEMP_FILE = /^\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const checksum = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const inside = (root: string, path: string): boolean => {
  const part = relative(root, path);
  return part === '' || (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part));
};
const fail = (reason: QuestionStoreReason = 'invalid-record'): never => {
  throw new QuestionStoreError(reason);
};
const reasonOf = (error: unknown): QuestionStoreReason => (error instanceof QuestionStoreError ? error.reasonCode : error instanceof SyntaxError ? 'invalid-record' : 'store-unavailable');

function detach(value: unknown, limit: number): unknown {
  let nodes = 0;
  function visit(item: unknown, depth: number): unknown {
    if (++nodes > limit || depth > 64) return fail();
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number') return Number.isFinite(item) ? item : fail();
    if (typeof item === 'string') return Buffer.byteLength(item) <= limit ? item : fail('quota-exhausted');
    if (typeof item !== 'object' || item === null || (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item)))) return fail();
    const keys = Reflect.ownKeys(item);
    if (keys.some(key => typeof key !== 'string') || keys.length > limit) return fail();
    const descriptors = Object.getOwnPropertyDescriptors(item);
    if (Object.values(descriptors).some(desc => !('value' in desc))) return fail();
    if (Array.isArray(item)) {
      if (item.length > limit || keys.length !== item.length + 1) return fail();
      return Object.freeze(item.map(child => visit(child, depth + 1)));
    }
    const result: Record<string, unknown> = {};
    for (const key of (keys as string[]).sort()) {
      const desc = descriptors[key];
      if (!desc || !desc.enumerable) return fail();
      Object.defineProperty(result, key, { value: visit(desc.value, depth + 1), enumerable: true });
    }
    return Object.freeze(result);
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > limit) return fail('quota-exhausted');
  return result;
}

/** Reject every linked existing component, including ancestors before creating a dedicated store. */
async function safeComponents(path: string, allowMissing = false): Promise<void> {
  const absolute = resolve(path);
  const base = parse(absolute).root;
  let current = base;
  for (const part of absolute.slice(base.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = await lstat(current).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && allowMissing) return null;
      throw error;
    });
    if (!stat) return;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) return fail('store-unavailable');
    if (resolve(await realpath(current)).toLowerCase() !== resolve(current).toLowerCase()) return fail('store-unavailable');
  }
}

/** Opens one bounded regular file, refusing inode/link replacement before and after the read. */
async function readBounded(path: string, limit: number): Promise<string | null> {
  await safeComponents(dirname(path));
  const before = await lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (!before) return null;
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limit) return fail();
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1 || opened.size > limit) return fail();
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length <= limit) {
      const read = await handle.read(bytes, length, limit + 1 - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > limit) return fail();
    const after = await handle.stat();
    const current = await lstat(path);
    if (current.isSymbolicLink() || current.nlink !== 1 || current.dev !== opened.dev || current.ino !== opened.ino || after.size !== length || before.mtimeMs !== after.mtimeMs) return fail();
    await safeComponents(dirname(path));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } finally {
    await handle.close();
  }
}

function parseEnvelope(text: string, id: string, limit: number, validatePayload?: (value: unknown) => boolean): QuestionStoreRecord {
  const raw: unknown = JSON.parse(text);
  if (
    !record(raw) ||
    Object.keys(raw).sort().join(',') !== 'checksum,id,payload,schemaVersion,version' ||
    raw['schemaVersion'] !== 'question-session-store/1' ||
    raw['id'] !== id ||
    !integer(raw['version']) ||
    raw['version'] < 1
  )
    return fail();
  const payload = detach(raw['payload'], limit);
  const body = { schemaVersion: 'question-session-store/1', id, version: raw['version'], payload };
  if (raw['checksum'] !== checksum(body) || (validatePayload && !validatePayload(payload))) return fail();
  return Object.freeze({ version: raw['version'], payload });
}

/** A missing known identity fails closed; only version zero on a never-used ID creates a record. */
export async function createQuestionStore(options: QuestionStoreOptions): Promise<QuestionStore> {
  try {
    return await initialize(options);
  } catch (error) {
    throw new QuestionStoreError(reasonOf(error));
  }
}

async function initialize(options: QuestionStoreOptions): Promise<QuestionStore> {
  const { root: suppliedRoot, targetRoots, validatePayload } = options;
  const { maxRecords, maxRecordBytes, maxTotalBytes } = options.quotas;
  if (
    typeof suppliedRoot !== 'string' ||
    !isAbsolute(suppliedRoot) ||
    resolve(suppliedRoot) !== suppliedRoot ||
    !Array.isArray(targetRoots) ||
    ![maxRecords, maxRecordBytes, maxTotalBytes].every(value => integer(value) && value > 0) ||
    maxRecordBytes >= 2147483647 ||
    (validatePayload !== undefined && typeof validatePayload !== 'function')
  )
    return fail('store-unavailable');
  const root = suppliedRoot;
  await safeComponents(root, true);
  for (const target of targetRoots) {
    if (typeof target !== 'string' || !isAbsolute(target)) return fail('store-unavailable');
    await safeComponents(target);
    const physical = await realpath(target);
    if (inside(physical, root) || inside(root, physical)) return fail('store-unavailable');
  }
  const recordsDir = join(root, 'records');
  const locksDir = join(root, 'locks');
  const catalogPath = join(root, 'catalog.json');
  const existed = await lstat(root).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (!existed) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await mkdir(recordsDir, { mode: 0o700 });
    await mkdir(locksDir, { mode: 0o700 });
    const initial = { schemaVersion: 'question-session-catalog/1', ids: [] };
    const content = JSON.stringify({ ...initial, checksum: checksum(initial) });
    if (Buffer.byteLength(content) * 2 > maxTotalBytes) return fail('quota-exhausted');
    await atomicWrite(catalogPath, content);
  }
  async function guard(): Promise<void> {
    await safeComponents(root);
    for (const directory of [root, recordsDir, locksDir]) {
      const info = await lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) return fail('store-unavailable');
    }
    await safeComponents(recordsDir);
    await safeComponents(locksDir);
  }
  const catalogLimit = Math.min(maxTotalBytes, 256 + maxRecords * 168);
  interface CatalogState {
    readonly ids: readonly string[];
    readonly reservations: Readonly<Record<string, number>>;
  }
  async function readCatalog(): Promise<CatalogState> {
    const text = await readBounded(catalogPath, catalogLimit);
    if (text === null) return fail();
    const raw: unknown = JSON.parse(text);
    const keys = record(raw) ? Object.keys(raw).sort().join(',') : '';
    if (
      !record(raw) ||
      (keys !== 'checksum,ids,schemaVersion' && keys !== 'checksum,ids,reservations,schemaVersion') ||
      raw['schemaVersion'] !== 'question-session-catalog/1' ||
      !Array.isArray(raw['ids']) ||
      raw['ids'].length > maxRecords ||
      !raw['ids'].every(id => typeof id === 'string' && ID.test(id)) ||
      new Set(raw['ids']).size !== raw['ids'].length
    )
      return fail();
    const ids = raw['ids'] as string[];
    const reservations: Record<string, number> = {};
    if (keys === 'checksum,ids,reservations,schemaVersion') {
      const rawRes = raw['reservations'];
      if (!record(rawRes)) return fail();
      for (const [k, v] of Object.entries(rawRes)) {
        if (!ids.includes(k) || !integer(v) || v < 1 || v > maxRecordBytes) return fail();
        reservations[k] = v;
      }
      if (!Object.keys(reservations).length) return fail();
    }
    const expected = Object.keys(reservations).length ? { schemaVersion: 'question-session-catalog/1', ids, reservations } : { schemaVersion: 'question-session-catalog/1', ids };
    if (raw['checksum'] !== checksum(expected)) return fail();
    return { ids, reservations };
  }
  function encodeCatalog(ids: readonly string[], reservations: Readonly<Record<string, number>>): string {
    const sortedRes: Record<string, number> = {};
    for (const key of Object.keys(reservations).sort()) {
      const value = reservations[key];
      if (value && value > 0) sortedRes[key] = value;
    }
    const body = Object.keys(sortedRes).length ? { schemaVersion: 'question-session-catalog/1', ids, reservations: sortedRes } : { schemaVersion: 'question-session-catalog/1', ids };
    return JSON.stringify({ ...body, checksum: checksum(body) });
  }
  async function recoverTemp(fullPath: string): Promise<void> {
    const info = await lstat(fullPath);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) return fail();
    await unlink(fullPath);
  }
  async function inventory(ids: readonly string[]): Promise<{ totalBytes: number; catalogBytes: number; recordSizes: ReadonlyMap<string, number> }> {
    let totalBytes = 0;
    let catalogBytes = 0;
    const recordSizes = new Map<string, number>();
    const files = await opendir(root);
    for await (const entry of files) {
      if (TEMP_FILE.test(entry.name)) {
        await recoverTemp(join(root, entry.name));
        continue;
      }
      if (!['records', 'locks', 'catalog.json'].includes(entry.name)) return fail();
    }
    const directory = await opendir(recordsDir);
    let count = 0;
    for await (const entry of directory) {
      if (TEMP_FILE.test(entry.name)) {
        await recoverTemp(join(recordsDir, entry.name));
        continue;
      }
      if (++count > maxRecords || !entry.name.endsWith('.json') || !ids.includes(entry.name.slice(0, -5))) return fail();
      const info = await lstat(join(recordsDir, entry.name));
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maxRecordBytes) return fail();
      recordSizes.set(entry.name.slice(0, -5), info.size);
      totalBytes += info.size;
    }
    const lockFiles = await opendir(locksDir);
    for await (const entry of lockFiles) {
      if (entry.name !== 'question-global.lock') return fail();
      const info = await lstat(join(locksDir, entry.name));
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 4096) return fail();
      totalBytes += info.size;
    }
    const catalogStat = await lstat(catalogPath);
    catalogBytes = catalogStat.size;
    totalBytes += catalogBytes;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > maxTotalBytes) return fail('quota-exhausted');
    return { totalBytes, catalogBytes, recordSizes };
  }
  async function locked<T>(operation: () => Promise<T>): Promise<T> {
    await guard();
    return executeWithLockRetry(
      locksDir,
      'question-global',
      async () => {
        await guard();
        return operation();
      },
      { retries: 50, delayMs: 5 },
      async path => {
        if (dirname(path) !== locksDir) return fail('store-unavailable');
        await safeComponents(locksDir);
      },
    );
  }
  async function readRecord(id: string, ids: readonly string[]): Promise<QuestionStoreRecord | null> {
    if (typeof id !== 'string' || !ID.test(id)) return fail();
    const text = await readBounded(join(recordsDir, id + '.json'), maxRecordBytes);
    if (text === null) return ids.includes(id) ? fail() : null;
    if (!ids.includes(id)) return fail();
    return parseEnvelope(text, id, maxRecordBytes, validatePayload);
  }
  await guard();
  await readCatalog();
  const store: QuestionStore = {
    async load(id): Promise<QuestionStoreRecord | null> {
      try {
        return await locked(async () => {
          const catalog = await readCatalog();
          await inventory(catalog.ids);
          return readRecord(id, catalog.ids);
        });
      } catch (error) {
        throw new QuestionStoreError(reasonOf(error));
      }
    },
    async compareAndSet(id, expectedVersion, input, options): Promise<QuestionStoreWriteResult> {
      let payload: unknown;
      const reserveBytes = options?.reserveBytes ?? 0;
      try {
        if (typeof id !== 'string' || !ID.test(id) || !integer(expectedVersion) || expectedVersion === Number.MAX_SAFE_INTEGER || !integer(reserveBytes)) return fail();
        payload = detach(input, maxRecordBytes);
        if (validatePayload && !validatePayload(payload)) return fail();
      } catch (error) {
        return { ok: false, reasonCode: reasonOf(error) };
      }
      try {
        return await locked(async () => {
          const catalog = await readCatalog();
          const usage = await inventory(catalog.ids);
          const previous = await readRecord(id, catalog.ids);
          if ((previous?.version ?? 0) !== expectedVersion) return { ok: false, reasonCode: 'conflict' };
          const version = expectedVersion + 1;
          const body = { schemaVersion: 'question-session-store/1', id, version, payload };
          const content = JSON.stringify({ ...body, checksum: checksum(body) });
          const bytes = Buffer.byteLength(content);
          const projected = bytes + reserveBytes;
          if (!Number.isSafeInteger(projected) || projected > maxRecordBytes) return { ok: false, reasonCode: 'quota-exhausted' };
          const previousSize = previous ? (usage.recordSizes.get(id) ?? 0) : 0;
          const otherReserved = Object.entries(catalog.reservations).reduce((sum, [key, value]) => sum + (key === id ? 0 : value), 0);
          const nextIds = previous ? catalog.ids : [...catalog.ids, id].sort();
          const nextReservations: Record<string, number> = Object.fromEntries(Object.entries(catalog.reservations).filter(([k]) => k !== id));
          if (reserveBytes > 0) nextReservations[id] = reserveBytes;
          const catalogChanged = !previous || (catalog.reservations[id] ?? 0) !== reserveBytes;
          if (!previous && catalog.ids.length >= maxRecords) return { ok: false, reasonCode: 'quota-exhausted' };
          const catalogContent = catalogChanged ? encodeCatalog(nextIds, nextReservations) : undefined;
          const catalogSize = catalogContent ? Buffer.byteLength(catalogContent) : usage.catalogBytes;
          const diskAfter =
            reserveBytes > 0
              ? usage.totalBytes - usage.catalogBytes + catalogSize - previousSize + 2 * projected + otherReserved
              : usage.totalBytes - usage.catalogBytes + catalogSize + bytes + otherReserved;
          const diskPeak = catalogChanged ? Math.max(usage.totalBytes + catalogSize + otherReserved, diskAfter) : diskAfter;
          if (!Number.isSafeInteger(diskPeak) || diskPeak > maxTotalBytes) return { ok: false, reasonCode: 'quota-exhausted' };
          if (catalogContent) await atomicWrite(catalogPath, catalogContent);
          await guard();
          await atomicWrite(join(recordsDir, id + '.json'), content);
          await guard();
          return { ok: true, value: Object.freeze({ version, payload }) };
        });
      } catch (error) {
        return { ok: false, reasonCode: reasonOf(error) };
      }
    },
    async list(input) {
      try {
        const { cursor, limit } = input;
        if (!integer(limit) || limit < 1 || limit > 100 || (cursor !== undefined && (typeof cursor !== 'string' || !ID.test(cursor)))) return fail();
        return await locked(async () => {
          const catalog = await readCatalog();
          await inventory(catalog.ids);
          const sorted = [...catalog.ids].sort();
          const position = cursor === undefined ? 0 : sorted.indexOf(cursor) + 1;
          if (cursor !== undefined && position === 0) return fail();
          const page = sorted.slice(position, position + limit);
          const records: { id: string; version: number }[] = [];
          for (const id of page) {
            const loaded = await readRecord(id, catalog.ids);
            if (!loaded) return fail();
            records.push(Object.freeze({ id, version: loaded.version }));
          }
          return Object.freeze({ records: Object.freeze(records), nextCursor: position + page.length < sorted.length ? (page.at(-1) ?? null) : null });
        });
      } catch (error) {
        throw new QuestionStoreError(reasonOf(error));
      }
    },
  };
  return Object.freeze(store);
}
