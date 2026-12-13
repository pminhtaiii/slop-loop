/** Test-only fixture entry. Production ports expose transitions, never seeding or raw record paths. */
import { readdir, readFile, unlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { atomicWrite, type DurableStore } from '../../../src/persistence/store.ts';
import { FileStateRecordStorage } from '../../../src/persistence/adapters/state-port-v02-file-store.ts';
import type { StateRecordKey } from '../../../src/persistence/adapters/state-port-v02-store.ts';

export type StatePortSeedRecord = {
  readonly record: StateRecordKey;
} & ({ readonly value: unknown } | { readonly text: string } | { readonly missing: true });

/** Seeds deliberately valid or invalid records under the same task lock as production transitions. */
export async function seedStatePortV02(store: DurableStore, taskId: string, records: readonly StatePortSeedRecord[]): Promise<void> {
  const storage = new FileStateRecordStorage(store);
  await storage.locked(taskId, async () => {
    for (const entry of records) {
      if ('value' in entry) await storage.write(taskId, entry.record, entry.value);
      else if ('text' in entry) await atomicWrite(storage.recordPath(taskId, entry.record), entry.text);
      else await unlink(storage.recordPath(taskId, entry.record));
    }
  });
}

export async function readStatePortSeedV02<T>(store: DurableStore, taskId: string, record: StateRecordKey): Promise<T | null> {
  const stored = await new FileStateRecordStorage(store).read(taskId, record);
  return stored === null ? null : stored.value as T;
}

/** Byte snapshots let refusal checks catch partial writes, including new records. */
export async function snapshotStatePortSeedV02(store: DurableStore): Promise<Readonly<Record<string, string>>> {
  const files: Record<string, string> = {};
  async function visit(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else files[relative(store.claimDir, path).replaceAll('\\', '/')] = await readFile(path, 'utf8');
    }
  }
  await visit(store.claimDir);
  return files;
}
