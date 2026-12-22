/**
 * Host-scoped specialist commentary observer (`AsyncLocalStorage`).
 * Transports bounded updates through authorized run-scoped activity channels;
 * never writes free text into HTTP hint headers and never alters repair execution.
 */
import type { ProviderRequest } from '../contracts/foundation/uc03.ts';
import { withSpecialistTurn } from '../foundation/specialist-preview.ts';
import { validateCommentaryField } from './specialist-commentary.ts';
import { reportRepairUpdate } from './repair-progress.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createCommentaryTracker, type BoundCommentaryUpdate, type CommentaryTracker, type CommentaryTrackerState } from './specialist-commentary.ts';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';

const commentaryStore = new AsyncLocalStorage<CommentaryTracker>();

export function observeCommentary<T>(runId: string, emit: (update: BoundCommentaryUpdate) => void, run: (tracker: CommentaryTracker) => T, state?: CommentaryTrackerState): T {
  const tracker = createCommentaryTracker(
    runId,
    update => {
      emit(update);
      reportRepairUpdate(update);
    },
    state,
  );
  return commentaryStore.run(tracker, () => run(tracker));
}

export function currentCommentaryTracker(): CommentaryTracker | undefined {
  return commentaryStore.getStore();
}

/**
 * Emit one bound commentary update on the authorized Studio activity stream.
 * Failures to emit are ignored so a disconnected viewer never changes execution.
 */
export function emitCommentaryActivity(activity: WorkspaceActivityRegistry, activityId: string, experimentId: string | undefined, update: BoundCommentaryUpdate): void {
  const stage = update.confirmedOutcome ? 'confirmed_transition' : 'commentary';
  activity.emit(activityId, {
    kind: 'progress',
    stage,
    summary: update.text,
    ...(update.evidenceRefs.length > 0 ? { artifactRefs: update.evidenceRefs } : {}),
    optionalFields: {
      ...(experimentId ? { experimentId } : {}),
      runId: update.runId,
      role: update.role,
      speaker: update.speaker,
      turn: update.turn,
      transition: update.transition,
      purpose: update.purpose,
      eventId: update.eventId,
      fallback: update.fallback,
      confirmedOutcome: update.confirmedOutcome,
    },
  });
}

/** Scope drafts to one admitted turn. Only the review owner can settle review commentary. */
export async function observeSpecialist<T>(request: ProviderRequest, run: () => Promise<T>): Promise<T> {
  const tracker = currentCommentaryTracker();
  if (!tracker || tracker.runId !== request.runId) return run();
  const role = tracker.activeRole;
  if (!role || role === 'assistant' || role === 'runtime' || role !== (request.role === 'reviewer' ? 'reviewer' : request.purpose === 'propose-plan' ? 'investigator' : 'coder')) return run();
  const { runId, assignment, nextTurn: turn } = tracker;
  const eventId = runId + ':preview:' + assignment + ':' + turn + ':' + role;
  const identity = { role, runId, eventId, assignment, turn };
  reportRepairUpdate({ ...identity, specialistTurn: 'start' });
  let revision = 0,
    closed = false;
  const publish = (text: string) => {
    if (closed || (!revision && !text)) return;
    if (!text) closed = true;
    reportRepairUpdate({ preview: true, role, runId, eventId, assignment, turn, revision: ++revision, text });
  };
  try {
    return await withSpecialistTurn(request, publish, async scope => {
      const result = await run();
      if (typeof result === 'object' && result && 'ok' in result && result.ok === false) reportRepairUpdate({ ...identity, specialistTurn: 'interrupted' });
      if (role === 'reviewer' && scope.review !== undefined && typeof result === 'object' && result && 'status' in result && (result.status === 'accepted' || result.status === 'findings')) {
        const parsed = validateCommentaryField(scope.review);
        if (parsed.ok) tracker.onProposal({ role, proposalKind: 'final-review', commentary: parsed.value });
      }
      return result;
    });
  } finally {
    publish('');
    closed = true;
  }
}
