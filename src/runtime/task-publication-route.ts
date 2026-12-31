import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { ensure } from './task-state.ts';
import { publication } from './task-publication-control.ts';

export async function publicationRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(
    req.method === 'POST' && !Array.isArray(body) && only(body, ['selection', 'taskId', 'intent', 'remote', 'base', 'head', 'title', 'description', 'binding', 'resolution', 'replies', 'resolutions']),
  );
  const { selection } = body;
  const caller = req.headers['x-studio-caller'] ?? '';
  const taskId = idOf(body.taskId);
  ensure(typeof selection === 'string' && typeof caller === 'string' && taskId);
  const current = () => library.resolve(req, selection);
  const project = await current();
  ensure(project);
  const result = await publication({ library, options, project, caller, taskId, selection, body, current });
  sendJson(res, 200, { ok: true, result });
}
