/** Compatibility facade for existing adapter modules; new operations use logical records. */
import type { DurableStore } from '../store.ts';
import { FileStateRecordStorage } from './state-port-v02-file-store.ts';
import { StateRecordStore, validateControlRecord, type StateRecordKey } from './state-port-v02-store.ts';
import type { ControlRecordV02 } from './state-port-v02-types.ts';
export { CorruptRecordError, hasLaunchProof, isConfirmedDispatch, validateControlRecord } from './state-port-v02-store.ts';

export class StatePortStore extends StateRecordStore {
  readonly #brand = true;
  private readonly files: FileStateRecordStorage;

  static isAuthentic(value: unknown): value is StatePortStore {
    return typeof value === 'object' && value !== null && #brand in value;
  }

  readonly store: DurableStore;

  constructor(store: DurableStore, taskId?: string) {
    const files = new FileStateRecordStorage(store);
    super(files, taskId);
    this.files = files;
    this.store = store;
  }

  async readPersistedControl(taskId: string): Promise<ControlRecordV02 | null> {
    const stored = await this.records.read(taskId, { kind: 'control' });
    return stored === null ? null : validateControlRecord(stored.value);
  }

  // Existing adapter-only path operations remain during the green migration batches.
  taskDir(taskId: string): string {
    return this.files.taskDir(taskId);
  }
  statePath(taskId: string, name: string): string {
    return this.files.statePath(taskId, name);
  }
  readText(path: string): Promise<string | null> {
    return this.files.readText(path);
  }
  readJson<T>(path: string): Promise<T | null> {
    return this.files.readJson<T>(path);
  }
  writeJson(path: string, value: unknown): Promise<void> {
    return this.files.writeJson(path, value);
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
