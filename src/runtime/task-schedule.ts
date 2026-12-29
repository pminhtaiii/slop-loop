/** Only generation runs outside the serial queue. Every writer gets fresh admission
 * against a verified tip, even if its sibling is still generating from an older one. */
import type { Assignment } from '../agents/investigator/proposal.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { TaskRun, Delta } from './task-host.ts';
import { parallelAllowed, type Schedule } from './task-parallel-host.ts';
import { generate } from './task-assignment.ts';
import { createCheckout } from './task-assignment-worktree.ts';
import { reserveScope } from './task-assignment-scope.ts';
import { publishRecord } from './task-durable.ts';
import { digest, ensure } from './task-state.ts';
import { integrate } from './task-merge.ts';
import { CheckHold } from './task-runner.ts';
import { checkedPolicy } from './task-evidence.ts';
import type { ActivityEvent } from './task-activity.ts';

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
  readonly assignment: Assignment;
  readonly merge?: (delta: Delta) => Promise<Progress>;
  readonly delta?: Delta;
}
export function scheduledRun(ctx: TaskContext, start: Progress, parent: TaskRun, plan: Schedule): TaskRun {
  let done = false;
  return {
    scope: parent.scope,
    state: () => ({ ...parent.state(), next: done ? 'checks' : 'coder' }),
    authorize: (event, delta) => parallelAllowed(ctx.host) && parent.authorize(event, delta),
    async run({ events }) {
      const policy = ctx.host.assignment?.parallel;
      const host = ctx.host.verification;
      ensure(policy && host && parallelAllowed(ctx.host));
      const checks = checkedPolicy(host);
      const slots = Math.min(2, policy.slots ?? 2);
      const timeout = policy.timeoutMs ?? plan.assignments.length * (75000 + checks.checks.length * checks.timeoutMs);
      ensure(Number.isSafeInteger(slots) && slots > 0 && Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 2147483647);
      const deadline = Date.now() + timeout;
      const waiting = new Set(plan.assignments);
      const accepted = new Set<string>();
      const running = new Map<Assignment, Promise<Finished>>();
      const serial = serialQueue();
      let tip = start;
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
      const rules = plan.assignments.map(item => ({ id: item.id, expected: structuredClone(policy.outstanding?.(item)) }));
      const budget = { revision: plan.revision, slots, deadline, calls: policy.maxCalls, rules, checks };
      await publishRecord(ctx.location.folder, 'schedule.json', JSON.stringify(budget));
      async function dispatch(assignment: Assignment) {
        const base = tip;
        const { id, objective } = assignment;
        const turn = { id, objective, revision: plan.revision, base: base.commit };
        ensure(ready() && (await ctx.current()));
        const run = await ctx.host.admit(ctx.location.taskId, ctx.project.id, { ...plan.approved, assignment: turn });
        ensure(run && digest(run.scope) === digest(parent.scope) && run.authorize('resume', {}) && digest(run.state().approval) === digest(parent.state().approval));
        const lease = await createCheckout(ctx, base, id, plan.revision, () => tip);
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
            extend: (...args: Parameters<typeof ownership.extend>) => serial(async () => ready() && (await ownership.extend(...args))),
          },
        };
        const ordinal = plan.assignments.length - waiting.size + 1;
        ensure(ready() && ordinal <= budget.calls);
        await publishRecord(ctx.location.folder, lease.name + '.dispatch.json', JSON.stringify({ turn, ordinal, schedule: digest(budget), scope: ownership.revision }));
        ensure(ready());
        const expected = rules.find(r => r.id === id)?.expected;
        Object.freeze(writer.ownership);
        const merge = (delta: Delta) => integrate(ctx, { base, tip, assignment, lease, ownership, delta, plan, checks, expected, events, run, ready });
        waiting.delete(assignment);
        running.set(
          assignment,
          generate(base, run, writer).then(
            delta => ({ assignment, delta, merge }),
            () => ({ assignment }),
          ),
        );
        activity();
      }
      try {
        while (waiting.size || running.size) {
          while (running.size < slots && plan.assignments.length - waiting.size < budget.calls) {
            const next = [...waiting].find(
              item => item.predecessors.every(id => accepted.has(id)) && [...running.keys()].every(peer => policy.independent?.(item, peer) === true && policy.independent(peer, item) === true),
            );
            if (!next) break;
            await serial(() => dispatch(next));
          }
          if (!running.size || !ready()) throw new CheckHold('runner-unavailable');
          const { assignment, delta, merge } = await Promise.race(running.values());
          running.delete(assignment);
          if (!delta || !merge) throw new CheckHold('runner-unavailable');
          activity(true);
          tip = await serial(() => merge(delta));
          accepted.add(assignment.id);
        }
        done = true;
      } finally {
        closed = true;
        await Promise.allSettled(running.values());
        await serial(async () => undefined);
      }
    },
  };
}
