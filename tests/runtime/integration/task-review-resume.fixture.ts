import assert from 'node:assert/strict';
import type { ReviewRole, TaskReviewHost } from '../../../src/runtime/task-review-host.ts';
import { reviewFixture } from './task-review.fixture.ts';

export async function pauseFixture(
  firstRole: ReviewRole = 'standards',
  uncertain = false,
): Promise<Awaited<ReturnType<typeof reviewFixture>> & { control: { paused: boolean; permitted: boolean; changed: boolean }; grants: Parameters<TaskReviewHost['admit']>[0][] }> {
  const f = await reviewFixture();
  const resolve = f.repairOwners.resolve;
  const grants: Parameters<TaskReviewHost['admit']>[0][] = [];
  const control = Object.assign(f.control, { paused: true, permitted: true, changed: false });
  f.repairOwners.resolve = identity => {
    const owner = resolve(identity);
    assert.ok(owner?.review);
    const review = owner.review;
    const wrapped: TaskReviewHost = {
      ...review,
      firstRole,
      permitted: (candidate, policy) => control.permitted && review.permitted(candidate, policy),
      policy(candidate) {
        const policy = review.policy(candidate);
        if (policy && control.changed) return { ...policy, paths: ['b.py'] };
        return policy;
      },
      async admit(input) {
        grants.push(structuredClone(input));
        if (!uncertain && control.paused && input.role !== firstRole) return;
        return review.admit(input);
      },
      model: {
        ...review.model,
        async propose(...args) {
          const result = await review.model.propose(...args);
          if (uncertain && f.reviews.length === 2) throw Error('PRIVATE_TIMEOUT');
          return result;
        },
      },
    };
    return { ...owner, review: wrapped };
  };
  return { ...f, control, grants };
}
