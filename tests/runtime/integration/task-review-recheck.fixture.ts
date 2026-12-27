import assert from 'node:assert/strict';
import { assignmentFixture } from './task-review-assign.fixture.ts';
import { createFixtureReviewerRequest, createFixtureProviderAdmissionContextV02 } from '../support/uc03/port-fixtures.ts';
import { createTestProviderAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';
import type { TaskReviewHost, ReviewRole } from '../../../src/runtime/task-review-host.ts';

import { correctionOwner } from './task-review-recheck-owner.ts';
type Scenario = 'clean' | 'cycles' | 'invalid-line' | 'stale' | 'unavailable' | 'lost' | 'invalid-id';
type Next = Parameters<NonNullable<TaskReviewHost['restoreSession']>>[0];
interface Fixture extends Awaited<ReturnType<typeof assignmentFixture>> {
  readonly turns: Next[];
  readonly diffs: string[];
  readonly corrections: string[];
}

export async function recheckFixture(scenario: Scenario = 'clean', limit = 3): Promise<Fixture> {
  const f = await assignmentFixture(limit);
  const repeated = scenario === 'cycles' || scenario === 'invalid-line';
  let current = true;
  const calls = 2 + 2 * limit;
  const maxReviewTokens = calls * 7;
  const resolve = f.repairOwners.resolve;
  const turns: Next[] = [],
    diffs: string[] = [],
    corrections: string[] = [];
  const prior = new Map<ReviewRole, { requestId: string; contextDigest: string }>();
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner?.review);
    const original = owner.review;
    const review: TaskReviewHost = {
      ...original,
      async admit(input) {
        const { role, candidate, contextDigest } = input;
        if (!corrections.length) return original.admit(input);
        assert.equal(input.previousUsage.length, f.reviews.length + turns.length);
        if (input.previousUsage.length >= calls || input.previousUsage.reduce((cost, u) => cost + u.inputTokens + u.outputTokens, 0) + 7 > maxReviewTokens) return;
        const providerRequest = createFixtureReviewerRequest({
          taskId: candidate.taskId,
          contextDigest,
          purpose: 'final-review',
          providerRequestId: 'req-' + role + '-' + candidate.sequence,
          reservationRef: 'bundle-' + role + '-' + candidate.sequence,
        });
        const context = createFixtureProviderAdmissionContextV02({ providerRequest, runnableNode: 'Review' });
        return { context, trustedContext: createTestProviderAdmissionTrustedContextV02(context) };
      },
      model: {
        ...original.model,
        async propose(...args) {
          const result = await original.model.propose(...args);
          const req = args[2];
          const role = req.providerRequestId === 'req-standards' ? 'standards' : 'spec';
          assert.ok(!prior.has(role));
          prior.set(role, { requestId: req.providerRequestId, contextDigest: req.contextDigest });
          if (repeated) {
            const findings =
              role === 'standards' ? [{ line: 1, file: 'main.py', side: 'new', severity: 'error', evidenceRef: 'criteria', message: 'First error. Impact: the caller loses its output.' }] : [];
            return { ...result, result: { proposal: { proposalId: req.providerRequestId, content: JSON.stringify({ status: findings.length ? 'findings' : 'accepted', findings }) } } };
          }
          return result;
        },
      },
      restoreSession(turn) {
        const { role, requestId, contextDigest } = turn;
        if (scenario === 'lost' && role === 'spec') return;
        assert.deepEqual(prior.get(role), { requestId, contextDigest });
        return {
          role,
          requestId,
          contextDigest,
          current: () => current,
          model: {
            provenance: 'mock',
            async propose(_state, evidence, request) {
              const diff = evidence.find(e => e.path === 'review/diff.patch')?.boundedExcerpt;
              assert.ok(diff);
              turns.push(turn);
              diffs.push(diff);
              prior.set(role, { requestId: request.providerRequestId, contextDigest: request.contextDigest });
              assert.ok(evidence.some(e => e.path === 'review/previous.json' && e.boundedExcerpt.includes(contextDigest)));
              if (scenario === 'stale') current = false;
              const dispositions = turn.findings
                .filter(f => f.severity === 'error' && (!repeated || f.line === 1))
                .map(f => ({ role, id: scenario === 'invalid-id' ? 'unknown' : f.id, resolution: 'resolved', revision: turn.candidate.revision, evidenceRef: 'history' }));
              const lines = repeated && role === 'spec' ? (corrections.length === 1 ? [1, 2] : scenario === 'invalid-line' ? [2] : []) : [];
              const findings = lines.map(line => ({
                file: 'main.py',
                line,
                side: 'new',
                severity: 'error',
                evidenceRef: 'history',
                message: 'Regression on line ' + line + '. Impact: the result is lost.',
              }));
              return {
                outcome: 'observed',
                observedUsage: { inputTokens: 5, outputTokens: 2, costUsd: 0.001 },
                result: { proposal: { proposalId: request.providerRequestId, content: JSON.stringify({ status: findings.length ? 'findings' : 'accepted', findings }) }, dispositions },
              };
            },
          },
        };
      },
    };
    return {
      ...owner,
      review,
      ...(repeated ? { correction: correctionOwner(f.assignments, f.attempts, limit) } : {}),
      async resumeChecks(checkpoint) {
        const grant = await owner.resumeChecks?.(checkpoint);
        assert.ok(grant);
        return { ...grant, state: () => checkpoint.state };
      },
      verification: {
        ...owner.verification,
        async check(req) {
          if (req.phase !== 'candidate' || req.files['main.py'] === 'fixed\n') return owner.verification.check(req);
          corrections.push(req.files['main.py'] ?? '');
          if (scenario === 'unavailable') throw Error('unavailable');
          return { identity: req.identity, recipe: req.recipe, passed: ['line'], failed: [], stable: true };
        },
      },
    };
  };
  return { ...f, turns, diffs, corrections };
}
