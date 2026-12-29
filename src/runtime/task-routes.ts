import { startRoute } from './task-start-route.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { stableInput } from './project-capture.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { admitRepository, shallowRepository } from './task-admission.ts';
import { confirmHistory, historyOffer } from './task-fetch-history.ts';
import { isolatedTask } from './task-workspace.ts';
import { initializeProject } from './task-init.ts';
import { absentHead } from './project-source.ts';
import { loadSetup, taskLocation } from './task-state.ts';

export async function taskRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  if (req.method !== 'POST' || req.url !== '/api/conversations/projects/task' || Array.isArray(body)) return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const requestId = idOf(body.requestId),
    taskId = idOf(body.taskId);
  const caller = req.headers['x-studio-caller'] ?? '';
  const key = requestId && only(body, ['selection', 'requestId']) ? { requestId } : taskId && only(body, ['selection', 'taskId']) ? { taskId } : undefined;
  const current = () => library.resolve(req, body.selection);
  if (typeof caller !== 'string' || typeof body.selection !== 'string') return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  if (typeof body.history === 'string' && typeof body.confirm === 'boolean' && only(body, ['selection', 'history', 'confirm'])) {
    const fetched = options.taskSetup !== false && (await confirmHistory(library, options, current, body.selection, body.history, body.confirm).catch(() => false));
    return sendJson(res, 200, { ok: true, result: { status: fetched ? 'fetched' : 'history-unavailable' } });
  }
  if (requestId && 'source' in body) {
    const result = await startRoute({ library, options, caller, requestId, selection: body.selection, current }, body);
    return sendJson(res, 200, { ok: true, result });
  }
  if (!key) return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  let project = await current();
  if (!project) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
  if (options.taskSetup === false) return sendJson(res, 200, { ok: true, result: { status: 'denied' } });
  // On opted-in projects, a bare request ID cannot bypass the source decision.
  if (options.localDelivery && 'requestId' in key && project.head !== absentHead) return sendJson(res, 200, { ok: true, result: { status: 'denied' } });
  if (project.head === absentHead) {
    if (!('requestId' in key) || !key.requestId) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
    project = await initializeProject(project, options, current, JSON.stringify([caller, key.requestId]));
  }
  if (await shallowRepository(project)) {
    return sendJson(res, 200, { ok: true, result: await historyOffer(library, body.selection, project, options) });
  }
  await admitRepository(project);
  const input = await stableInput(project, current, options, options.localDelivery && 'taskId' in key ? 'survey' : 'capture');
  const result = input ? await isolatedTask(project, input, options, caller, key, current) : { status: 'changed' };
  if (options.taskPipeline && 'taskId' in result && typeof body.selection === 'string') {
    const location = await taskLocation(options.directory, project, caller, { taskId: result.taskId });
    const { intent } = await loadSetup(location, project);
    const receipt = library.taskReceipt(body.selection, result.taskId, intent.binding);
    return sendJson(res, 200, { ok: true, result: { ...result, receipt } });
  }
  sendJson(res, 200, { ok: true, result });
}
