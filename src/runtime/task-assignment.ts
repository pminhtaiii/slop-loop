/** Adapt an approved, single-batch coding turn to a private assignment.
 * The outer task lock owns all shared effects, including application to the checkpoint.
 */
import type { Assignment } from '../agents/investigator/proposal.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { TaskRun, Delta } from './task-host.ts';
import { ensure } from './task-state.ts';
import { reserveScope } from './task-assignment-scope.ts';
import { createCheckout, submit } from './task-assignment-worktree.ts';
import { savedFiles } from './project-snapshot.ts';

async function unsupported(): Promise<never> {
  throw Error('TASK_HELD');
}

export function assignedRun(ctx: TaskContext, base: Progress, run: TaskRun, assignment: Assignment, revision: string): TaskRun {
  const paths = Object.freeze([...assignment.paths]);
  return {
    scope: run.scope,
    authorize: run.authorize.bind(run),
    state: run.state.bind(run),
    async run({ events }) {
      const lease = await createCheckout(ctx, base, assignment.id, revision);
      const scope = await reserveScope(ctx, base, lease, Object.freeze([...run.scope]), paths);
      const edits = await generate(base, run, scope);
      await submit(ctx, base, lease, scope.ownership.paths, edits, scope.ownership.revision);
      await events.batch(edits);
    },
  };
}

export async function generate(base: Progress, run: TaskRun, scope: Awaited<ReturnType<typeof reserveScope>>): Promise<Delta> {
  let edits: Delta | undefined,
    closed = false;
  const files = Object.freeze(savedFiles(base.input));
  try {
    await run.run({
      files,
      ownership: scope.ownership,
      events: {
        stage: unsupported,
        verified: unsupported,
        before: unsupported,
        requestCheckpoint: unsupported,
        async batch(delta) {
          ensure(!closed && !edits);
          const proposed = Object.freeze({ ...delta });
          ensure(Object.keys(proposed).every(path => scope.ownership.paths.includes(path)) && run.authorize('batch', proposed) === true);
          scope.close();
          edits = proposed;
        },
      },
    });
  } finally {
    closed = true;
    scope.close();
  }
  ensure(edits && run.authorize('batch', edits) === true);
  return edits;
}
