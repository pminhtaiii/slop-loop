import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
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
  const result = await withTaskLock(
    location.folder,
    () => retire({ location, project, current, host: options.taskHost, ...(options.taskPipeline ? { pipeline: options.taskPipeline } : {}) }, discard),
    true,
  );
  sendJson(res, 200, { ok: true, result });
}
