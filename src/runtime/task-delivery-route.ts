import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readBody, idOf, only, sendJson } from './workspace-ui-repair-request.ts';
import { taskLocation, loadSetup, ensure } from './task-state.ts';
import { restoreTask } from './task-instruction.ts';
import { withTaskLock } from './task-lock.ts';
import { deliver } from './task-local-delivery.ts';
import { retireProjectTask } from './task-local-retirement.ts';

export async function deliveryRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body));
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  const { decision, binding } = body;
  const choice: { decision: 'approve' | 'reject'; binding: string } | undefined = (decision === 'approve' || decision === 'reject') && typeof binding === 'string' ? { decision, binding } : undefined;
  ensure(taskId && typeof caller === 'string' && only(body, choice ? ['selection', 'taskId', 'decision', 'binding'] : ['selection', 'taskId']));
  const current = () => library.resolve(req, body.selection);
  const project = await current();
  ensure(project && options.taskSetup !== false && options.localDelivery?.permitted() === true);
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const result = await withTaskLock(location.folder, async () => {
    const setup = await loadSetup(location, project);
    const host = options.taskPipeline ? restoreTask(options.taskPipeline, location, project.id, setup) : options.taskHost;
    ensure(host?.released && setup.intent.start);
    const outcome = await deliver({ project, host, current, location, setup }, options, choice);
    if (outcome.status !== 'delivered' || (!options.localDelivery?.cleanup && !host.retirement && !options.taskHost?.retirement)) return outcome;
    // An interrupted cleanup leaves an acknowledged delivery intact.
    const retirement = await retireProjectTask(options, location, project, current, undefined, options.taskPipeline ? host.retirement : undefined).catch(() => ({ status: 'held' }));
    return { ...outcome, retirement };
  });
  sendJson(res, 200, { ok: true, result });
}
