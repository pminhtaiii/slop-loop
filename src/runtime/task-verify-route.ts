import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readBody, only, idOf, sendJson } from './workspace-ui-repair-request.ts';
import { taskLocation, loadSetup, ensure } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { progressReport } from './task-results.ts';
import { afterCommit } from './task-retire.ts';
import { decide } from './task-commit.ts';

export async function verifyRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body));
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  const { binding, decision } = body;
  const request: { decision: 'approve' | 'reject' | 'finish'; binding: string } | undefined =
    (decision === 'approve' || decision === 'reject' || decision === 'finish') && typeof binding === 'string' ? { decision, binding } : undefined;
  ensure(
    taskId && typeof caller === 'string' && only(body, request ? ['selection', 'taskId', 'decision', 'binding'] : body.watch === true ? ['selection', 'taskId', 'watch'] : ['selection', 'taskId']),
  );
  const current = () => library.resolve(req, body.selection);
  const project = await current();
  ensure(project && options.taskSetup !== false);
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const setup = await loadSetup(location, project);
  const host = options.taskPipeline
    ? options.taskPipeline.restore?.({ taskId, projectId: project.id, owner: location.owner, binding: setup.intent.binding, tree: setup.intent.tree })
    : options.taskHost;
  ensure(host?.released === true);
  const progress = progressReport(location);
  // A late progress read must neither take the writer lock nor show an approval after the run has ended.
  if (body.watch === true && !progress) return sendJson(res, 200, { ok: true, result: { status: 'finished' } });
  if (progress && !request) return sendJson(res, 200, { ok: true, result: { ...progress, status: 'checking' } });
  ensure(lstatSync(join(location.folder, 'review.json'), { throwIfNoEntry: false }));
  const ctx = { location, project, setup, current, host };
  const result = await withTaskLock(location.folder, async () => afterCommit(ctx, await decide(ctx, request)));
  sendJson(res, 200, { ok: true, result });
}
