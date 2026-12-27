import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readBody, only, idOf, sendJson } from './workspace-ui-repair-request.ts';
import { taskLocation, loadSetup, ensure } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { restoreTask } from './task-instruction.ts';
import { progressReport } from './task-results.ts';
import { afterCommit } from './task-retire.ts';
import { pendingReview } from './task-review-resume.ts';
import { decide } from './task-commit.ts';

export async function verifyRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body));
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  const { binding, decision } = body;
  const resume = decision === 'resume-review' && typeof binding === 'string' ? binding : undefined;
  const request: { decision: 'approve' | 'reject' | 'finish' | 'repair'; binding: string } | undefined =
    (decision === 'approve' || decision === 'reject' || decision === 'finish' || decision === 'repair') && typeof binding === 'string' ? { decision, binding } : undefined;
  ensure(
    taskId &&
      typeof caller === 'string' &&
      only(body, request || resume !== undefined ? ['selection', 'taskId', 'decision', 'binding'] : body.watch === true ? ['selection', 'taskId', 'watch'] : ['selection', 'taskId']),
  );
  const current = () => library.resolve(req, body.selection);
  const project = await current();
  ensure(project && options.taskSetup !== false);
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const setup = await loadSetup(location, project);
  const host = options.taskPipeline ? restoreTask(options.taskPipeline, location, project.id, setup) : options.taskHost;
  ensure(host?.released === true);
  const progress = progressReport(location);
  // A late progress read must neither take the writer lock nor show an approval after the run has ended.
  if (body.watch === true && !progress) return sendJson(res, 200, { ok: true, result: { status: 'finished' } });
  if (progress && !request) return sendJson(res, 200, { ok: true, result: { ...progress, status: 'checking' } });
  const ctx = { location, project, setup, current, host };
  if (!lstatSync(join(location.folder, 'review.json'), { throwIfNoEntry: false })) {
    ensure(!request && host.review);
    const result = await withTaskLock(location.folder, async () => {
      ensure(!lstatSync(join(location.folder, 'review.json'), { throwIfNoEntry: false }));
      return afterCommit(ctx, await pendingReview(ctx, resume));
    }).catch(() => ({ status: 'held', reason: 'review' }));
    return sendJson(res, 200, { ok: true, result });
  }
  ensure(resume === undefined);
  const result = await withTaskLock(location.folder, async () => afterCommit(ctx, await decide(ctx, request)));
  sendJson(res, 200, { ok: true, result });
}
