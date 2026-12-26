import { projectDisposal, projectOwnerLimit } from './project-questions.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { buildSnap } from './workspace-ui-question-snapshot.ts';
import { isObj, unwrap } from './workspace-ui-repair-request.ts';

export interface Subject {
  readonly text: string;
  readonly selection: string;
  readonly activityId: string;
  claimed?: string;
}
export async function currentSubject(t: Tracked, url: string, token: string): Promise<boolean> {
  const { uc02Id: sid, taskId, opId, turnId, ver, selectedFetch } = t;
  if (!sid || !taskId || !opId || !turnId || !selectedFetch || t.unknown || t.active || t.expired || t.clarId) return false;
  const origin = new URL(url).origin;
  const get = async (path: string) => {
    const reply = await selectedFetch(origin + '/api/uc02/' + path, { headers: { origin, 'x-operator-token': token }, method: 'GET', redirect: 'error', signal: AbortSignal.timeout(120000) });
    return reply.ok ? unwrap(await reply.json()) : undefined;
  };
  const state = await get('sessions/' + encodeURIComponent(sid));
  if (!state || state['sessionId'] !== sid || state['expired'] || state['closed'] || state['sessionVersion'] !== ver || ('turnId' in state && state['turnId'] !== turnId)) return false;
  const op = await get('operations/' + encodeURIComponent(opId));
  if (
    !op ||
    op['sessionId'] !== sid ||
    op['taskId'] !== taskId ||
    op['operationId'] !== opId ||
    op['turnId'] !== turnId ||
    op['sessionVersion'] !== ver ||
    op['status'] !== 'completed' ||
    !isObj(op['result'])
  )
    return false;
  const snap = buildSnap(sid, ver, false, taskId, turnId, 'completed', op['result'], token);
  return (
    (snap.kind === 'answered' || snap.kind === 'answer') &&
    !snap.clarification &&
    snap.claims.length > 0 &&
    snap.citations.length > 0 &&
    t.activityId === t.subject?.activityId &&
    t.opId === opId &&
    t.ver === ver
  );
}
export interface Tracked {
  subject?: Subject;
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
  recovering?: boolean;
  readers?: number;
  unknown?: boolean;
  questionDigest?: string;
  admissionKey?: string;
  ownerKey?: string;
  studioId?: string;
  receiptVersion?: number;
  activityId?: string;
  submissionId?: string | undefined;
}

export function sessionExpired(status: number, code: string | undefined, unknownSelectedRead = false): boolean {
  // UC-02 reads report missing sessions with 404. SESSION_CLOSED is a command conflict.
  if (status === 404 && code === 'SESSION_NOT_FOUND') return true;
  return !unknownSelectedRead && ((status === 410 && code === 'SESSION_EXPIRED') || (status === 409 && code === 'SESSION_CLOSED'));
}

const trackers = new WeakMap<WorkspaceActivityRegistry, Map<string, Tracked>>();
export function trackerFor(act: WorkspaceActivityRegistry): Map<string, Tracked> {
  let m = trackers.get(act);
  if (!m) trackers.set(act, (m = new Map()));
  return m;
}

// Apply these evictions synchronously after activity allocation, before any owner call.
export function questionEvictions(tracker: Map<string, Tracked>, selected: boolean, existing?: Tracked, owner?: typeof fetch): string[] | undefined {
  // Legacy sessions also acquire an owner ID alias when the session POST returns.
  if (existing?.uc02Id) return [];
  let needed = tracker.size + (selected || existing ? 1 : 2) - 256;
  for (const t of tracker.values()) if (t.active && !t.selectedFetch && !t.uc02Id) needed++;
  const keys: string[] = [];
  const idle = (t: Tracked) => t !== existing && !t.active && !t.readers && (t.expired || (!t.unknown && !t.recovering));
  if (!existing && projectDisposal(owner)) {
    const local = [...tracker].filter(([, t]) => projectDisposal(t.selectedFetch));
    if (local.length >= projectOwnerLimit) {
      const candidate = local.find(([, t]) => idle(t));
      if (!candidate) return;
      keys.push(candidate[0]);
      needed--;
    }
  }
  if (needed <= 0) return keys;
  for (const [key, t] of tracker) {
    if (!idle(t) || keys.includes(key)) continue;
    keys.push(key);
    if (--needed === 0) return keys;
  }
  return undefined;
}

export function evictQuestions(tracker: Map<string, Tracked>, keys: string[]): void {
  for (const key of keys) {
    const t = tracker.get(key);
    tracker.delete(key);
    projectDisposal(t?.selectedFetch)?.();
  }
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
  const evictions = questionEvictions(tracker, true, undefined, owner);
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
  evictQuestions(tracker, evictions);
  tracker.set(sid, t);
  return { tracker, sid, t, ownerKey, owner };
}
