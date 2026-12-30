import { pendingPlan } from './task-investigation.ts';
import { retire } from './task-retire.ts';
import { readLocalDelivery, receiptName } from './task-delivery-receipt.ts';
import { exists } from './task-cleanup.ts';
import { visible } from './task-discovery.ts';
import { join } from 'node:path';
import { directoryId } from './task-state.ts';
import { readRegular } from './project-source.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { taskLocation, loadSetup } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { restoreTask } from './task-instruction.ts';
import { recover, resume } from './task-resume.ts';

// Re-selecting a project can abort the browser's first inspection while the host
// still holds its lock. Wait only for another inspection, never queue a write.
const inspections = new Map<string, Promise<void>>();
async function inspectTask<T>(folder: string, read: () => Promise<T>): Promise<T> {
  const previous = inspections.get(folder);
  const { promise, resolve } = Promise.withResolvers<undefined>();
  inspections.set(folder, promise);
  try {
    await previous;
    return await withTaskLock(folder, read);
  } finally {
    resolve(undefined);
    if (inspections.get(folder) === promise) inspections.delete(folder);
  }
}

export async function recoveryRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  const continuing = req.url === '/api/conversations/projects/resume';
  const inspecting = !continuing && req.headers['x-studio-thread'] === '1';
  const caller = req.headers['x-studio-caller'] ?? '';
  if (req.method !== 'POST' || Array.isArray(body) || typeof caller !== 'string') return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const cursor = typeof body.cursor === 'string' && /^[0-9a-f]{64}$/u.test(body.cursor) ? body.cursor : undefined;
  if (('cursor' in body && !cursor) || !only(body, continuing ? ['selection', 'taskId', 'revision'] : cursor ? ['selection', 'cursor'] : ['selection', 'taskId']))
    return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const taskId = idOf(body.taskId);
  const revision = idOf(body.revision);

  const current = () => library.resolve(req, body.selection);
  const project = await current();
  if (!project) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
  if (!continuing && only(body, ['selection', 'cursor'])) return sendJson(res, 200, { ok: true, result: await visible(options.directory, project.id, caller, cursor) });
  if (!taskId || (continuing && !revision)) return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const host = options.taskHost;
  if (options.taskSetup === false) return sendJson(res, 200, { ok: true, result: { status: 'held', reason: 'permission' } });
  const location = await taskLocation(options.directory, project, caller, { taskId });
  await directoryId(location.folder, true);
  // A confirmed local result is independent of the scratch checkout and the live execution host.
  if (!continuing && exists(join(location.folder, receiptName))) {
    if (!options.localDelivery?.permitted()) return sendJson(res, 200, { ok: true, result: { status: 'held', reason: 'permission' } });
    const offer = await readLocalDelivery(location, project).catch(() => undefined);
    const result = offer && options.localDelivery.permitted() && (await current())?.identity === project.identity ? { ...offer, status: 'delivered' } : { status: 'held', reason: 'delivery' };
    return sendJson(res, 200, { ok: true, result });
  }
  if (inspecting && exists(join(location.folder, 'retire.intent.json'))) return sendJson(res, 200, { ok: true, result: { status: 'held' } });
  if (!continuing && !inspecting && (exists(join(location.folder, 'retire.intent.json')) || (host?.retirement && exists(join(location.folder, 'verified.json'))))) {
    const result = await withTaskLock(location.folder, () => retire({ location, project, current, host }), true);
    if (result.status === 'retired') return sendJson(res, 200, { ok: true, result });
  }
  const setup = await loadSetup(location, project);
  if (!continuing && !exists(join(location.folder, 'run.json')) && (await readRegular(location.folder, 'ready.json'))) {
    const receipt = options.taskPipeline && typeof body.selection === 'string' ? library.taskReceipt(body.selection, taskId, setup.intent.binding) : undefined;
    return sendJson(res, 200, { ok: true, result: { status: 'isolated', taskId, receipt } });
  }
  const locked = inspecting ? inspectTask : withTaskLock;
  const result = await locked(location.folder, async () => {
    const restored = options.taskPipeline ? restoreTask(options.taskPipeline, location, project.id, setup) : host;
    if (!restored) return { status: 'held', reason: 'permission' };
    const ctx = { location, setup, project, current, host: restored };
    if (!continuing && restored.investigator && typeof body.selection === 'string' && (!setup.intent.start || options.localDelivery?.permitted() === true)) {
      const pending = await pendingPlan(ctx);
      if (pending) return { ...pending, receipt: library.taskReceipt(body.selection, taskId, setup.intent.binding), instruction: restored.investigator.instruction };
    }
    if (continuing && revision && options.taskPipeline && restored.investigator && exists(join(location.folder, 'schedule.json'))) {
      if (setup.intent.start && options.localDelivery?.permitted() !== true) return { status: 'held', reason: 'permission' };
      const { binding, tree } = setup.intent;
      const host = options.taskPipeline.bind({ instruction: restored.investigator.instruction, owner: location.owner, taskId, binding, tree, projectId: project.id });
      if (!host) return { status: 'held', reason: 'permission' };
      return resume(
        {
          ...ctx,
          host: {
            ...restored,
            admit: host.admit.bind(host),
            get released() {
              return restored.released && host.released;
            },
          },
        },
        revision,
      );
    }
    return continuing && revision ? resume(ctx, revision) : recover(ctx, inspecting ? undefined : options);
  });
  sendJson(res, 200, { ok: true, result });
}
