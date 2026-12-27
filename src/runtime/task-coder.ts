/** A single UC-03 patch turn over captured bytes. The trusted owner holds both provider and edit authority. */
import { isDeepStrictEqual } from 'node:util';
import type { ApplyPatchAction, TaskState } from '../contracts/foundation/uc03.ts';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { computeFileDigest } from '../foundation/docker-workspace-policy.ts';
import type { CoderProposal, CoderTurnInputV02 } from '../uc03/agent-types.ts';
import type { UC03GraphGenerationV02 } from '../uc03/graph-types-v02.ts';
import { generateV02 } from '../uc03/graph-generation.ts';
import { isExistingTestPath, planWrites } from './real-tier-patch-receiver.ts';
import type { TaskInstruction } from './task-instruction.ts';
import type { TaskFiles, Delta } from './task-host.ts';
import { ensure } from './task-state.ts';

type Patch = Extract<CoderProposal, { kind: 'propose-patch' }>;
export interface TaskCoder {
  /** Issue an approved-plan turn with repository and guarded reads bound only to these files. */
  turn(files: TaskFiles): Promise<{ generation: UC03GraphGenerationV02; input: CoderTurnInputV02 } | undefined>;
  /** Authorize this exact proposal against the current repository admission and plan. */
  grant(input: CoderTurnInputV02, proposal: Patch): Promise<ApplyPatchAction | undefined>;
}

export async function edit(
  request: TaskInstruction,
  files: TaskFiles,
  coder: TaskCoder,
  scope: readonly string[],
  permitted: () => boolean | Promise<boolean>,
  review?: NonNullable<TaskState['reviewFindings']>,
): Promise<Delta> {
  ensure(await permitted());
  const turn = await coder.turn(Object.freeze({ ...files }));
  ensure(turn && (await permitted()));
  const { generation, input } = turn;
  const { task, state } = input;
  ensure(task.taskId === request.taskId && task.repositoryId === request.projectId && task.goal === request.instruction);
  ensure(state.taskId === task.taskId && state.repositoryId === task.repositoryId && state.goal === task.goal && state.plan?.decisionRef);
  if (review) ensure(state.node === 'Repair' && input.purpose === 'propose-repair' && state.latestReviewRef === review.reviewId && isDeepStrictEqual(state.reviewFindings, review));
  else ensure(state.node === 'Patch' && input.purpose === 'propose-patch');
  // Match the host filesystem's canonical revision without giving the agent a checkout path.
  const revision = computeCanonicalSha256(
    Object.entries(files)
      .map(([path, text]) => path + '\0' + computeFileDigest(Buffer.from(text)) + '\n')
      .sort()
      .join(''),
  );
  ensure(
    state.repositoryRevisionDigest === revision &&
      task.initialRevisionDigest === revision &&
      input.evidence.every(item => Object.hasOwn(files, item.path) && item.revisionDigest === revision && files[item.path]?.includes(item.boundedExcerpt)),
  );
  ensure((generation.agentFor === undefined) !== (generation.agent === undefined));
  const agent = generation.agentFor ? generation.agentFor(input) : generation.agent;
  ensure(agent);
  const result = await generateV02(agent, input);
  ensure(result.ok && result.proposal.kind === 'propose-patch' && (await permitted()));
  const patch = result.proposal;
  ensure(patch.targetPaths.length && patch.targetPaths.every(path => scope.includes(path) && state.plan?.scopedChanges.includes(path) && Object.hasOwn(files, path) && !isExistingTestPath(path)));
  const action = await coder.grant(input, structuredClone(patch));
  ensure(action?.kind === 'apply_patch' && action.baseRevisionDigest === state.repositoryRevisionDigest && action.patchContent === patch.diff && (await permitted()));
  ensure(action.targetPaths.length === patch.targetPaths.length && patch.targetPaths.every(path => action.targetPaths.includes(path)));
  const writes = await planWrites(
    {
      async readBytes(path) {
        const text = files[path];
        ensure(Object.hasOwn(files, path) && typeof text === 'string');
        return Buffer.from(text);
      },
    },
    action,
    524288,
  );
  return Object.fromEntries(
    writes.map(op => {
      ensure(op.kind === 'write');
      return [op.path, op.content];
    }),
  );
}
