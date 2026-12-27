import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { stableInput } from './project-capture.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { admitRepository } from './task-admission.ts';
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
  if (!key || typeof caller !== 'string') return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const current = () => library.resolve(req, body.selection);
  let project = await current();
  if (!project) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
  if (options.taskSetup === false) return sendJson(res, 200, { ok: true, result: { status: 'denied' } });
  if (project.head === absentHead) {
    if (!('requestId' in key) || !key.requestId) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
    project = await initializeProject(project, options, current, JSON.stringify([caller, key.requestId]));
  }
  await admitRepository(project);
  const input = await stableInput(project, current, options);
  const result = input ? await isolatedTask(project, input, options, caller, key, current) : { status: 'changed' };
  if (options.taskPipeline && 'taskId' in result && typeof body.selection === 'string') {
    const location = await taskLocation(options.directory, project, caller, { taskId: result.taskId });
    const { intent } = await loadSetup(location, project);
    const receipt = library.taskReceipt(body.selection, result.taskId, intent.binding);
    return sendJson(res, 200, { ok: true, result: { ...result, receipt } });
  }
  sendJson(res, 200, { ok: true, result });
}
