import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readBody, sendJson, only, idOf } from './workspace-ui-repair-request.ts';
import { directoryId, taskLocation, ensure } from './task-state.ts';
import { withTaskLock } from './task-lock.ts';
import { containsCredential } from './project-source.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import { continueTask } from './task-continue.ts';

export async function continueRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body) && only(body, ['selection', 'taskId', 'instruction', 'binding']));
  const { selection, instruction, binding } = body;
  const taskId = idOf(body.taskId),
    caller = req.headers['x-studio-caller'] ?? '';
  ensure(taskId && typeof caller === 'string' && typeof selection === 'string' && typeof binding === 'string');
  ensure(
    typeof instruction === 'string' && instruction.trim() && instruction.isWellFormed() && Buffer.byteLength(instruction) <= 4096 && !instruction.includes('\0') && !containsCredential(instruction),
  );
  const current = () => library.resolve(req, selection);
  const project = await current();
  ensure(project && options.taskSetup !== false && options.localDelivery?.permitted() === true);
  const location = await taskLocation(options.directory, project, caller, { taskId });
  await directoryId(location.folder, true);
  const result = await withTaskLock(
    location.folder,
    async () => {
      const offer = await readLocalDelivery(location, project);
      ensure(offer && offer.binding === binding);
      const child = await continueTask({ project, options, location, current, caller, instruction }, offer);
      const receipt = options.taskPipeline ? library.taskReceipt(selection, child.taskId, child.binding) : undefined;
      return { status: 'isolated', taskId: child.taskId, branch: child.branch, receipt };
    },
    true,
  );
  sendJson(res, 200, { ok: true, result });
}
