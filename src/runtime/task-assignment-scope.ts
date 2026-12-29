/** One writer per checkout. The private task lock excludes other requests while
 * the in-turn claim prevents two concurrent extensions of the same revision. */
import { digest, ensure } from './task-state.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { AssignmentOwnership } from './task-host.ts';
import { eligiblePath, containsCredential } from './project-source.ts';
import { isExistingTestPath } from './real-tier-patch-receiver.ts';
import { publishRecord } from './task-durable.ts';
import { checkWriter, type Checkout } from './task-assignment-worktree.ts';
import { changedFiles } from './task-files.ts';

function allowed(paths: readonly string[], scope: readonly string[]) {
  return (
    paths.every(path => typeof path === 'string' && scope.includes(path) && eligiblePath(path) && !isExistingTestPath(path) && !containsCredential(path)) &&
    new Set(paths.map(path => path.normalize('NFC').toLowerCase())).size === paths.length
  );
}
export async function reserveScope(
  ctx: TaskContext,
  base: Progress,
  lease: Checkout,
  scope: readonly string[],
  assigned: readonly string[],
): Promise<{ ownership: AssignmentOwnership; close(): void }> {
  const policy = ctx.host.assignment;
  ensure(policy && allowed(assigned, scope));
  let paths = Object.freeze([...(policy.initial?.(assigned) ?? assigned)]);
  ensure(allowed(paths, assigned));
  let revision = digest([lease.registration, paths]);
  const { folder } = ctx.location;
  await publishRecord(folder, lease.name + '.scope.json', JSON.stringify({ paths, revision }));
  let extensions: AssignmentOwnership['extensions'] = Object.freeze([]);
  let closed = false,
    busy = false;
  const ownership: AssignmentOwnership = {
    get paths() {
      return paths;
    },
    get revision() {
      return revision;
    },
    get extensions() {
      return extensions;
    },
    async extend(prior, requested, reason) {
      if (closed || busy || prior !== revision || !Array.isArray(requested) || !requested.length || requested.length > scope.length) return false;
      if (typeof reason !== 'string' || !reason.trim() || reason.length > 512 || !reason.isWellFormed() || /\p{Cc}/u.test(reason) || containsCredential(reason)) return false;
      const more = Object.freeze([...requested]);
      const next = Object.freeze([...paths, ...more]);
      if (!allowed(next, scope)) return false;
      busy = true;
      try {
        await checkWriter(ctx, base, lease);
        if ((await changedFiles(lease.workspace, base.input)) !== 0 || closed || policy.permitted() !== true || policy.permitExtension?.(more, reason) !== true) return false;
        const entry = Object.freeze({ prior, paths: more, reason, at: new Date().toISOString() });
        const version = digest(entry);
        await publishRecord(folder, lease.name + '.extension-' + extensions.length + '.json', JSON.stringify({ entry, revision: version }));
        extensions = Object.freeze([...extensions, entry]);
        revision = version;
        paths = next;
        return true;
      } finally {
        busy = false;
      }
    },
  };
  return {
    ownership: Object.freeze(ownership),
    close() {
      closed = true;
      ensure(!busy);
    },
  };
}
