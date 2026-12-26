import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { taskLocation, loadSetup } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { startRun } from './task-runtime.ts';

export async function progressRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  if (Array.isArray(body)) return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  if (req.method !== 'POST' || req.url !== '/api/conversations/projects/progress' || !only(body, ['selection', 'taskId']) || !taskId || typeof caller !== 'string')
    return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const current = () => library.resolve(req, body.selection);
  const project = await current();
  if (!project) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
  const host = options.taskHost;
  if (options.taskSetup === false || host?.released !== true) return sendJson(res, 200, { ok: true, result: { status: 'denied' } });
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const setup = await loadSetup(location, project);
  const result = await withTaskLock(location.folder, () => startRun({ location, project, setup, current, host }));
  sendJson(res, 200, { ok: true, result });
}
