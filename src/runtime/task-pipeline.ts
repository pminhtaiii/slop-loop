/** Compose host-registered repair capabilities only. Browser input supplies no scope, budget or command. */
import type { ProjectOptions } from './project-library.ts';
import type { TaskRun, TaskHost, Workflow } from './task-host.ts';
import type { TaskIdentity, TaskInstruction } from './task-instruction.ts';
import type { VerificationHost } from './task-verify-host.ts';
import { edit, type TaskCoder } from './task-coder.ts';
import { exhausted, paused, workflow } from './task-journal.ts';
import { ensure } from './task-state.ts';
import { IsolatedChecks } from './task-runner.ts';

export interface RepairPlan extends TaskCoder, Pick<TaskRun, 'scope' | 'authorize'> {
  state(): Omit<Workflow, 'next'>;
}
export interface RepairOwner {
  readonly released: boolean;
  /** Only the registered isolated runner may execute owner-approved recipes on the supplied files. */
  readonly verification: VerificationHost;
  /** The approved plan, permissions and counters must belong to the exact instruction and captured tree. */
  admit(request: TaskInstruction): Promise<RepairPlan | undefined>;
}
export interface RepairOwners {
  /** Lookup only. No allocation, dispatch or admission at selection or verification time. */
  resolve(identity: TaskIdentity): RepairOwner | undefined;
}
function bind(owners: RepairOwners, identity: TaskIdentity, instruction?: string): TaskHost | undefined {
  const owner = owners.resolve(Object.freeze({ ...identity }));
  if (owner?.released !== true || owner.verification?.released !== true || typeof owner.verification.check !== 'function' || owner.verification.policy.retries !== 0) return;
  const verification = new IsolatedChecks(owner.verification, identity);
  const released = () => owner.released === true && verification.released;
  return {
    get released() {
      return released();
    },
    verification,
    async admit(taskId, projectId) {
      if (!instruction || taskId !== identity.taskId || projectId !== identity.projectId || !released()) return;
      const request = Object.freeze({ ...identity, instruction });
      const plan = await owner.admit(request);
      if (!plan) return;
      let next = 'coder';
      const state = () => workflow({ ...plan.state(), next });
      const permitted = () => {
        const current = state();
        return released() && !paused(current) && !exhausted(current.budgets) && current.budgets.every(b => b.reserved === 0);
      };
      if (!permitted()) return;
      const scope = Object.freeze([...plan.scope]);
      return {
        scope,
        state,
        authorize: (event, delta) => plan.authorize(event, delta),
        async run({ files, events }) {
          const delta = await edit(request, files, plan, scope, permitted);
          ensure(permitted());
          next = 'checks';
          await events.batch(delta);
        },
      };
    },
  };
}

export function composeProjects(config: ProjectOptions | undefined): ProjectOptions | undefined {
  const owners = config?.repairOwners;
  if (!config || !owners) return config;
  ensure(!config.taskHost && !config.taskPipeline);
  return {
    ...config,
    taskPipeline: {
      bind({ instruction, ...identity }) {
        return bind(owners, identity, instruction);
      },
      restore(identity) {
        return bind(owners, identity);
      },
    },
  };
}
