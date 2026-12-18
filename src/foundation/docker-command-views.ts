import type { CommandView } from '../contracts/foundation/uc03.ts';
import type { DockerLifecycleController } from './docker-controller.ts';
import type { WorkspaceEffectScope } from './docker-workspace-types.ts';

/** Manager-local materializations. A hit skips only the write, never measurement or authorization. */
export class CommandViews {
  readonly active = new Map<string, CommandView>();
  readonly issued = new Map<string, Set<string>>();
  readonly #bindings = new WeakMap<CommandView, string>();
  current(id: string, revision: string | undefined) {
    const view = this.active.get(id);
    if (view && revision && view.canonicalRevisionDigest !== revision) {
      this.active.delete(id);
      return null;
    }
    return view ?? null;
  }
  fence(id: string) {
    const view = this.active.get(id);
    if (view && this.isBound(view)) this.active.delete(id);
  }
  isBound(view: CommandView) {
    return this.#bindings.has(view);
  }
  async canReuse(view: CommandView, binding: string | undefined, real: DockerLifecycleController | null, operation: WorkspaceEffectScope | undefined, readers: number) {
    const current = this.active.get(view.workspaceId);
    if (binding && current && this.#bindings.get(current) === binding && current.viewDigest === view.viewDigest) {
      if (!real) return true;
      if (!real.getWorkspaceViewVolumes(view.workspaceId).includes(view.viewId) || !(await real.hasVolumeStrict(view.viewId, operation)) || this.active.get(view.workspaceId) !== current)
        throw Error('MISSING_COMMAND_VIEW');
      return true;
    }
    if (readers > 1) throw Error('COMMAND_VIEW_IN_USE');
    return false;
  }
  publish(view: CommandView, binding: string | undefined) {
    if (binding) {
      for (const entry of view.admittedFiles) Object.freeze(entry);
      Object.freeze(view.admittedFiles);
      this.#bindings.set(Object.freeze(view), binding);
    }
    const ids = this.issued.get(view.workspaceId) ?? new Set<string>();
    ids.add(view.viewId);
    this.issued.set(view.workspaceId, ids);
    this.active.set(view.workspaceId, view);
  }
}
