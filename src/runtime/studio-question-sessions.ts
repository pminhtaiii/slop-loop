import { createHash } from 'node:crypto';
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

export function remember(m: Map<string, Tracked>, entry: Tracked, key: string): void {
  if (!m.has(key) && m.size >= 256) {
    const first = [...m].find(([, t]) => !t.active && (!t.unknown || t.expired))?.[0];
    if (first !== undefined) m.delete(first);
  }
  m.set(key, entry);
}

export function questionDigest(text: string): string {
  return createHash('sha256').update(text.normalize('NFKC').trim().replace(/\s+/gu, ' ')).digest('hex');
}

export function pendingQuestion(activity: WorkspaceActivityRegistry, scope: string, text: string, key?: string): boolean {
  const digest = questionDigest(text);
  return [...trackerFor(activity).values()].some(
    t => t.ownerScope === scope && t.selectedFetch && t.unknown && !t.expired && (t.questionDigest === digest || (key !== undefined && t.admissionKey === key)),
  );
}
