/** Only the trusted owner may supply a request and its durable delivery record.
 * Neither of them can originate from a browser payload. */
import { containsCredential } from './project-source.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';
import { ensure } from './task-state.ts';

export interface Destination {
  readonly kind: 'local' | 'pr';
  readonly target: string;
}
export interface Delivery {
  readonly destination: Destination;
  readonly reference: string;
}
export interface RetirementHost {
  readonly released: boolean;
  approved?(taskId: string, revision: string): boolean;
  requested(taskId: string): Destination | undefined;
  receipt(taskId: string): Promise<unknown>;
}
function safe(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/u.test(value) && !containsCredential(value);
}
function destination(value: unknown): value is Destination {
  return isObj(value) && only(value, ['kind', 'target']) && (value.kind === 'pr' || value.kind === 'local') && safe(value.target);
}
export function validDelivery(value: unknown): value is Delivery {
  return isObj(value) && only(value, ['destination', 'reference']) && destination(value.destination) && safe(value.reference);
}
export async function confirmed(owner: RetirementHost, taskId: string, commit: string): Promise<Delivery | undefined> {
  const requested = structuredClone(owner.requested(taskId));
  if (!requested) return;
  const value = structuredClone(await owner.receipt(taskId));
  if (value === undefined) return;
  ensure(destination(requested) && isObj(value) && only(value, ['taskId', 'commit', 'status', 'destination', 'reference']));
  const live = owner.requested(taskId);
  ensure(value.taskId === taskId && value.commit === commit && value.status === 'confirmed' && safe(value.reference));
  for (const target of [live, value.destination]) ensure(destination(target) && target.kind === requested.kind && target.target === requested.target);
  return { destination: requested, reference: value.reference };
}
