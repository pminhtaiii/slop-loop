/** Test-only fixture entry. Production ports expose transitions, never seeding or raw record paths. */
import type { TaskState } from '../../../src/contracts/foundation/uc03.ts';
import type { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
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
  await withStatePortSeedV02(store, taskId, fixture => fixture.seed(records));
}

/** Keeps seeding inside one real task lock; an escaped fixture refuses after release. */
export async function withStatePortSeedV02<T>(
  store: DurableStore,
  taskId: string,
  operation: (fixture: { seed(records: readonly StatePortSeedRecord[]): Promise<void> }) => Promise<T>,
): Promise<T> {
  const storage = new FileStateRecordStorage(store);
  return storage.locked(taskId, async () => {
    let active = true;
    try {
      return await operation({
        async seed(records) {
          if (!active) throw new Error('State seed lock scope has ended');
          for (const entry of records) {
            if ('value' in entry) await storage.write(taskId, entry.record, entry.value);
            else if ('text' in entry) await atomicWrite(storage.recordPath(taskId, entry.record), entry.text);
            else await unlink(storage.recordPath(taskId, entry.record));
          }
        },
      });
    } finally {
      active = false;
    }
  });
}

/** Intercepts only this port's task writes and restores its exact property on success or failure. */
export async function withStatePortWriteFaultV02<T>(
  port: DurableStatePortV02,
  beforeWrite: (taskId: string, task: TaskState) => void | Promise<void>,
  operation: () => Promise<T>,
): Promise<T> {
  // The concrete port owns an authentic store; keep this test-only coupling here.
  const storage = (port as unknown as { statePort: StatePortStore }).statePort;
  if (!StatePortStore.isAuthentic(storage)) throw new Error('Expected authentic state port store');
  const descriptor = Object.getOwnPropertyDescriptor(storage, 'writeTask');
  const original = storage.writeTask;
  storage.writeTask = async (taskId, task) => {
    await beforeWrite(taskId, task);
    await original.call(storage, taskId, task);
  };
  try {
    return await operation();
  } finally {
    if (descriptor) Object.defineProperty(storage, 'writeTask', descriptor);
    else Reflect.deleteProperty(storage, 'writeTask');
  }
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
