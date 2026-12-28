import { restore } from './task-live-sessions.ts';
import { approved } from './task-live-plan.ts';
import { admitProvider } from './task-live-admission.ts';
import { reservedReview } from './task-live-ledger.ts';
import { provider, reviewPrompt } from './task-live-provider.ts';
import type { Authority } from './task-live-config.ts';
import type { TaskReviewHost, ReviewCandidate, ReviewRole } from './task-review-host.ts';
import { digest } from './task-state.ts';
import { computeCanonicalSha256 as hash } from '../contracts/foundation/uc03.ts';

export function review(host: Authority, key: string, send: typeof fetch): TaskReviewHost {
  const { scope, id } = host;
  function permitted(candidate: ReviewCandidate) {
    return (
      host.current() &&
      candidate.taskId === id.taskId &&
      candidate.binding === id.binding &&
      candidate.tree === id.tree &&
      candidate.checks.id === host.approval &&
      candidate.scope.length === 1 &&
      candidate.scope[0] === scope.source
    );
  }
  function reserved({ candidate, role, operation, contextDigest }: { candidate: ReviewCandidate; role: ReviewRole; operation: string; contextDigest: string }) {
    if (!permitted(candidate)) return;
    return reservedReview(host, role, digest([id.taskId, role, operation]), contextDigest);
  }
  const reviewer: TaskReviewHost & { reserved: typeof reserved } = {
    reserved,
    model: provider(host, key, send),
    restoreSession(turn) {
      if (!permitted(turn.candidate)) return;
      const session = restore(host, turn);
      if (!session) return;
      const { role, requestId, contextDigest } = turn;
      return { role, requestId, contextDigest, model: provider(host, key, send, session), current: () => permitted(turn.candidate) && digest(restore(host, turn) ?? null) === digest(session) };
    },
    policy(candidate) {
      if (!permitted(candidate)) return;
      const { task, state, binding, decision } = approved(host, candidate.baseRevisionDigest, 'Review');
      return {
        task,
        runId: state.runId,
        authority: { taskStateVersion: 1, controlVersion: 1, epoch: 1, decisionAuthorityGeneration: 1, planDecisionRef: decision, planBindingDigest: binding },
        profile: {
          profileId: 'studio',
          profileVersion: 'v1',
          promptVersion: 'v1',
          promptDigest: hash(reviewPrompt),
          requiredConventionPaths: scope.reads,
          optionalEvidenceRefs: [],
          maxDiffBytes: 24000,
          maxContextBytes: 64000,
          maxEvidenceItems: 16,
          maxEvidenceBytes: 32000,
          maxFindings: 8,
          maxMessageBytes: 1024,
          maxOutputBytes: 16000,
          maxResponseBytes: 20000,
        },
        paths: [scope.source, scope.test],
        readMs: 12000,
      };
    },
    permitted,
    async admit(input) {
      const { candidate, role, operation, contextDigest } = input;
      if (!permitted(candidate)) return;
      const requestId = 'reservedRequestId' in input ? input.reservedRequestId : undefined;
      if (requestId !== undefined && typeof requestId !== 'string') return;
      return admitProvider(host, approved(host, candidate.baseRevisionDigest, 'Review'), role, digest([id.taskId, role, operation]), contextDigest, requestId);
    },
  };
  return reviewer;
}
