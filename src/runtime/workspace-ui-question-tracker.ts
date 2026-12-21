import { permitted } from './studio-extraction.ts';
import type { Tracked } from './studio-question-sessions.ts';
import type { buildSnap } from './workspace-ui-question-snapshot.ts';

export function recordReceipt(t: Tracked, accepted: number, opId: string, taskId: string, actId: string, submissionId?: string): Tracked {
  // Historical receipts are valid for this stream only.
  t.unknown = false;
  if (t.receiptVersion && accepted && accepted < t.receiptVersion) t = { ...t };
  Object.assign(t, { opId, taskId, receiptVersion: accepted, activityId: actId, submissionId });
  return t;
}
export function confirmTurn(t: Tracked, snap: ReturnType<typeof buildSnap>, question: string | undefined, token: string): void {
  const { sessionVersion: ver, turnId, taskId, status: st } = snap;
  const { receiptVersion: accepted, activityId: actId } = t;
  const followup = question && !question.includes(token) ? permitted(question) : undefined;
  // Only an advancing, cited turn in a thread admitted through intake can replace its repair subject.
  if (
    t.subject &&
    accepted &&
    actId &&
    followup &&
    accepted > t.ver &&
    typeof ver === 'number' &&
    ver >= accepted &&
    turnId &&
    turnId !== t.turnId &&
    st === 'completed' &&
    (snap.kind === 'answer' || snap.kind === 'answered') &&
    !snap.clarification &&
    snap.claims.length &&
    snap.citations.length
  ) {
    t.subject = { selection: t.subject.selection, activityId: actId, text: followup };
  }
  Object.assign(t, { ver, taskId, turnId, expired: false, clarId: snap.clarification?.clarificationId ?? null });
}
