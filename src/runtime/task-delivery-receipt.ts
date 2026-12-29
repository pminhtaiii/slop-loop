/** Store only admitted local changes and verified evidence. The completed record survives scratch retirement. */
import { isObj } from './workspace-ui-repair-request.ts';
import { readRegular } from './project-source.ts';
import { ensure, digest, localPolicy, directoryId, type TaskLocation } from './task-state.ts';
import type { Project } from './project-library.ts';
import type { Offer } from './task-local-delivery.ts';

export const decisionName = 'delivery.intent.json';
export const receiptName = 'delivery.json';
export const maxIntent = 32 * 1024 * 1024;
export function acknowledgment(offer: Offer, intent: string, authority: 'approve' | typeof localPolicy): string {
  return JSON.stringify({
    operation: offer.binding,
    taskId: offer.taskId,
    projectId: offer.projectId,
    parent: offer.parent,
    branch: offer.branch,
    tree: offer.tree,
    commit: offer.commit,
    ...(authority === localPolicy ? { policy: digest(intent) } : { approval: digest(intent) }),
  });
}

/** Call only with the authenticated task location. A receipt establishes a past delivery, not current branch ownership. */
export async function readLocalDelivery(location: TaskLocation, project: Project): Promise<Offer | undefined> {
  const { folder, owner, taskId } = location;
  await directoryId(folder, true);
  const receipt = await readRegular(folder, receiptName);
  if (!receipt) return;
  const bytes = await readRegular(folder, decisionName, maxIntent);
  ensure(bytes);
  const intent = bytes.toString();
  const value: unknown = JSON.parse(intent);
  ensure(isObj(value) && JSON.stringify(value) === intent && value.owner === owner && value.identity === project.identity);
  ensure(value.decision === 'approve' || value.decision === localPolicy);
  const offer = value.offer;
  ensure(isObj(offer) && offer.taskId === taskId && offer.projectId === project.id);
  if (value.decision === localPolicy) ensure(typeof offer.sourceBranch === 'string' && /^refs\/heads\/[^\s\0]+$/u.test(offer.sourceBranch));
  if (offer.source === 'delivered') {
    ensure(typeof offer.previous === 'string' && /^[a-f0-9]{64}$/u.test(offer.previous) && offer.previous !== taskId);
    ensure(typeof offer.branch === 'string' && /^refs\/heads\/studio\/[a-f0-9]{64}$/u.test(offer.branch));
  } else ensure(offer.previous === undefined && offer.branch === 'refs/heads/studio/' + taskId);
  for (const id of [offer.commit, offer.tree, offer.parent, offer.verified, offer.reviewed, offer.capture]) ensure(typeof id === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(id));
  ensure(typeof offer.binding === 'string' && /^[a-f0-9]{64}$/u.test(offer.binding));
  // The private receipt pins the exact bytes of the validated proposal including all nested evidence.
  const result = offer as Offer;
  ensure(acknowledgment(result, intent, value.decision) === receipt.toString());
  return result;
}
