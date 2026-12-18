import type { CommandView } from '../contracts/foundation/uc03.ts';
import type { DockerLifecycleController } from './docker-controller.ts';
import type { DockerLifecycleController as ControllerPort, WorkspaceEffectScope } from './docker-workspace-types.ts';

/** Manager-local materializations. A hit skips only the write, never measurement or authorization. */
export class CommandViews {
  readonly active = new Map<string, CommandView>();
  readonly issued = new Map<string, Set<string>>();
  readonly #bindings = new WeakMap<CommandView, string>();
  readonly #pending = new Map<string, Promise<void>>();
  async serialize<T>(id: string, run: () => Promise<T>): Promise<T> {
    const previous = this.#pending.get(id);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    this.#pending.set(id, promise);
    try {
      if (previous) await previous;
      return await run();
    } finally {
      resolve(undefined);
      if (this.#pending.get(id) === promise) this.#pending.delete(id);
    }
  }
  current(id: string, revision: string | undefined): CommandView | null {
    const view = this.active.get(id);
    if (view && revision && view.canonicalRevisionDigest !== revision) {
      this.active.delete(id);
      return null;
    }
    return view ?? null;
  }
  fence(id: string): void {
    const view = this.active.get(id);
    if (view && this.isBound(view)) this.active.delete(id);
  }
  isBound(view: CommandView): boolean {
    return this.#bindings.has(view);
  }
  async canReuse(
    view: CommandView,
    binding: string | undefined,
    real: Pick<DockerLifecycleController, 'getWorkspaceViewVolumes' | 'measureRepositoryVolume'> | null,
    operation: WorkspaceEffectScope | undefined,
    readers: number,
  ): Promise<boolean> {
    const current = this.active.get(view.workspaceId);
    if (binding && current && this.#bindings.get(current) === binding && current.viewDigest === view.viewDigest) {
      if (new Set(view.admittedFiles.map(file => file.path.toLowerCase())).size !== view.admittedFiles.length) {
        if (readers > 1) throw Error('COMMAND_VIEW_IN_USE');
        return false;
      }
      if (!real) return true;
      try {
        if (!real.getWorkspaceViewVolumes(view.workspaceId).includes(view.viewId)) throw Error('MISSING_COMMAND_VIEW');
        const { entries } = await real.measureRepositoryVolume(view.viewId, operation);
        const expected = new Map(view.admittedFiles.map(file => [file.path, file.digest]));
        if (entries.length !== expected.size || entries.some(file => expected.get(file.path) !== file.digest) || this.active.get(view.workspaceId) !== current) throw Error('STALE_COMMAND_VIEW');
        return true;
      } catch (error) {
        if (this.active.get(view.workspaceId) === current) this.active.delete(view.workspaceId);
        throw error;
      }
    }
    if (readers > 1) throw Error('COMMAND_VIEW_IN_USE');
    return false;
  }
  publish(view: CommandView, binding: string | undefined): void {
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

/** Forward every view effect with the same authentic operation. */
export function commandViewController(real: DockerLifecycleController | null, fallback: ControllerPort, operation: WorkspaceEffectScope | undefined): ControllerPort {
  return real
    ? {
        provenance: 'real',
        createVolume: volumeId => real.createVolume(volumeId, operation),
        hasVolume: volumeId => real.hasVolume(volumeId, operation),
        removeVolume: volumeId => real.removeVolume(volumeId, operation),
        getCanonicalSnapshot: workspaceId => real.getCanonicalSnapshot(workspaceId, operation),
        materializeView: view => real.materializeView({ ...view, operation }),
      }
    : fallback;
}
