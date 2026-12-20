/**
 * Host-scoped specialist commentary observer (`AsyncLocalStorage`).
 * Transports bounded updates through authorized run-scoped activity channels;
 * never writes free text into HTTP hint headers and never alters repair execution.
 */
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
