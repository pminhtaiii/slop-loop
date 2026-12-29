import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readBody, only, idOf, sendJson } from './workspace-ui-repair-request.ts';
import { taskLocation, loadSetup, ensure } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { restoreTask } from './task-instruction.ts';
import { finishReport, progressReport } from './task-results.ts';
import { afterCommit } from './task-retire.ts';
import { pendingReview } from './task-review-resume.ts';
import { recheck } from './task-review-recheck.ts';
import { readHistory } from './task-history.ts';
import { decide, proposalFile } from './task-commit.ts';

export async function verifyRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body));
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  const { binding, decision } = body;
  const check = decision === 'recheck' && typeof binding === 'string' ? binding : undefined;
  const resume = decision === 'resume-review' && typeof binding === 'string' ? binding : undefined;
  const request: { decision: 'approve' | 'reject' | 'finish' | 'repair'; binding: string } | undefined =
    (decision === 'approve' || decision === 'reject' || decision === 'finish' || decision === 'repair') && typeof binding === 'string' ? { decision, binding } : undefined;
  ensure(
    taskId &&
      typeof caller === 'string' &&
      only(
        body,
        request || check !== undefined || resume !== undefined ? ['selection', 'taskId', 'decision', 'binding'] : body.watch === true ? ['selection', 'taskId', 'watch'] : ['selection', 'taskId'],
      ),
  );
  const current = () => library.resolve(req, body.selection);
  const project = await current();
  ensure(project && options.taskSetup !== false);
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const setup = await loadSetup(location, project);
  if (setup.intent.start) ensure(options.localDelivery?.permitted() === true);
  const host = options.taskPipeline ? restoreTask(options.taskPipeline, location, project.id, setup) : options.taskHost;
  ensure(host?.released === true);
  const progress = progressReport(location);
  // A late progress read must neither take the writer lock nor show an approval after the run has ended.
  if (body.watch === true && !progress) return sendJson(res, 200, { ok: true, result: { status: 'finished' } });
  if (progress && !request) return sendJson(res, 200, { ok: true, result: { ...progress, status: 'checking' } });
  const ctx = { location, project, setup, current, host };

  const result = await withTaskLock(location.folder, async () => {
    if (check !== undefined) {
      try {
        return await afterCommit(ctx, await recheck(ctx, check));
      } finally {
        finishReport(location);
      }
    }
    const history = await readHistory(ctx);
    if (history.event === 'verification' && !lstatSync(join(location.folder, proposalFile(ctx, history)), { throwIfNoEntry: false })) {
      ensure(!request && host.review);
      return pendingReview(ctx, resume)
        .then(result => afterCommit(ctx, result))
        .catch(() => ({ status: 'held', reason: 'review' }));
    }
    ensure(resume === undefined);
    return afterCommit(ctx, await decide(ctx, history, request));
  });
  sendJson(res, 200, { ok: true, result });
}
