/** Confirm local destination authority independently of the HTTP transport. */
import { continuationKey } from './task-delivery-ref.ts';
import { dirname, join } from 'node:path';
import type { Project, ProjectOptions } from './project-library.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import type { Offer } from './task-local-delivery.ts';
import { exists } from './task-cleanup.ts';
import { pending } from './task-summary.ts';
import { directRef } from './task-refs.ts';
import { admitRepository } from './task-admission.ts';
import type { RetirementHost } from './task-delivery.ts';
import { digest, directoryId, ensure, loadSetup, removedSetup, type TaskLocation } from './task-state.ts';
import { restoreTask } from './task-instruction.ts';
import { retire } from './task-retire.ts';

async function retirementSetup(location: TaskLocation, project: Project, offer: Offer) {
  const { workspace, folder, owner, taskId } = location;
  if (exists(workspace)) return loadSetup(location, project);
  const key = digest([owner, await directoryId(folder, true), taskId, project.identity, project.root]);
  const plan = await pending(folder, key);
  ensure(plan?.inventory && plan.delivery?.destination.kind === 'local' && plan.delivery.destination.target === offer.branch);
  ensure(plan.delivery.reference === offer.commit && plan.verification?.commit === offer.verified);
  return removedSetup(location, project, plan.refs.baseline);
}

/** Called only while holding the task lock. The public branch and private verified ref have different parents. */
export async function retireProjectTask(
  options: ProjectOptions,
  location: TaskLocation,
  project: Project,
  current: () => Promise<Project | undefined>,
  discard?: string,
  deliveredOwner?: RetirementHost,
): Promise<Record<string, unknown>> {
  const context = { location, project, current, host: options.taskHost, ...(options.taskPipeline ? { pipeline: options.taskPipeline } : {}) };
  const offer = await readLocalDelivery(location, project);
  if (!offer) return retire(context, discard);
  ensure(discard === undefined);
  const { taskId, branch, commit, verified } = offer;
  const destination = { kind: 'local' as const, target: branch };
  const policy = options.localDelivery;
  const direct = options.taskHost?.retirement;
  const pipeline = options.taskPipeline;
  const setup = pipeline ? await retirementSetup(location, project, offer) : undefined;
  const restored = () => {
    if (!pipeline || !setup) return;
    const host = restoreTask(pipeline, location, project.id, setup);
    ensure(host?.released);
    return host.retirement;
  };
  const original = deliveredOwner ?? restored();
  // Re-read both authorities on every permission check, including interrupted cleanup.
  const grants = () => {
    ensure(options.taskSetup !== false && policy && options.localDelivery === policy && policy.permitted());
    ensure(options.taskPipeline === pipeline && options.taskHost?.retirement === direct);
    const owner = restored();
    ensure(!!owner === !!original);
    const owners = new Set([direct, original, owner].filter((value): value is RetirementHost => !!value));
    for (const authority of owners) {
      const requested = authority.requested(taskId);
      ensure(requested?.kind === 'local' && requested.target === branch);
    }
    ensure(policy.cleanup ? policy.cleanup(taskId, branch, commit) === true : owners.size > 0);
    return [...owners];
  };
  const localRetirement: RetirementHost = {
    get released() {
      return grants().every(owner => owner.released === true);
    },
    approved: (id, revision) => id === taskId && grants().every(owner => owner.released === true || owner.approved?.(id, revision) === true),
    requested: id => {
      grants();
      return id === taskId ? destination : undefined;
    },
    async receipt(id) {
      ensure(id === taskId);
      grants();
      return { taskId, commit: verified, status: 'confirmed', destination, reference: commit };
    },
  };
  const recheck = async () => {
    const next = await current();
    ensure(next && next.identity === project.identity);
    grants();
    ensure((await readLocalDelivery(location, next))?.binding === offer.binding);
    // Only an authenticated chain of explicit continuations may supersede this tip.
    const common = await admitRepository(next);
    const tip = await directRef(common, branch);
    ensure(tip);
    let prior = offer;
    const seen = new Set<string>();
    while (prior.commit !== tip) {
      ensure(!seen.has(prior.taskId));
      seen.add(prior.taskId);
      const childId = digest([location.owner, continuationKey(prior.binding)]);
      const folder = join(dirname(location.folder), childId);
      const child = await readLocalDelivery({ owner: location.owner, folder, workspace: join(folder, 'work'), taskId: childId }, next);
      ensure(child && child.previous === prior.taskId && child.branch === branch && child.parent === prior.commit);
      prior = child;
    }
    ensure((await directRef(common, branch)) === tip);
    return next;
  };
  await recheck();
  return retire({ ...context, localRetirement, current: recheck, checkpoint: () => policy?.checkpoint?.('cleanup') });
}
