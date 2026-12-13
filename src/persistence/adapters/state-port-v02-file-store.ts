/** Owns the existing file layout, atomic JSON publication and strict per-task lock. */
import { readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { atomicWrite, isSafeStorageId, type DurableStore } from '../store.ts';
import { CorruptRecordError, type StateRecordKey, type StateRecordStorage } from './state-port-v02-store.ts';
import { withStrictTaskLock } from './state-port-v02-task-lock.ts';

export class FileStateRecordStorage implements StateRecordStorage {
  readonly store: DurableStore;

  constructor(store: DurableStore) {
    this.store = store;
  }

  taskDir(taskId: string): string {
    return dirname(this.store.getClaimPath(taskId, 'task'));
  }

  statePath(taskId: string, name: string): string {
    return join(this.taskDir(taskId), 'v02', name);
  }

  recordPath(taskId: string, record: StateRecordKey): string {
    if (!isSafeStorageId(taskId) || ('id' in record && !isSafeStorageId(record.id))) throw new Error('Invalid state record identity');
    switch (record.kind) {
      case 'claim':
        return this.store.getClaimPath(taskId, record.id);
      case 'task':
      case 'control':
      case 'checkpoint':
      case 'docker-lifecycle':
        return this.statePath(taskId, `${record.kind}.json`);
      case 'reconciliation':
        return this.statePath(taskId, `recon-${record.id}.json`);
      default:
        return this.statePath(taskId, `${record.kind}-${record.id}.json`);
    }
  }

  async readText(path: string): Promise<string | null> {
    return readFile(path, 'utf8').catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
  }

  async readJson<T>(path: string): Promise<T | null> {
    const text = await this.readText(path);
    if (text === null) return null;
    const value = JSON.parse(text) as T | null;
    if (value === null) throw new CorruptRecordError('Corrupted UC-03 record: present file decoded to null');
    return value;
  }

  async writeJson(path: string, value: unknown): Promise<void> {
    await atomicWrite(path, JSON.stringify(value, null, 2));
  }

  async read(taskId: string, record: StateRecordKey): Promise<{ readonly value: unknown } | null> {
    const text = await this.readText(this.recordPath(taskId, record));
    return text === null ? null : { value: JSON.parse(text) as unknown };
  }

  readSync(taskId: string, record: StateRecordKey): { readonly value: unknown } | null {
    // The synchronous transport fence fails closed on any unreadable or malformed head.
    try {
      return { value: JSON.parse(readFileSync(this.recordPath(taskId, record), 'utf8')) as unknown };
    } catch {
      return null;
    }
  }

  write(taskId: string, record: StateRecordKey, value: unknown): Promise<void> {
    return this.writeJson(this.recordPath(taskId, record), value);
  }

  async taskIds(): Promise<readonly string[]> {
    return readdir(this.store.claimDir).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
  }

  locked<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    return withStrictTaskLock(this.store, taskId, operation);
  }
}
