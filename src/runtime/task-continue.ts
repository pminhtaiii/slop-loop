/** One delivered revision admits at most one successor. Its exclusive directory is the durable claim. */
import { join } from 'node:path';
import type { Project, ProjectOptions } from './project-library.ts';
import { committedSnapshot, snapshot } from './project-snapshot.ts';
import { digest, ensure, taskLocation, loadSetup, type TaskLocation, type IntegrationStart, directoryId } from './task-state.ts';
import { isolatedTask } from './task-workspace.ts';
import { availableTarget, continuationKey } from './task-delivery-ref.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import type { Offer } from './task-local-delivery.ts';
import { readGit } from './project-source.ts';
import { baseline } from './task-git.ts';
import { exists } from './task-cleanup.ts';
import { pending, summary } from './task-summary.ts';
import { withWriterLock } from './task-lock.ts';

interface Request {
  project: Project;
  options: ProjectOptions;
  location: TaskLocation;
  current: () => Promise<Project | undefined>;
  caller: string;
  instruction: string;
}

/** Called with the parent task lock. Never reopen the previous workspace for writing. */
export async function continueTask({ project, options, location, current, caller, instruction }: Request, offer: Offer): Promise<{ taskId: string; branch: string; binding: string }> {
  const { taskId, owner, folder } = location;
  const { branch, commit } = offer;
  const policy = options.localDelivery;
  ensure(policy);
  if (exists(join(folder, 'retire.intent.json')) || exists(join(folder, 'retired.json'))) {
    const key = digest([owner, await directoryId(folder, true), taskId, project.identity, project.root]);
    const plan = await pending(folder, key);
    ensure(plan && plan.delivery?.reference === commit && plan.delivery.destination.target === branch && plan.verification?.commit === offer.verified);
    ensure(await summary(folder, key, taskId, plan));
  }
  return withWriterLock(join(options.directory, 'start-' + project.id + '.writer'), async () => {
    const key = { requestId: continuationKey(offer.binding) };
    const child = await taskLocation(options.directory, project, caller, key);
    ensure(!exists(child.folder));
    const validate = async () => {
      await availableTarget(project, branch, commit);
      ensure((await current())?.identity === project.identity);
      ensure((await readLocalDelivery(location, project))?.binding === offer.binding);
      ensure(options.taskSetup !== false && options.localDelivery === policy && policy.permitted() === true);
    };
    await validate();
    const input = await committedSnapshot(project, commit);
    ensure(baseline(input, '').treeId === offer.tree && (await readGit(project.root, ['rev-parse', '--verify', commit + '^{tree}'])).toString().trim() === offer.tree);
    const observed = await snapshot(project, false, 'survey');
    ensure(observed);
    const start: IntegrationStart = { source: 'delivered', branch, observed: offer.binding, checkout: digest(observed.input), instruction: digest(instruction), previous: taskId };
    await validate();
    await isolatedTask(project, input, options, caller, key, current, {
      start,
      async create(id, base) {
        ensure(id === child.taskId);
        await validate();
        await readGit(project.root, ['update-ref', '--no-deref', '--stdin'], 'verify ' + branch + ' ' + commit + '\ncreate refs/studio/' + id + '/baseline ' + base + '\n');
      },
    });
    const { intent } = await loadSetup(child, project);
    return { taskId: child.taskId, branch, binding: intent.binding };
  });
}
