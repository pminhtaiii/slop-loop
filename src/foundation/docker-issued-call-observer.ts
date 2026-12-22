/**
 * Read-only observation of the Docker argv a provisioning capability's private transport actually issues.
 * An observer sees the frozen argv only (global `--host`/TLS options excluded). A call is reported once it has passed
 * every allow, scope and lifetime check; a scope-dependent call has its scope checked again before the transport is
 * called, so an observer that closes that scope (for example by holding the lifecycle that owns it) stops that call.
 * Read-only observation calls need no scope, so an observer cannot stop them. An observer cannot otherwise
 * grant, refuse, rescope or change an operation.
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
