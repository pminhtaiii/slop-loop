/** Adapter-private record storage and locking; callers use the public port or isolated test support. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DurableStore } from '../store.ts';
import { FileStateRecordStorage } from './state-port-v02-file-store.ts';
import { CorruptRecordError, StateRecordStore, validateControlRecord, type StateRecordKey } from './state-port-v02-store.ts';
import type { StateRecordStorage } from './state-port-v02-store.ts';
import type { ControlRecordV02 } from './state-port-v02-types.ts';
export { CorruptRecordError, hasLaunchProof, isConfirmedDispatch, validateControlRecord } from './state-port-v02-store.ts';

/** Record IO substituted by the memory adapter; domain transitions remain on this facade. */
export interface MemoryStateRecordIO extends StateRecordStorage {
  readonly kind: 'memory';
  taskDir(taskId: string): string;
  statePath(taskId: string, name: string): string;
  recordPath(taskId: string, record: StateRecordKey): string;
  readText(path: string): Promise<string | null>;
  readTextSync(path: string): string | null;
  writeJson(path: string, value: unknown): Promise<void>;
  writeControlLockedSync(taskId: string, control: ControlRecordV02): void;
  listNamesSync(path: string): string[];
  remove(path: string): Promise<void>;
}

export class StatePortStore extends StateRecordStore {
  readonly #brand = true;
  private readonly files: FileStateRecordStorage | MemoryStateRecordIO;

  static isAuthentic(value: unknown): value is StatePortStore {
    return typeof value === 'object' && value !== null && #brand in value && value.files instanceof FileStateRecordStorage;
  }

  get store(): DurableStore {
    if (!(this.files instanceof FileStateRecordStorage)) throw new Error('Memory record storage has no durable store');
    return this.files.store;
  }

  constructor(store: DurableStore | MemoryStateRecordIO, taskId?: string) {
    const files = store instanceof DurableStore ? new FileStateRecordStorage(store) : store;
    super(files, taskId);
    this.files = files;
  }

  // Journal replay and companion adapters share this owner's paths and task lock.
  taskDir(taskId: string): string {
    return this.files.taskDir(taskId);
  }
  statePath(taskId: string, name: string): string {
    return this.files.statePath(taskId, name);
  }
  readText(path: string): Promise<string | null> {
    return this.files.readText(path);
  }
  async readJson<T>(path: string): Promise<T | null> {
    const text = await this.readText(path);
    if (text === null) return null;
    const value = JSON.parse(text) as T | null;
    if (value === null) throw new CorruptRecordError('Corrupted UC-03 record: present file decoded to null');
    return value;
  }
  writeJson(path: string, value: unknown): Promise<void> {
    return this.files.writeJson(path, value);
  }

  readTextSync(path: string): string | null {
    if (!(this.files instanceof FileStateRecordStorage)) return this.files.readTextSync(path);
    try {
      return readFileSync(path, 'utf8');
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  readJsonSync<T>(path: string): T | null {
    const text = this.readTextSync(path);
    return text === null ? null : (JSON.parse(text) as T);
  }

  listNamesSync(path: string): string[] {
    if (!(this.files instanceof FileStateRecordStorage)) return this.files.listNamesSync(path);
    try {
      return readdirSync(path);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  async listNames(path: string): Promise<string[]> {
    if (!(this.files instanceof FileStateRecordStorage)) return this.files.listNamesSync(path);
    return readdir(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
  }

  listClaimNames(taskId: string): Promise<string[]> {
    return this.listNames(this.taskDir(taskId));
  }

  listStateNames(taskId: string): Promise<string[]> {
    return this.listNames(dirname(this.statePath(taskId, 'x')));
  }

  listTaskIds(): Promise<readonly string[]> {
    return this.records.taskIds();
  }

  async readPersistedControl(taskId: string): Promise<ControlRecordV02 | null> {
    const stored = await this.records.read(taskId, { kind: 'control' });
    return stored === null ? null : validateControlRecord(stored.value);
  }

  hasStateRecord(taskId: string, name: string): boolean {
    const path = this.statePath(taskId, name);
    return this.files instanceof FileStateRecordStorage ? existsSync(path) : this.files.readTextSync(path) !== null;
  }

  remove(path: string): Promise<void> {
    return this.files instanceof FileStateRecordStorage ? rm(path, { force: true }) : this.files.remove(path);
  }

  async withEvidenceLock<T>(baseDir: string, lockId: string, operation: () => Promise<T>, retry = false): Promise<T> {
    if (!(this.files instanceof FileStateRecordStorage)) return this.files.locked(lockId, operation);
    const lockStore = resolve(baseDir) === resolve(this.store.baseDir) ? this.store : new DurableStore(baseDir);
    if (lockStore !== this.store) await mkdir(lockStore.lockDir, { recursive: true });
    return retry ? lockStore.withLockRetry(lockId, operation) : lockStore.withLock(lockId, operation);
  }

  /** Caller already holds the selected task lock; completes publication before that lock is released. */
  writeControlLockedSync(taskId: string, control: ControlRecordV02): void {
    this.files.writeControlLockedSync(taskId, control);
  }

  protected override readRecord<T>(taskId: string, record: StateRecordKey): Promise<T | null> {
    return this.readJson<T>(this.files.recordPath(taskId, record));
  }

  protected override writeRecord(taskId: string, record: StateRecordKey, value: unknown): Promise<void> {
    return this.writeJson(this.files.recordPath(taskId, record), value);
  }
}
