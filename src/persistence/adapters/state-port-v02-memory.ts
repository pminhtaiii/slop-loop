/** Instance-owned record storage. Uses the same serialized values and task locks as the file port. */
import { join, relative, sep } from 'node:path';
import { isSafeStorageId } from '../store.ts';
import type { MemoryStateRecordIO } from './state-port-v02-storage.ts';
import type { StateRecordKey } from './state-port-v02-store.ts';
import type { ControlRecordV02 } from './state-port-v02-types.ts';

export class MemoryStateRecordStorage implements MemoryStateRecordIO {
  readonly kind = 'memory' as const;
  private readonly values = new Map<string, string>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly root = join('memory-records', 'claims');

  taskDir(taskId: string): string {
    if (!isSafeStorageId(taskId)) throw new Error('Invalid state task identity');
    return join(this.root, taskId);
  }

  statePath(taskId: string, name: string): string {
    return join(this.taskDir(taskId), 'v02', name);
  }

  recordPath(taskId: string, record: StateRecordKey): string {
    if ('id' in record && !isSafeStorageId(record.id)) throw new Error('Invalid state record identity');
    if (record.kind === 'claim') return join(this.taskDir(taskId), `${record.id}.json`);
    const prefix = record.kind === 'reconciliation' ? 'recon' : record.kind;
    return this.statePath(taskId, `${prefix}${'id' in record ? `-${record.id}` : ''}.json`);
  }

  async readText(path: string): Promise<string | null> {
    return this.readTextSync(path);
  }

  readTextSync(path: string): string | null {
    return this.values.get(path) ?? null;
  }

  async writeJson(path: string, value: unknown): Promise<void> {
    this.writeJsonSync(path, value);
  }

  writeJsonSync(path: string, value: unknown): void {
    const text = JSON.stringify(value, null, 2);
    if (text === undefined) throw new Error('State record must serialize to JSON');
    this.values.set(path, text);
  }

  writeTextSync(path: string, text: string): void {
    this.values.set(path, text);
  }

  readSync(taskId: string, record: StateRecordKey): { readonly value: unknown } | null {
    const text = this.readTextSync(this.recordPath(taskId, record));
    return text === null ? null : { value: JSON.parse(text) as unknown };
  }

  async read(taskId: string, record: StateRecordKey): Promise<{ readonly value: unknown } | null> {
    return this.readSync(taskId, record);
  }

  write(taskId: string, record: StateRecordKey, value: unknown): Promise<void> {
    return this.writeJson(this.recordPath(taskId, record), value);
  }

  writeControlLockedSync(taskId: string, control: ControlRecordV02): void {
    this.writeJsonSync(this.recordPath(taskId, { kind: 'control' }), control);
  }

  listNamesSync(path: string): string[] {
    const names = new Set<string>();
    for (const key of this.values.keys()) {
      const child = relative(path, key);
      const name = child.split(sep)[0];
      if (name && child !== '..' && !child.startsWith(`..${sep}`)) names.add(name);
    }
    return [...names].sort();
  }

  async taskIds(): Promise<readonly string[]> {
    return this.listNamesSync(this.root);
  }

  async remove(path: string): Promise<void> {
    this.values.delete(path);
  }

  async locked<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    if (!isSafeStorageId(taskId)) throw new Error('Invalid state task identity');
    const prior = this.tails.get(taskId) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>(resolve => {
      release = resolve;
    });
    this.tails.set(taskId, tail);
    await prior;
    try {
      return await operation();
    } finally {
      release();
      if (this.tails.get(taskId) === tail) this.tails.delete(taskId);
    }
  }
}
