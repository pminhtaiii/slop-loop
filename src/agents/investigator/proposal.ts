/** Reject untrusted model and saved output before it can reach the approval view. */
import { isCanonicalRelativePath, isProtectedPath } from '../../contracts/foundation/uc03.ts';

export interface Fix {
  readonly diagnosis: string;
  readonly strategy: string;
  readonly suspectedCauseLocations: readonly string[];
  readonly scopedChanges: readonly string[];
}
export interface Assignment {
  readonly id: string;
  readonly objective: string;
  readonly paths: readonly string[];
  readonly checks: readonly string[];
  readonly predecessors: readonly string[];
  readonly independentOf?: readonly string[];
}
export interface Proposal {
  readonly fixPlan: Fix;
  readonly executionPlan: readonly Assignment[];
}

function fields(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k));
}
function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 512 && value.isWellFormed() && !/[\p{Cc}\p{Cf}<>]/u.test(value);
}
function strings(list: unknown, allowed: readonly string[]): list is string[] {
  return Array.isArray(list) && list.length > 0 && list.length <= allowed.length && new Set(list).size === list.length && list.every(item => allowed.includes(item));
}
export function validateProposal(raw: unknown, scope: readonly string[], checks: readonly string[]): Proposal | undefined {
  if (!fields(raw, ['fixPlan', 'executionPlan']) || !fields(raw.fixPlan, ['diagnosis', 'strategy', 'suspectedCauseLocations', 'scopedChanges'])) return;
  const { diagnosis, strategy, suspectedCauseLocations, scopedChanges } = raw.fixPlan;
  if (
    !text(diagnosis) ||
    !text(strategy) ||
    !strings(scopedChanges, scope) ||
    scopedChanges.some(path => !isCanonicalRelativePath(path) || isProtectedPath(path)) ||
    !strings(suspectedCauseLocations, scopedChanges)
  )
    return;

  if (!Array.isArray(raw.executionPlan) || !raw.executionPlan.length || raw.executionPlan.length > 64) return;
  const executionPlan: Assignment[] = [];
  const ids = new Set<string>();
  for (const item of raw.executionPlan) {
    const value: unknown = item;
    const keys = ['id', 'objective', 'paths', 'checks', 'predecessors'];
    if (!fields(value, keys) && !fields(value, [...keys, 'independentOf'])) return;
    const { id, objective, paths, checks: required, predecessors, independentOf } = value;
    if (!identifier(id) || ids.has(id) || !text(objective) || !strings(paths, scopedChanges) || !strings(required, checks)) return;
    if (!Array.isArray(predecessors) || predecessors.length >= raw.executionPlan.length || !predecessors.every(identifier) || new Set(predecessors).size !== predecessors.length) return;
    ids.add(id);
    if (
      independentOf !== undefined &&
      (!Array.isArray(independentOf) || independentOf.length >= raw.executionPlan.length || !independentOf.every(identifier) || new Set(independentOf).size !== independentOf.length)
    )
      return;
    executionPlan.push({ id, objective, paths, checks: required, predecessors, ...(independentOf ? { independentOf } : {}) });
  }
  if (!scopedChanges.every(path => executionPlan.some(item => item.paths.includes(path))) || !checks.every(check => executionPlan.some(item => item.checks.includes(check)))) return;
  if (executionPlan.some(item => item.predecessors.some(p => !ids.has(p)))) return;
  const visited = new Map<string, Set<string>>();
  while (visited.size < ids.size) {
    const ready = executionPlan.find(item => !visited.has(item.id) && item.predecessors.every(p => visited.has(p)));
    if (!ready) return;
    const ancestors = new Set(ready.predecessors);
    for (const id of ready.predecessors) for (const prior of visited.get(id) ?? []) ancestors.add(prior);
    visited.set(ready.id, ancestors);
  }
  for (const item of executionPlan) {
    for (const peer of item.independentOf ?? []) {
      if (peer === item.id || !ids.has(peer) || visited.get(item.id)?.has(peer) || visited.get(peer)?.has(item.id)) return;
    }
  }
  return { fixPlan: { diagnosis, strategy, suspectedCauseLocations, scopedChanges }, executionPlan };
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(value);
}
