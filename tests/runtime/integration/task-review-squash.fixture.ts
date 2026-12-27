/** External Git input is prepared in the test harness. The runtime's lookup can only return its ID. */
import { execFileSync } from 'node:child_process';
import { reviewFixture } from './task-review.fixture.ts';
import type { ReviewPolicy, TaskReviewHost } from '../../../src/runtime/task-review-host.ts';

interface Proposal {
  reviewed: string;
  target: string;
  start: string;
  result: string;
}
type Mode = 'equivalent' | 'base' | 'character' | 'revision' | 'history' | 'missing' | 'drift';
interface Control {
  requirementsChanged: boolean;
  allowed: boolean;
  target?: string;
}

export async function squashFixture(mode: Mode = 'equivalent'): Promise<Awaited<ReturnType<typeof reviewFixture>> & { proposal: Proposal; external: Control }> {
  const f = await reviewFixture();
  const resolve = f.repairOwners.resolve;
  const proposal = { reviewed: '', target: '', start: '', result: '' };
  const external: Control = { requirementsChanged: false, allowed: true };
  let lookups = 0;
  const squash: ReviewPolicy['squash'] = { checks: mode === 'revision' ? 'revision' : 'tree', evidence: mode === 'history' ? 'history' : 'tree' };
  function git(input: string, ...args: string[]) {
    return execFileSync('git', args, { input, encoding: 'utf8', cwd: f.root, windowsHide: true }).trim();
  }
  function prepare(taskId: string) {
    const ref = 'refs/studio/' + taskId;
    proposal.reviewed = f.git('rev-parse', ref + '/checkpoint');
    proposal.start = f.git('rev-parse', ref + '/baseline^{tree}');
    proposal.result = f.git('rev-parse', ref + '/checkpoint^{tree}');
    let targetTree = proposal.result;
    if (mode === 'character') {
      const blob = git('fixEd\n', 'hash-object', '-w', '--stdin');
      const rows = f.git('ls-tree', targetTree).replace(/blob [a-f0-9]+\tmain\.py/u, 'blob ' + blob + '\tmain.py');
      targetTree = git(rows + '\n', 'mktree');
    }
    proposal.target = f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', 'commit-tree', targetTree, '-p', mode === 'base' ? 'HEAD' : ref + '/baseline', '-m', 'Squashed');
  }
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    if (!owner?.review) return;
    const original = owner.review;
    const review: TaskReviewHost = {
      ...original,
      model: {
        ...original.model,
        async propose(...args) {
          const result = await original.model.propose(...args);
          if (f.reviews.length === 2) prepare(id.taskId);
          return result;
        },
      },
      policy(candidate) {
        const policy = original.policy(candidate);
        if (!policy) return;
        const task = external.requirementsChanged ? { ...policy.task, goal: 'Different requirement' } : policy.task;
        return { ...policy, task, squash };
      },
      permitted: (...args) => external.allowed && original.permitted(...args),
      proposedSquash() {
        if (mode === 'missing') return;
        if (mode === 'drift' && ++lookups > 1) return proposal.reviewed;
        return external.target ?? proposal.target;
      },
    };
    return { ...owner, review };
  };
  return { ...f, proposal, external };
}
