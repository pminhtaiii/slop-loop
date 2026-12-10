/** One selected task-lock section; uncertain writes never become ordinary refusals. */
import type { DurableStore } from '../store.ts';
import { StatePortStore } from './state-port-v02-storage.ts';
import { load, checksum, Refusal, type Binding, type Context, type Put, type Stored, type Out, type Reason, type Failure } from './workspace-authority-records.ts';
const PROTOCOL = 'selected-workspace-recovery/1';
const refused = (reason: Reason): Failure => ({ status: 'refused', reason });
export async function locked<R>(store: DurableStore, binding: Binding, step: (ctx: Context) => Promise<R>): Out<R> {
  const storage = new StatePortStore(store, binding.taskId);
  let wrote = false;
  let bound = '';
  const put: Put = async <T>(name: string, content: T): Promise<Stored<T>> => {
    const record: Stored<T> = { protocol: PROTOCOL, binding: bound, content, checksum: checksum(bound, content) };
    wrote = true;
    await storage.writeJson(storage.statePath(binding.taskId, name), record);
    return record;
  };
  try {
    return await storage.locked(binding.taskId, async () => {
      const ctx = await load(store, binding, storage, put);
      bound = ctx.bound;
      return step(ctx);
    });
  } catch (error: unknown) {
    if (wrote) return { status: 'uncertain', reason: 'write-outcome-unknown' };
    if (error instanceof Refusal) return refused(error.message as Reason);
    throw error;
  }
}

