import assert from 'node:assert/strict';
import { assignmentFixture } from './task-review-assign.fixture.ts';

export async function overflowFixture(mode: 'count' | 'bytes'): Promise<Awaited<ReturnType<typeof assignmentFixture>>> {
  const f = await assignmentFixture();
  const resolve = f.repairOwners.resolve;
  f.repairOwners.resolve = identity => {
    const owner = resolve(identity);
    assert.ok(owner?.review);
    const { model } = owner.review;
    return {
      ...owner,
      review: {
        ...owner.review,
        model: {
          ...model,
          async propose(...args: Parameters<typeof model.propose>) {
            const reply = await model.propose(...args);
            if (reply.outcome !== 'observed') return reply;
            const proposalId = args[2].providerRequestId;
            const findings = Array.from({ length: mode === 'count' ? 9 : 8 }, (_, index) => ({
              file: 'main.py',
              line: 1,
              side: 'new',
              severity: 'error',
              evidenceRef: 'criteria',
              message: proposalId + ' issue ' + index + '. Impact: ' + (mode === 'bytes' ? 'missing result. '.repeat(59) : 'missing result.'),
            }));
            return { ...reply, result: { proposal: { proposalId, content: JSON.stringify({ status: 'findings', findings }) } } };
          },
        },
      },
    };
  };
  return f;
}
