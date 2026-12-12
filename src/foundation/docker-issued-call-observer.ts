/**
 * Read-only observation of the Docker argv a provisioning capability's private transport actually issues.
 * An observer sees the frozen argv only (global `--host`/TLS options excluded) and runs after every allow, scope
 * and lifetime check, immediately before the call: it cannot grant, refuse, rescope or change an operation.
 */
export type IssuedDockerCallObserver = (args: readonly string[]) => void;

const observers = new WeakMap<object, Set<IssuedDockerCallObserver>>();

/** Reports every later call issued through `capability` to `observer`; the returned function stops it. */
export function observeIssuedDockerCalls(capability: object, observer: IssuedDockerCallObserver): () => void {
  const set = observers.get(capability) ?? new Set<IssuedDockerCallObserver>();
  set.add(observer);
  observers.set(capability, set);
  return () => {
    set.delete(observer);
  };
}

/** Reports one issued argv. A failing observer never affects the call. */
export function reportIssuedDockerCall(capability: object, args: readonly string[]): void {
  for (const observer of observers.get(capability) ?? []) {
    try {
      observer(args);
    } catch {
      // Recover: an observer is passive and must never turn an issued call into a failure.
    }
  }
}
