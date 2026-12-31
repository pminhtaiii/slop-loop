/** Classify check evidence conservatively. Green here is about checks alone. */
import { ensure } from './task-state.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { positiveId, type Inventory } from './task-pr-github.ts';
import { label, type OwnerPolicy } from './task-pr-policy.ts';

interface Row {
  readonly name: string;
  readonly producer: string;
  readonly id: number;
  readonly state: string;
}

function latest(input: Inventory): Map<string, Row> {
  const jobs = new Map<string, Row>();
  function add(row: Row) {
    const previous = jobs.get(row.name);
    // check-runs?filter=latest selects GitHub's latest run. A remaining duplicate may be another suite.
    ensure(!previous || (row.producer.startsWith('status:') && previous.producer === row.producer));
    if (!previous || previous.id < row.id) jobs.set(row.name, row);
  }
  for (const item of input.runs) {
    ensure(item.head_sha === input.head && isObj(item.app));
    const name = label(item.name);
    const state = item.status === 'completed' ? label(item.conclusion) : label(item.status);
    ensure(item.status === 'completed' || ['queued', 'waiting', 'pending', 'requested', 'in_progress'].includes(state));
    add({ name, producer: 'app:' + positiveId(item.app.id), id: positiveId(item.id), state });
  }
  for (const item of input.statuses) {
    ensure(isObj(item.creator) && (item.sha === undefined || item.sha === input.head));
    const state = label(item.state);
    ensure(['success', 'pending', 'error', 'failure'].includes(state));
    add({ name: label(item.context), producer: 'status:' + positiveId(item.creator.id), id: positiveId(item.id), state });
  }
  return jobs;
}

export interface Assessment extends Record<string, unknown> {
  readonly head: string;
  readonly baseTip: string;
  readonly source?: string;
  readonly version?: number;
  readonly status: 'local-only' | 'human' | 'blocked' | 'pending' | 'unknown-ci' | 'checks-passed';
  readonly checks: readonly { name: string; state: string; required: boolean; outcome: string; producer?: string; id?: number }[];
}

export function assess(input: Inventory, policy?: OwnerPolicy): Assessment {
  const jobs = latest(input);
  const expected = new Map(policy?.checks?.map(check => [check.name, check]));
  const required = new Set(input.required.map(job => job.name));
  const names = new Set([...required, ...expected.keys(), ...jobs.keys()]);
  const checks = [...names].map(name => {
    const job = jobs.get(name);
    const rule = expected.get(name);
    const mandatory = required.has(name);
    const state = job?.state ?? 'missing';
    const producers = new Set(
      input.required
        .filter(item => item.name === name)
        .map(item => item.producer)
        .filter(Boolean),
    );
    if (rule) producers.add(rule.producer);
    if (job) producers.add(job.producer);
    ensure(producers.size <= 1);
    const optional = !mandatory && rule?.kind;
    const excluded = optional === 'excluded' && ['skipped', 'missing'].includes(state);
    const skippedReview = optional === 'unrequested-review' && state === 'skipped';
    const human = rule?.kind === 'human' || state === 'action_required';
    const outcome = excluded
      ? 'excluded'
      : skippedReview
        ? 'optional-review'
        : state === 'success'
          ? 'passed'
          : human
            ? 'human'
            : state === 'missing'
              ? 'missing'
              : ['queued', 'waiting', 'pending', 'requested', 'in_progress'].includes(state)
                ? 'running'
                : 'blocked';
    return { name, required: mandatory, state, outcome, ...(job ? { producer: job.producer, id: job.id } : {}) };
  });
  const result = { head: input.head, baseTip: input.baseTip, checks, ...(policy ? { source: policy.owner, version: policy.version } : {}) };
  if (!checks.length && !input.workflows.length && policy?.noCI && !policy.workflows?.length) return { ...result, status: 'local-only' };
  if (checks.some(c => c.outcome === 'human')) return { ...result, status: 'human' };
  if (checks.some(c => c.outcome === 'missing' || c.outcome === 'blocked')) return { ...result, status: 'blocked' };
  if (checks.some(c => c.outcome === 'running')) return { ...result, status: 'pending' };
  const known = input.workflows.every(id => policy?.workflows?.includes(id)) && (!policy?.workflows || policy.workflows.every(id => input.workflows.includes(id)));
  if (policy?.noCI || !known || !checks.some(check => check.outcome === 'passed') || (input.workflows.length && !expected.size)) return { ...result, status: 'unknown-ci' };
  return { ...result, status: 'checks-passed' };
}
