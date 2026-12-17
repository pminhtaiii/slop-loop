import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
export interface Tracked {
  readonly ownerScope: string;
  readonly selectedFetch?: typeof fetch;
  uc02Id: string | null;
  ver: number;
  taskId: string | null;
  turnId: string | null;
  clarId: string | null;
  opId: string | null;
  expired: boolean;
  active?: boolean;
  unknown?: boolean;
  questionDigest?: string;
  admissionKey?: string;
  ownerKey?: string;
  studioId?: string;
  receiptVersion?: number;
  activityId?: string;
  submissionId?: string | undefined;
}

const trackers = new WeakMap<WorkspaceActivityRegistry, Map<string, Tracked>>();
export function trackerFor(act: WorkspaceActivityRegistry): Map<string, Tracked> {
  let m = trackers.get(act);
  if (!m) trackers.set(act, (m = new Map()));
  return m;
}

// Apply these evictions synchronously after activity allocation, before any owner call.
export function questionEvictions(tracker: Map<string, Tracked>, selected: boolean): string[] | undefined {
  // Legacy sessions also acquire an owner ID alias when the session POST returns.
  let needed = tracker.size + (selected ? 1 : 2) - 256;
  for (const t of tracker.values()) if (t.active && !t.selectedFetch && !t.uc02Id) needed++;
  const keys: string[] = [];
  if (needed <= 0) return keys;
  for (const [key, t] of tracker) {
    if (t.active || (t.unknown && !t.expired)) continue;
    keys.push(key);
    if (keys.length === needed) return keys;
  }
  return undefined;
}

export function questionDigest(text: string): string {
  return createHash('sha256').update(text.normalize('NFKC').trim().replace(/\s+/gu, ' ')).digest('hex');
}

export function pendingQuestion(activity: WorkspaceActivityRegistry, scope: string, text: string, ...keys: (string | undefined)[]): boolean {
  const digest = questionDigest(text);
  return [...trackerFor(activity).values()].some(
    t => t.ownerScope === scope && t.selectedFetch && t.unknown && !t.expired && (t.questionDigest === digest || keys.some(key => key !== undefined && (t.admissionKey === key || t.ownerKey === key))),
  );
}

export interface AutoQuestionReservation {
  tracker: Map<string, Tracked>;
  sid: string;
  t: Tracked;
  ownerKey: string;
  owner: typeof fetch;
}

export function reserveAutoQuestion(
  activity: WorkspaceActivityRegistry,
  ownerScope: string,
  activityId: string,
  question: string,
  owner: typeof fetch,
  admissionKey: string,
): AutoQuestionReservation | undefined {
  const tracker = trackerFor(activity);
  const ownerKey = 'auto-' + activityId;
  const evictions = questionEvictions(tracker, true);
  if (!evictions || pendingQuestion(activity, ownerScope, question, admissionKey, ownerKey) || !activity.bindIntake(activityId, 'questions')) return undefined;
  const sid = 'qs_' + randomUUID();
  const t: Tracked = {
    ownerScope,
    admissionKey,
    ownerKey,
    questionDigest: questionDigest(question),
    studioId: sid,
    selectedFetch: owner,
    uc02Id: null,
    ver: 1,
    taskId: null,
    turnId: null,
    clarId: null,
    opId: null,
    expired: false,
    active: true,
    unknown: true,
  };
  for (const key of evictions) tracker.delete(key);
  tracker.set(sid, t);
  return { tracker, sid, t, ownerKey, owner };
}
