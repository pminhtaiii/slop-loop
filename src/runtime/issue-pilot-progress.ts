import type { IssueProgress } from './issue-pilot-thread.ts';
import type { RepairConfig } from './issue-pilot-repair.ts';
import { idOf, isObj } from './workspace-ui-repair-request.ts';

export interface Binding {
  id: string;
  task: string;
  run: string;
}

/** Bind early activity to the registered start, never to a callback's own identity.
 * Hold at most a short burst while the read is in flight. If unavailable, rely on the final owner snapshot. */
export function issueProgress(
  config: RepairConfig,
  key: string,
  digest: string,
  signal: AbortSignal,
  emit: (event: IssueProgress) => void,
  bound?: Binding,
): {
  observe: (event: IssueProgress) => void;
  close: () => void;
  confirm: (actual: Binding) => Promise<boolean>;
} {
  let active = true;
  let admitted = bound;
  const pending: IssueProgress[] = [];
  let lookup: Promise<void> | undefined;
  async function read() {
    const mapped = await config.lookupStart(key, signal);
    if (!mapped || mapped.idempotencyKey !== key || mapped.reportDigest !== digest || !idOf(mapped.taskId) || !idOf(mapped.runId) || !idOf(mapped.experimentId)) return;
    return { id: mapped.experimentId, task: mapped.taskId, run: mapped.runId };
  }
  function matches(value: Binding | undefined, actual: Binding) {
    return value?.id === actual.id && value.task === actual.task && value.run === actual.run;
  }
  function publish(event: IssueProgress) {
    if (!signal.aborted && matches(admitted, { id: event.id, task: event.taskId, run: event.runId }) && (!isObj(event.update) || event.update['runId'] === event.runId)) emit(event);
  }
  return {
    observe(event) {
      if (!active || signal.aborted) return;
      if (admitted) return publish(event);
      if (pending.length < 32) pending.push(structuredClone(event));
      lookup ??= read().then(
        value => {
          if (!active || !value) return;
          admitted = value;
          pending.splice(0).forEach(publish);
        },
        () => {
          /* A failed early read cannot authorize display. Confirm independently at completion. */
        },
      );
    },
    close() {
      active = false;
    },
    async confirm(actual) {
      if (bound) return matches(bound, actual);
      const final = await read();
      if (signal.aborted || !matches(final, actual) || (admitted && !matches(admitted, actual))) return false;
      admitted = final;
      pending.splice(0).forEach(publish);
      return true;
    },
  };
}
