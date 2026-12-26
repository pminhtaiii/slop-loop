/** Journal state is an owner projection. Store bounded identifiers, never free-form model or tool output. */
import { isObj, only } from './workspace-ui-repair-request.ts';
import { containsCredential } from './project-source.ts';
import type { Workflow } from './task-host.ts';
import { ensure } from './task-state.ts';

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,127}$/iu.test(value) && !containsCredential(value);
}
function amount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function validWorkflow(value: unknown): value is Workflow {
  if (!isObj(value) || !only(value, ['next', 'evidence', 'approval', 'budgets']) || !identifier(value.next)) return false;
  const { evidence, approval, budgets } = value;
  if (!Array.isArray(evidence) || evidence.length > 128 || !Array.from(evidence).every(identifier)) return false;
  if (
    approval !== null &&
    !(
      isObj(approval) &&
      only(approval, ['id', 'binding', 'status']) &&
      identifier(approval.id) &&
      identifier(approval.binding) &&
      (approval.status === 'pending' || approval.status === 'rejected' || approval.status === 'approved')
    )
  )
    return false;
  if (!Array.isArray(budgets) || !budgets.length || budgets.length > 32) return false;
  const names = new Set<string>();
  for (const budget of budgets) {
    if (!isObj(budget) || !only(budget, ['name', 'limit', 'consumed', 'reserved'])) return false;
    const { name, limit, consumed, reserved } = budget;
    if (!identifier(name) || names.has(name) || !amount(limit) || !amount(consumed) || !amount(reserved) || consumed + reserved > limit) return false;
    names.add(name);
  }
  return true;
}
export function workflow(value: unknown): Workflow {
  const state: unknown = structuredClone(value);
  ensure(validWorkflow(state));
  return state;
}
export function paused(state: Workflow): boolean {
  return state.approval !== null && state.approval.status !== 'approved';
}

/** No owner release changes the set of counters, raises limits or refunds a reservation. */
export function checkBudgets(previous: Workflow['budgets'] | undefined, current: Workflow['budgets']): void {
  if (!previous) return;
  ensure(previous.length === current.length);
  for (const prior of previous) {
    const next = current.find(item => item.name === prior.name);
    ensure(next && next.limit === prior.limit && next.consumed >= prior.consumed && next.consumed + next.reserved >= prior.consumed + prior.reserved);
  }
}
export function exhausted(budgets: Workflow['budgets']): boolean {
  return budgets.some(b => b.consumed + b.reserved >= b.limit);
}
