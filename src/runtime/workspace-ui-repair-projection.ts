/** Project confirmed owner milestones once per activity, including the diff summary and safe commentary. */
import { previewOf } from './workspace-ui-preview.ts';
import { assignmentObjective, transitionFallback, bindCommentaryUpdate, isSpecialistRole, validateCommentaryField, type CommentaryTrigger, type SpecialistRole } from './specialist-commentary.ts';
import { emitCommentaryActivity } from './repair-commentary.ts';
import type { ActivityKind, WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { toolEvent } from './repair-tools.ts';
import { codeOf, idOf, intOf, isObj } from './workspace-ui-repair-request.ts';

type Obj = Record<string, unknown>;
const STAGES: Readonly<Record<string, string>> = {
  investigation_completed: 'investigate',
  plan_proposed: 'proposed_plan',
  plan_approved: 'approval_recorded',
  patch_applied: 'patch_applied',
  verification_completed: 'verify',
  review_completed: 'review',
  replan_triggered: 'replan',
  task_completed: 'deliver',
};

export interface RepairProjectionCursor {
  idx: number;
  baseline: boolean;
  diff: boolean;
  patches: number;
  announced?: Set<string>;
}

const VALID_TRIGGERS = new Set<CommentaryTrigger>([
  'introduction',
  'assignment_start',
  'handoff',
  'unexpected_failure',
  'verification_failed',
  'revision_requested',
  'tool_phase',
  'approval_hold',
  'interrupted',
  'terminal',
]);

// Bounded per-registry, per-experiment deduplication across repairStartAsync -> repairContinueAsync -> repairAnswerAsync.
const seenByRegistry = new WeakMap<WorkspaceActivityRegistry, Map<string, Set<string>>>();
const MAX_SEEN_EXPERIMENTS = 128;

export function commentarySeenSet(activity: WorkspaceActivityRegistry, experimentKey: string): Set<string> {
  let map = seenByRegistry.get(activity);
  if (!map) {
    map = new Map<string, Set<string>>();
    seenByRegistry.set(activity, map);
  }
  let set = map.get(experimentKey);
  if (set) return set;
  if (map.size >= MAX_SEEN_EXPERIMENTS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  set = new Set<string>();
  map.set(experimentKey, set);
  return set;
}

// Only fixed runtime facts can cross the progress channel as confirmed transitions.
const objectives = new Set([
  assignmentObjective('investigator', true),
  assignmentObjective('coder', true),
  assignmentObjective('coder', true, true),
  assignmentObjective('coder', true, false, true),
  assignmentObjective('reviewer', true),
]);

type ProgressProjector = (aid: string, id: string, operation: unknown, tool: unknown, update: unknown, continuing: boolean, admittedRefs?: unknown) => void;

/** Bind incremental messages to the admitted execution and reuse its deduplication set on final projection. */
export function progressProjector(activity: WorkspaceActivityRegistry, origin: string, operations: Set<string>, thread = false): ProgressProjector {
  let commentaryRun: string | undefined;
  let assignment: string | undefined;
  let activeTurn: string | undefined;
  let lastTurn = 0;
  const emit = repairEmitter(activity);
  return (aid, id, operation, tool, update, continuing, admittedRefs) => {
    if (update !== undefined) {
      if (tool !== undefined || operation !== undefined || !isObj(update)) return;
      const runId = idOf(update['runId']);
      if (!runId || (commentaryRun && commentaryRun !== runId) || typeof update['eventId'] !== 'string' || !update['eventId'].startsWith(runId + ':')) return;
      if (update['specialistTurn'] !== undefined) {
        if (!thread) return;
        const turn = previewOf({ ...update, revision: 1, text: '' }, id, runId);
        if (!turn || commentaryRun !== runId || assignment !== runId + ':assign:' + turn.assignment + ':' + turn.role) return;
        const { eventId, role, assignment: sequence, turn: number } = turn;
        const details = { runId, eventId, role, assignment: sequence, turn: number };
        if (update['specialistTurn'] === 'start' && number > lastTurn) {
          activeTurn = eventId;
          lastTurn = number;
          emit(aid, 'progress', 'specialist_turn', 'Specialist turn started.', id, undefined, details);
        } else if (update['specialistTurn'] === 'interrupted' && activeTurn === eventId) {
          activeTurn = undefined;
          emit(aid, 'progress', 'specialist_interrupted', 'Specialist turn interrupted. Check the repair host before retrying.', id, undefined, details);
        }
        return;
      }
      if (update['preview'] === true) {
        const preview = previewOf(update, id, runId);
        if (preview && (!thread || activeTurn === preview.eventId) && commentaryRun === runId && assignment === runId + ':assign:' + preview.assignment + ':' + preview.role)
          activity.preview?.(aid, preview);
        return;
      }
      commentaryRun = runId;
      if (update['role'] === 'runtime' && update['confirmedOutcome'] === true) {
        const transition = update['transition'];
        if (transition === 'assignment_start' || transition === 'handoff') assignment = update['eventId'];
        // Legacy Studio already published its initial assignment before admission.
        if (!thread && transition === 'assignment_start' && assignment === runId + ':assign:1:investigator') {
          commentarySeenSet(activity, `${origin}:${id}`).add(assignment);
          return;
        }
        if (transition === 'terminal' || transition === 'approval_hold' || transition === 'interrupted') assignment = undefined;
      }
      // Older hosts omit reference context. Leave their event unseen until final projection.
      if (Array.isArray(update['evidenceRefs']) && update['evidenceRefs'].length && !Array.isArray(admittedRefs)) return;
      projectHostCommentary(activity, aid, { runId, commentary: [update], evidenceRefs: admittedRefs }, id, commentarySeenSet(activity, `${origin}:${id}`));
    } else if (tool !== undefined) {
      const fields = toolEvent(tool);
      if (fields && operation === undefined) emit(aid, 'progress', 'tool', 'Repository activity', id, undefined, fields);
    } else {
      const event = admitOperation(operations, operation, continuing);
      if (event) emit(aid, 'progress', event.stage, 'Confirmed by the repair host.', id, undefined, { outcome: event.outcome });
    }
  };
}

function projectHostCommentary(activity: WorkspaceActivityRegistry, aid: string, exp: Obj, eid: string, seen: Set<string>): void {
  const rawList = exp['commentary'];
  if (!Array.isArray(rawList) || rawList.length === 0) return;
  const runId = typeof exp['runId'] === 'string' && exp['runId'] ? exp['runId'] : eid;
  const allowedRefs = new Set<string>();
  const rep = isObj(exp['workflowReport']) ? exp['workflowReport'] : undefined;
  const diff = rep && isObj(rep['diff']) ? rep['diff'] : undefined;
  if (diff && Array.isArray(diff['changedFiles'])) {
    for (const p of diff['changedFiles']) if (typeof p === 'string' && p) allowedRefs.add(p);
  }
  if (Array.isArray(exp['evidenceRefs'])) {
    for (const r of exp['evidenceRefs']) if (typeof r === 'string' && r) allowedRefs.add(r);
  }
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!isObj(item) || (item['runId'] !== undefined && item['runId'] !== runId)) continue;
    const role: SpecialistRole | undefined = isSpecialistRole(item['role']) ? item['role'] : undefined;
    if (!role || role === 'assistant') continue;
    if (role === 'runtime') {
      const transition = item['transition'];
      const eventId = item['eventId'];
      const text = item['text'];
      if (typeof eventId !== 'string' || typeof text !== 'string' || item['confirmedOutcome'] !== true || !eventId.startsWith(runId + ':')) continue;
      if (transition !== 'assignment_start' && transition !== 'handoff' && transition !== 'verification_failed' && transition !== 'revision_requested') continue;
      if (transition === 'assignment_start') {
        if (eventId !== runId + ':assign:1:investigator' || text !== assignmentObjective('investigator', false)) continue;
      } else if (transition === 'handoff' ? !objectives.has(text) : text !== transitionFallback(transition, role)) continue;
      const bound = bindCommentaryUpdate({
        role,
        runId,
        eventId,
        transition,
        turn: intOf(item['turn'], 0) ?? 0,
        required: true,
        confirmedOutcome: true,
        fallbackText: text,
        alreadyAnnounced: seen,
      });
      if (bound) {
        seen.add(bound.eventId);
        emitCommentaryActivity(activity, aid, eid, bound);
      }
      continue;
    }
    const checked = validateCommentaryField({
      text: item['text'],
      purpose: item['purpose'],
      ...(item['evidenceRefs'] !== undefined ? { evidenceRefs: item['evidenceRefs'] } : {}),
    });
    if (!checked.ok) continue;
    const transition =
      typeof item['transition'] === 'string' && VALID_TRIGGERS.has(item['transition'] as CommentaryTrigger)
        ? (item['transition'] as CommentaryTrigger)
        : 'observation' === checked.value.purpose
          ? 'tool_phase'
          : 'assignment_start';
    const turn = typeof item['turn'] === 'number' && Number.isSafeInteger(item['turn']) && item['turn'] >= 0 ? item['turn'] : i + 1;
    const eventId = typeof item['eventId'] === 'string' && item['eventId'] ? item['eventId'] : `${runId}:c:${i + 1}`;
    const bound = bindCommentaryUpdate({
      eventId,
      runId,
      role,
      turn,
      transition,
      parsed: checked.value,
      allowedEvidenceRefs: allowedRefs,
      required: false,
      confirmedOutcome: false,
      alreadyAnnounced: seen,
    });
    if (bound) {
      seen.add(bound.eventId);
      emitCommentaryActivity(activity, aid, eid, item['fallback'] === true ? { ...bound, fallback: true } : bound);
    }
  }
}

function milestoneTransition(kind: string, outcome: string): { role: SpecialistRole; transition: CommentaryTrigger; confirmed: boolean; text: string } | undefined {
  if (kind === 'investigation_completed') {
    return { role: 'investigator', transition: 'assignment_start', confirmed: true, text: 'Investigation finished; recorded baseline evidence.' };
  }
  if (kind === 'plan_proposed') {
    return { role: 'runtime', transition: 'tool_phase', confirmed: true, text: 'A fix plan was proposed.' };
  }
  if (kind === 'verification_completed' && outcome === 'failure') {
    return { role: 'runtime', transition: 'verification_failed', confirmed: true, text: 'Verification check failed; awaiting next step.' };
  }
  if (kind === 'review_completed' && outcome === 'failure') {
    return { role: 'runtime', transition: 'revision_requested', confirmed: true, text: 'Review requested revisions before completion.' };
  }
  if (kind === 'replan_triggered') {
    return { role: 'runtime', transition: 'revision_requested', confirmed: true, text: 'A plan revision was requested.' };
  }
  if (kind === 'task_failed') {
    return { role: 'runtime', transition: 'unexpected_failure', confirmed: true, text: 'Unexpected failure recorded by the repair host.' };
  }
  return undefined;
}

/** Advance the activity cursor across successive owner snapshots, skipping already streamed patches. */
export function projectRepair(activity: WorkspaceActivityRegistry, aid: string, exp: Obj, tr: RepairProjectionCursor): void {
  const eid = String(exp['id']),
    runId = typeof exp['runId'] === 'string' && exp['runId'] ? exp['runId'] : eid,
    ms = Array.isArray(exp['milestones']) ? exp['milestones'] : [],
    seen = (tr.announced ??= new Set<string>());
  const tracked =
    Array.isArray(exp['commentary']) &&
    exp['commentary'].some(item => isObj(item) && item['role'] === 'runtime' && item['transition'] === 'assignment_start' && item['runId'] === runId && item['confirmedOutcome'] === true);
  for (; tr.idx < ms.length; tr.idx += 1) {
    const m = ms[tr.idx];
    if (!isObj(m)) continue;
    const k = typeof m['kind'] === 'string' ? m['kind'] : 'stage_update',
      st = Object.hasOwn(STAGES, k) ? (STAGES[k] ?? 'stage_update') : 'stage_update',
      out = typeof m['outcome'] === 'string' ? m['outcome'] : 'info';
    if (k === 'patch_applied' && out === 'success' && tr.patches > 0) {
      tr.patches--;
      continue;
    }
    if (k === 'task_completed' && out !== 'failure' && exp['status'] === 'completed') continue;
    activity.emit(aid, { kind: 'progress', stage: st, summary: 'Milestone recorded.', optionalFields: { experimentId: eid, outcome: out === 'success' || out === 'failure' ? out : 'info' } });
    const notice = tracked && k !== 'task_failed' ? undefined : milestoneTransition(k, out);
    if (notice) {
      const eventId = `${runId}:ms:${tr.idx}:${k}`;
      const bound = bindCommentaryUpdate({
        eventId,
        runId,
        role: notice.role === 'investigator' || notice.role === 'coder' ? 'runtime' : notice.role,
        turn: tr.idx + 1,
        transition: notice.transition,
        required: true,
        confirmedOutcome: true,
        fallbackText: notice.text,
        alreadyAnnounced: seen,
      });
      if (bound) {
        seen.add(bound.eventId);
        emitCommentaryActivity(activity, aid, eid, bound);
      }
    }
  }
  projectHostCommentary(activity, aid, exp, eid, seen);
  if (!tr.baseline && ['waiting-approval', 'completed', 'implemented-unverified'].includes(String(exp['status']))) {
    tr.baseline = true;
    activity.emit(aid, { kind: 'progress', stage: 'failing_check', summary: 'No individual baseline results were reported.', optionalFields: { experimentId: eid } });
  }
  const rep = isObj(exp['workflowReport']) ? exp['workflowReport'] : undefined,
    diff = rep && isObj(rep['diff']) ? rep['diff'] : undefined,
    cnt = diff && Array.isArray(diff['changedFiles']) ? diff['changedFiles'].length : 0;
  if (!tr.diff && diff && (typeof diff['patch'] === 'string' || cnt > 0)) {
    tr.diff = true;
    activity.emit(aid, { kind: 'progress', stage: 'diff_available', summary: 'Diff available.', ...(cnt > 0 ? { counts: { changedFiles: cnt } } : {}), optionalFields: { experimentId: eid } });
  }
}

/** Accept only bounded host facts. A delayed hint cannot reopen a settled operation. */
export function admitOperation(seen: Set<string>, operation: unknown, continuing: boolean): { stage: string; outcome: string } | undefined {
  if (typeof operation !== 'string' || seen.has(operation)) return;
  const check = /^((?:baseline|verification)_[1-9][0-9]{0,2})_(preparing|validating|pass|fail|error|timeout|not-run)$/u.exec(operation);
  const patch = /^patch_[1-9][0-9]{0,2}_applied$/u.test(operation);
  if (check) {
    const key = check[1];
    if (['pass', 'fail', 'error', 'timeout', 'not-run'].some(status => seen.has(key + '_' + status))) return;
    if (check[2] === 'preparing' && seen.has(key + '_validating')) return;
  } else if (operation === 'resumed') {
    if (!continuing) return;
  } else if (!patch) {
    if (!['workspace_setup', 'workspace_ready', 'workspace_failed'].includes(operation) || seen.has('workspace_ready') || seen.has('workspace_failed')) return;
  }
  seen.add(operation);
  const outcome = patch || operation.endsWith('_pass') ? 'success' : /_(?:failed|fail|timeout|error)$/u.test(operation) ? 'failure' : 'info';
  return { stage: patch ? 'patch_applied' : operation, outcome };
}

/** Emit the assistant introduction and first assignment update once on an admitted repair. */
export function emitRepairStartNotices(activity: WorkspaceActivityRegistry, aid: string, eid?: string): void {
  const runId = eid ?? aid;
  const intro = bindCommentaryUpdate({
    eventId: `${runId}:intro`,
    runId,
    role: 'assistant',
    turn: 0,
    transition: 'introduction',
    required: true,
    confirmedOutcome: true,
    fallbackText: 'I will coordinate this repair and report confirmed updates here.',
  });
  if (intro) emitCommentaryActivity(activity, aid, eid, intro);
  const assign = bindCommentaryUpdate({
    eventId: `${runId}:assign:1:investigator`,
    runId,
    role: 'runtime',
    turn: 0,
    transition: 'assignment_start',
    required: true,
    confirmedOutcome: true,
    fallbackText: assignmentObjective('investigator', false),
  });
  if (assign) emitCommentaryActivity(activity, aid, eid, assign);
}

/** Emit the assistant's terminal summary strictly from the validated owner outcome. */
export function emitRepairOutcomeNotice(activity: WorkspaceActivityRegistry, aid: string, eid: string, status: string): void {
  const text =
    status === 'completed'
      ? 'Confirmed outcome: completed.'
      : status === 'waiting-approval'
        ? 'Paused for human approval before continuing.'
        : status === 'waiting-info'
          ? 'Waiting for operator clarification.'
          : status === 'implemented-unverified'
            ? 'Confirmed outcome: implemented-unverified. Verification is incomplete.'
            : `Confirmed outcome: ${status}.`;
  const transition: CommentaryTrigger = status === 'waiting-approval' ? 'approval_hold' : status === 'waiting-info' ? 'interrupted' : 'terminal';
  const bound = bindCommentaryUpdate({
    eventId: `${eid}:outcome:${status}`,
    runId: eid,
    role: 'assistant',
    turn: 0,
    transition,
    required: true,
    confirmedOutcome: true,
    fallbackText: text,
  });
  if (bound) emitCommentaryActivity(activity, aid, eid, bound);
}

type RepairEmitter = (id: string, kind: ActivityKind, stage: string, summary: string, eid?: string, code?: string, extra?: Obj) => ReturnType<WorkspaceActivityRegistry['emit']>;

export function repairEmitter(activity: WorkspaceActivityRegistry): RepairEmitter {
  return (id, kind, stage, summary, eid, code, extra) =>
    activity.emit(id, { kind, stage, summary, ...(code ? { outcomeCode: codeOf(code) } : {}), ...(eid || extra ? { optionalFields: { ...(eid ? { experimentId: eid } : {}), ...extra } } : {}) });
}
