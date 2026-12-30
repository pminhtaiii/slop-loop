import { activeRepair, stopRepair } from './task-parallel-state.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { taskLocation, loadSetup, digest } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { decidePlan, pendingPlan } from './task-investigation.ts';
import { PlanPause } from './task-parallel-replan.ts';
import { startRun, runAndVerify } from './task-runtime.ts';
import { containsCredential } from './project-source.ts';
import { currentActivity, planActivity } from './task-activity.ts';

export async function progressRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  if (Array.isArray(body)) return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  const { taskPipeline } = options;
  if ('locale' in body && body.locale !== 'en' && body.locale !== 'vi') return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const reading = 'activity' in body;
  const fields =
    'stop' in body
      ? ['selection', 'taskId', 'stop']
      : reading
        ? ['selection', 'taskId', 'activity']
        : taskPipeline
          ? ['selection', 'taskId', 'instruction', 'receipt', 'decision', 'binding', 'locale']
          : ['selection', 'taskId'];
  const route = req.url === '/api/conversations/projects/progress' || (reading && req.url === '/api/conversations/projects/activity');
  if (req.method !== 'POST' || !route || !only(body, fields) || !taskId || typeof caller !== 'string' || typeof body.selection !== 'string')
    return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const current = () => library.resolve(req, body.selection);
  const project = await current();
  if (!project) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
  const deny = () => sendJson(res, 200, { ok: true, result: { status: 'denied' } });
  if (options.taskSetup === false || (!taskPipeline && options.taskHost?.released !== true)) return deny();
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const setup = await loadSetup(location, project);
  const start = setup.intent.start;
  if (start && options.localDelivery?.permitted() !== true) return deny();
  if ('stop' in body) return sendJson(res, 200, { ok: true, result: { status: (await stopRepair(location.folder, body.stop)) ? 'stopped' : 'denied' } });
  if (reading) {
    if (body.activity !== 'en' && body.activity !== 'vi') return deny();
    const activity = currentActivity(location, setup.intent.binding, body.activity);
    return sendJson(res, 200, {
      ok: true,
      result: { ...(activity ? { ...activity, watch: activity.watch && !!options.taskActivity?.onPlan } : { status: 'empty' }), stop: activeRepair(location.folder) },
    });
  }
  const context = { location, project, setup, current };
  let bind = () => options.taskHost;
  if (taskPipeline) {
    const { instruction, receipt } = body;
    const { binding, tree } = setup.intent;
    if (options.taskHost || receipt !== library.taskReceipt(body.selection, taskId, binding)) return deny();
    if (typeof instruction !== 'string' || !instruction.trim() || Buffer.byteLength(instruction) > 4096 || !instruction.isWellFormed() || instruction.includes('\0') || containsCredential(instruction))
      return deny();
    if (start && digest(instruction) !== start.instruction) return sendJson(res, 200, { ok: true, result: { status: 'denied', reason: 'instruction-changed' } });
    bind = () => taskPipeline.bind({ instruction, taskId, projectId: project.id, binding, tree, owner: location.owner });
  }
  const result = await withTaskLock(location.folder, async () => {
    if (!('decision' in body || 'binding' in body)) return startRun(context, bind, planActivity(location, setup.intent.binding, options.taskActivity, body.locale === 'vi' ? 'vi' : 'en'));
    const { decision, binding, instruction } = body;
    const host = bind();
    if (!host?.investigator || typeof instruction !== 'string' || typeof binding !== 'string' || (decision !== 'approve' && decision !== 'reject' && decision !== 'clarify'))
      return { status: 'denied' };
    const activity = planActivity(location, setup.intent.binding, options.taskActivity, body.locale === 'vi' ? 'vi' : 'en');
    const ctx = { ...context, host, activity };
    const result = await decidePlan(ctx, instruction, binding, decision);
    if ('status' in result) return result;
    const done = activity.approved(instruction, binding);
    try {
      return await runAndVerify(ctx, result.run, result.progress);
    } catch (error) {
      if (!(error instanceof PlanPause)) throw error;
      if (error.message === 'material') return (await pendingPlan(ctx)) ?? { status: 'held', reason: 'invalid-revision' };
      return { status: 'held', reason: error.message };
    } finally {
      done();
    }
  });
  sendJson(res, 200, { ok: true, result });
}
