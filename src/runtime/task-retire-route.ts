import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Project, ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import { directRef } from './task-refs.ts';
import { admitRepository } from './task-admission.ts';
import type { RetirementHost } from './task-delivery.ts';
import type { TaskLocation } from './task-state.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { ensure, directoryId, taskLocation } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { retire } from './task-retire.ts';

export async function retireRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body) && only(body, ['selection', 'taskId', 'discard']));
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  const { discard } = body;
  ensure(taskId && typeof caller === 'string' && (discard === undefined || typeof discard === 'string'));
  const current = () => library.resolve(req, body.selection);
  const project = await current();
  ensure(project && options.taskSetup !== false);
  const location = await taskLocation(options.directory, project, caller, { taskId });
  await directoryId(location.folder, true);
  const result = await withTaskLock(location.folder, () => retireProjectTask(options, location, project, current, discard), true);
  sendJson(res, 200, { ok: true, result });
}

/** Called only while holding the task lock. The public branch and private verified ref have different parents. */
export async function retireProjectTask(
  options: ProjectOptions,
  location: TaskLocation,
  project: Project,
  current: () => Promise<Project | undefined>,
  discard?: string,
): Promise<Record<string, unknown>> {
  const context = { location, project, current, host: options.taskHost, ...(options.taskPipeline ? { pipeline: options.taskPipeline } : {}) };
  const offer = await readLocalDelivery(location, project);
  if (!offer) return retire(context, discard);
  ensure(discard === undefined);
  const { taskId, branch, commit, verified } = offer;
  const destination = { kind: 'local' as const, target: branch };
  const policy = options.localDelivery;
  const owner = options.taskHost?.retirement;
  const allowed = () => {
    if (options.taskSetup === false || !policy || options.localDelivery !== policy || !policy.permitted() || options.taskHost?.retirement !== owner) return false;
    const requested = owner?.requested(taskId);
    if (owner && (!requested || requested.kind !== 'local' || requested.target !== branch)) return false;
    return policy.cleanup ? policy.cleanup(taskId, branch, commit) === true : !!owner;
  };
  const localRetirement: RetirementHost = {
    get released() {
      return allowed() && (!owner || owner.released === true);
    },
    approved: (id, revision) => id === taskId && allowed() && owner?.approved?.(id, revision) === true,
    requested: id => (id === taskId && allowed() ? destination : undefined),
    async receipt(id) {
      ensure(id === taskId && allowed());
      return { taskId, commit: verified, status: 'confirmed', destination, reference: commit };
    },
  };
  const recheck = async () => {
    const next = await current();
    ensure(next && next.identity === project.identity && allowed());
    ensure((await readLocalDelivery(location, next))?.binding === offer.binding);
    ensure((await directRef(await admitRepository(next), branch)) === commit);
    return next;
  };
  await recheck();
  return retire({ ...context, localRetirement, current: recheck, checkpoint: () => policy?.checkpoint?.('cleanup') });
}
