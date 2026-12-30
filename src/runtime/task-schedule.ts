import { offerStop } from './task-parallel-state.ts';
import { acknowledgeIntegration, type Continuation } from './task-parallel-journal.ts';
import { readHistory } from './task-history.ts';
/** Only generation runs outside the serial queue. Every writer gets fresh admission
 * against a verified tip, even if its sibling is still generating from an older one. */
import type { Assignment } from '../agents/investigator/proposal.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { TaskRun, Delta } from './task-host.ts';
import { parallelAllowed, type ParallelPolicy, type Schedule } from './task-parallel-host.ts';
import { generate } from './task-assignment.ts';
import { createCheckout } from './task-assignment-worktree.ts';
import { reserveScope } from './task-assignment-scope.ts';
import { publishRecord } from './task-durable.ts';
import { digest, ensure } from './task-state.ts';
import { integrate } from './task-merge.ts';
import { CheckHold } from './task-runner.ts';
import { checkedPolicy } from './task-evidence.ts';
import type { ActivityEvent } from './task-activity.ts';
import { Conflict, reserveRepair, repairCount } from './task-parallel-conflict.ts';
import { reconsider, PlanPause, rebuild } from './task-parallel-replan.ts';

function serialQueue() {
  let tail = Promise.resolve();
  return function serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = tail.then(operation);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

interface Finished {
  readonly requires?: string | null;
  readonly assignment: Assignment;
  readonly merge?: (delta: Delta) => Promise<Progress>;
  readonly delta?: Delta;
}
export function scheduleBudget(
  ctx: TaskContext,
  plan: Schedule,
  saved?: number,
): {
  revision: string;
  slots: number;
  deadline: number;
  calls: number;
  rules: { id: string; expected: ReturnType<NonNullable<ParallelPolicy['outstanding']>> }[];
  checks: ReturnType<typeof checkedPolicy>;
} {
  const policy = ctx.host.assignment?.parallel;
  const host = ctx.host.verification;
  ensure(policy && host && parallelAllowed(ctx.host));
  const checks = checkedPolicy(host);
  const slots = Math.min(2, policy.slots ?? 2);
  const timeout = policy.timeoutMs ?? plan.assignments.length * (75000 + checks.checks.length * checks.timeoutMs);
  ensure(Number.isSafeInteger(slots) && slots > 0 && Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 2147483647);
  const deadline = saved ?? plan.continuation?.deadline ?? Date.now() + timeout;

  ensure(Number.isSafeInteger(deadline) && deadline > Date.now() && (plan.continuation || deadline <= Date.now() + timeout));
  const rules = plan.assignments.map(item => ({ id: item.id, expected: structuredClone(policy.outstanding?.(item)) }));
  return { revision: plan.revision, slots, deadline, calls: policy.maxCalls, rules, checks };
}
export function scheduledRun(ctx: TaskContext, start: Progress, parent: TaskRun, plan: Schedule, recovered?: Continuation, prepared?: ReturnType<typeof scheduleBudget>): TaskRun {
  let done = false;
  return {
    scope: parent.scope,
    state: () => ({ ...parent.state(), next: done ? 'checks' : 'coder' }),
    authorize: (event, delta) => parallelAllowed(ctx.host) && parent.authorize(event, delta),
    async run({ events }) {
      const policy = ctx.host.assignment?.parallel;
      ensure(policy);
      const budget = scheduleBudget(ctx, plan, recovered?.deadline ?? prepared?.deadline);
      if (prepared) ensure(digest(prepared) === digest(budget));
      const { slots, deadline, rules, checks } = budget;
      const accepted = new Set(recovered?.accepted);
      const waiting = new Set(plan.assignments.filter(a => !accepted.has(a.id)));
      const running = new Map<Assignment, Promise<Finished>>();
      const serial = serialQueue();
      let tip = start;
      let calls = plan.continuation?.calls ?? accepted.size;
      const retained: { assignment: Assignment; tip: Pick<Progress, 'tree' | 'input'> }[] = [...(recovered?.retained ?? [])];
      let generation = 0;
      const corrections = new Map<Assignment, Conflict>();
      let closed = false;
      let sequence = 0;
      function activity(merging = false) {
        const rows: ActivityEvent['rows'][number][] = [];
        if (merging) rows.push({ role: 'merger', action: 'combine' });
        for (let index = 0; index < running.size; index++) rows.push({ role: 'coder', action: 'edit' });
        if ([...waiting].some(item => item.predecessors.some(id => !accepted.has(id)))) rows.push({ role: 'coder', action: 'wait', reason: 'dependency' });
        ctx.activity?.update({ sequence: ++sequence, rows });
      }
      const ready = () => !closed && Date.now() < deadline && parallelAllowed(ctx.host);
      if (!ready() || (waiting.size && calls >= budget.calls)) throw new PlanPause('replan-exhausted');
      if (!recovered && plan.continuation) await publishRecord(ctx.location.folder, 'schedule-' + plan.continuation.round + '.json', JSON.stringify(budget));
      ensure(ready() && policy.permitTransition?.('scheduled') !== false);
      if (recovered?.pending) {
        const { name, proof, tree, merged } = recovered.pending;
        if (merged) {
          await events.batch(merged);
          tip = (await readHistory(ctx)).progress;
        }
        ensure(ready() && tip.tree === tree && !tip.paused);
        await acknowledgeIntegration(ctx.location.folder, name, proof, tip);
      }
      if (plan.continuation) tip = await rebuild(ctx, events, tip, ctx.setup.intent, parent.scope);
      const origin = recovered ? ctx.setup.intent : tip;
      async function dispatch(assignment: Assignment) {
        const base = tip;
        const { id, objective } = assignment;
        const conflict = corrections.get(assignment);
        const revision = conflict ? digest([plan.revision, conflict.correction.evidence, base.commit]) : plan.revision;
        const turn = { id, objective, revision, base: base.commit };
        ensure(ready() && (await ctx.current()));
        if (conflict) {
          await conflict.verify();
          await reserveRepair(ctx, conflict.correction, revision);
          ctx.activity?.update({ sequence: ++sequence, rows: [{ role: 'coder', action: 'repair', evidence: 'conflict' }] });
        }
        const epoch = generation;
        const current = () => ready() && generation === epoch;
        let requires: string | null | undefined;
        const peers = plan.assignments.filter(item => item.id !== id).map(({ id, objective }) => ({ id, objective }));
        const run = await ctx.host.admit(ctx.location.taskId, ctx.project.id, {
          ...plan.approved,
          assignment: {
            ...turn,
            peers,
            reconsider: peer => {
              if (current()) requires = peer;
            },
            ...(conflict ? { correction: conflict.correction } : {}),
          },
        });
        ensure(run && digest(run.scope) === digest(parent.scope) && run.authorize('resume', {}) && digest(run.state().approval) === digest(parent.state().approval));
        const lease = await createCheckout(ctx, base, id, revision, () => tip);
        const scope = await reserveScope(ctx, base, lease, parent.scope, Object.freeze([...assignment.paths]));
        const ownership = scope.ownership;
        const writer = {
          close: scope.close,
          ownership: {
            get paths() {
              return ownership.paths;
            },
            get revision() {
              return ownership.revision;
            },
            get extensions() {
              return ownership.extensions;
            },
            extend: (...args: Parameters<typeof ownership.extend>) => serial(async () => current() && (await ownership.extend(...args))),
          },
        };
        const ordinal = ++calls;
        ensure(ready() && ordinal <= budget.calls);
        await publishRecord(ctx.location.folder, lease.name + '.dispatch.json', JSON.stringify({ turn, ordinal, schedule: digest(budget), scope: ownership.revision }));
        ensure(ready() && policy?.permitTransition?.('dispatch') !== false);
        const expected = rules.find(r => r.id === id)?.expected;
        Object.freeze(writer.ownership);
        const merge = (delta: Delta) => integrate(ctx, { base, tip, assignment, lease, ownership, delta, plan: { ...plan, revision }, checks, expected, events, run, ready: current });
        waiting.delete(assignment);
        running.set(
          assignment,
          generate(base, run, writer).then(
            delta => ({ assignment, delta, merge }),
            () => ({ assignment, ...(requires !== undefined ? { requires } : {}) }),
          ),
        );
        activity();
      }
      const finish = offerStop(
        ctx.location.folder,
        () => {
          closed = true;
        },
        serial,
      );
      try {
        while (waiting.size || running.size) {
          while (running.size < slots && calls < budget.calls) {
            const next = [...waiting].find(
              item => item.predecessors.every(id => accepted.has(id)) && [...running.keys()].every(peer => policy.independent?.(item, peer) === true && policy.independent(peer, item) === true),
            );
            if (!next) break;
            await serial(() => dispatch(next));
          }
          if (!running.size || !ready()) throw new CheckHold('runner-unavailable');
          const { assignment, delta, merge, requires } = await Promise.race(running.values());
          running.delete(assignment);
          if (!ready()) throw new CheckHold('runner-unavailable');
          if (requires !== undefined) {
            generation++;
            await Promise.allSettled(running.values());
            running.clear();
            if ((requires === null && (plan.continuation?.round ?? 0) >= 3) || ++calls > budget.calls || !ready()) throw new PlanPause('replan-exhausted');
            ctx.activity?.update({ sequence: ++sequence, rows: [{ role: 'investigator', action: 'investigate' }] });
            const next = await serial(() => reconsider(ctx, tip, plan, assignment, requires, calls, deadline));
            // Only a contiguous verified prefix has unchanged inputs by construction.
            const changed = retained.findIndex(entry => {
              const revised = next.assignments.find(item => item.id === entry.assignment.id);
              return !revised || digest(revised.predecessors) !== digest(entry.assignment.predecessors);
            });
            if (changed !== -1) {
              for (const entry of retained.splice(changed)) accepted.delete(entry.assignment.id);
              ensure(ready());
              tip = await rebuild(ctx, events, tip, retained.at(-1)?.tip ?? origin, parent.scope);
            }
            waiting.clear();
            const pending = [...corrections];
            corrections.clear();
            plan = next;
            for (const item of plan.assignments) {
              if (!accepted.has(item.id)) waiting.add(item);
              const conflict = pending.find(([old]) => old.id === item.id)?.[1];
              if (conflict) corrections.set(item, conflict);
            }
            continue;
          }
          if (!delta || !merge) throw new CheckHold('runner-unavailable');
          activity(true);
          try {
            tip = await serial(() => merge(delta));
          } catch (error) {
            if (!(error instanceof Conflict)) throw error;
            ctx.activity?.update({ sequence: ++sequence, rows: [{ role: 'merger', action: 'failed', evidence: 'conflict' }] });
            if (calls >= budget.calls || (await repairCount(ctx)) >= Math.min(3, ctx.host.correction?.limit ?? 3)) throw new PlanPause('repair-exhausted');
            corrections.set(assignment, error);
            waiting.add(assignment);
            continue;
          }
          corrections.delete(assignment);
          accepted.add(assignment.id);
          retained.push({ assignment, tip });
        }
        ensure(ready());
        done = true;
      } finally {
        finish();
        closed = true;
        await Promise.allSettled(running.values());
        await serial(async () => undefined);
      }
    },
  };
}
