/** Compose host-registered repair capabilities only. Browser input supplies no scope, budget or command. */
import type { ProjectOptions } from './project-library.ts';
import type { TaskRun, TaskHost, Workflow, ApprovedInvestigation, AssignmentOwnership } from './task-host.ts';
import type { TaskIdentity, TaskInstruction } from './task-instruction.ts';
import type { VerificationHost } from './task-verify-host.ts';
import { edit, type TaskCoder } from './task-coder.ts';
import { exhausted, paused, workflow } from './task-journal.ts';
import { ensure } from './task-state.ts';
import { IsolatedChecks } from './task-runner.ts';

export interface RepairPlan extends TaskCoder, Pick<TaskRun, 'scope' | 'authorize'> {
  takeOwnership?(ownership: AssignmentOwnership): Promise<void>;
  state(): Omit<Workflow, 'next'>;
}
type Checkpoint = Parameters<NonNullable<TaskHost['resume']>>[0];
export interface RepairOwner {
  readonly assignment?: TaskHost['assignment'];
  readonly investigator?: TaskHost['investigator'];
  readonly correction?: TaskHost['correction'];
  readonly review?: TaskHost['review'];
  readonly released: boolean;
  /** Only the registered isolated runner may execute owner-approved recipes on the supplied files. */
  readonly verification: VerificationHost;
  /** Bind the plan to this instruction and tree. Only an effect-free refusal may return undefined. */
  admit(request: TaskInstruction, approved?: ApprovedInvestigation): Promise<RepairPlan | undefined>;
  /** Revalidate the saved operation and return only its current check authority. No provider or patch capability. */
  resumeChecks?(checkpoint: Checkpoint): Promise<Pick<TaskRun, 'scope' | 'state' | 'authorize'> | undefined>;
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
  const resume = async (checkpoint: Checkpoint): Promise<TaskRun | undefined> => {
    if (!released() || checkpoint.taskId !== identity.taskId || checkpoint.projectId !== identity.projectId || checkpoint.state.next !== 'checks') return;
    const checks = await owner.resumeChecks?.(checkpoint);
    if (!checks || !released()) return;
    const state = () => {
      const current = workflow(checks.state());
      ensure(current.next === 'checks');
      return current;
    };
    return {
      scope: Object.freeze([...checks.scope]),
      state,
      authorize: (event, delta) => released() && !Object.keys(delta).length && checks.authorize(event, delta),
      async run() {
        // The durable batch already contains the edit. Only the handoff to verification remains.
        const current = state();
        ensure(released() && !paused(current) && !exhausted(current.budgets) && current.budgets.every(b => b.reserved === 0));
      },
    };
  };
  return {
    get released() {
      return released();
    },
    verification,
    ...(owner.assignment ? { assignment: owner.assignment } : {}),
    ...(owner.investigator ? { investigator: owner.investigator } : {}),
    ...(owner.correction ? { correction: owner.correction } : {}),
    ...(owner.review ? { review: owner.review } : {}),
    ...(owner.resumeChecks && instruction === undefined ? { resume } : {}),
    async admit(taskId, projectId, approved) {
      if (!instruction || taskId !== identity.taskId || projectId !== identity.projectId || !released()) return;
      const request = Object.freeze({ ...identity, instruction });
      const plan = await owner.admit(request, approved);
      if (!plan) return;
      let next = 'coder';
      const state = () => workflow({ ...plan.state(), next });
      const permitted = () => {
        const current = state();
        return released() && !paused(current) && !exhausted(current.budgets) && current.budgets.every(b => b.reserved === 0);
      };
      // An accepted plan can already hold a reservation. Keep the exclusive claim if it cannot proceed.
      ensure(permitted());
      const scope = Object.freeze([...plan.scope]);
      return {
        scope,
        state,
        authorize: (event, delta) => plan.authorize(event, delta),
        async run({ files, events, ownership }) {
          if (ownership) await plan.takeOwnership?.(ownership);
          const delta = await edit(request, files, plan, ownership?.paths ?? scope, permitted);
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
