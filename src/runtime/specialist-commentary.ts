/**
 * Shared bounded specialist commentary contract for Studio repair (feature 018).
 *
 * Commentary is strictly non-authoritative: it cannot advance workflow state,
 * satisfy a check, grant consent, or certify completion. Host code binds role,
 * run, turn, transition, and stable event identity after separating only the
 * recognized `commentary` field before strict proposal validation.
 */

import { sanitizeActivityText } from './workspace-ui-activity.ts';

export type SpecialistRole = 'assistant' | 'investigator' | 'coder' | 'reviewer' | 'runtime';
export type CommentaryPurpose = 'intention' | 'observation' | 'direction_change' | 'handoff';
export type CommentaryTrigger =
  'introduction' | 'assignment_start' | 'handoff' | 'unexpected_failure' | 'verification_failed' | 'revision_requested' | 'tool_phase' | 'approval_hold' | 'interrupted' | 'terminal';

export interface ProposalCommentary {
  readonly text: string;
  readonly purpose: CommentaryPurpose;
  readonly evidenceRefs?: readonly string[];
}

export interface BoundCommentaryUpdate {
  readonly eventId: string;
  readonly runId: string;
  readonly role: SpecialistRole;
  readonly speaker: string;
  readonly turn: number;
  readonly transition: CommentaryTrigger;
  readonly purpose: CommentaryPurpose;
  readonly text: string;
  readonly evidenceRefs: readonly string[];
  readonly fallback: boolean;
  readonly confirmedOutcome: boolean;
}

export const MAX_COMMENTARY_UTF16 = 480;
export const COMMENTARY_MAX_REFS = 8;

const ALLOWED_COMMENTARY_KEYS = new Set(['text', 'purpose', 'evidenceRefs']);
const ALLOWED_PURPOSES = new Set<CommentaryPurpose>(['intention', 'observation', 'direction_change', 'handoff']);
const ALLOWED_ROLES = new Set<SpecialistRole>(['assistant', 'investigator', 'coder', 'reviewer', 'runtime']);
const BODY_LIMIT_BYTES = 64 * 1024;
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u;

export const SPEAKER_LABELS: Readonly<Record<SpecialistRole, string>> = {
  assistant: 'Assistant',
  investigator: 'Investigator',
  coder: 'Coder',
  reviewer: 'Reviewer',
  runtime: 'Runtime',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Redact credentials and host filesystem paths via the shared activity sanitizer. */
export function sanitizeCommentaryText(raw: string): string {
  return sanitizeActivityText(raw, 4096, true);
}

export type CommentarySplitResult =
  | { readonly malformed: true }
  | {
      readonly malformed: false;
      readonly actionJson: string;
      readonly commentary?: ProposalCommentary | undefined;
      readonly commentaryDiscarded?: string | undefined;
    };

export function validateCommentaryField(raw: unknown): { readonly ok: true; readonly value: ProposalCommentary } | { readonly ok: false; readonly reason: string } {
  if (!isPlainObject(raw)) return { ok: false, reason: 'COMMENTARY_INVALID_TYPE' };
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_COMMENTARY_KEYS.has(key)) return { ok: false, reason: 'COMMENTARY_UNKNOWN_PROPERTY' };
  }
  const rawText = raw['text'];
  if (typeof rawText !== 'string') return { ok: false, reason: 'COMMENTARY_INVALID_TEXT' };
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return { ok: false, reason: 'COMMENTARY_EMPTY' };
  // Enforce exact UTF-16 code-unit ceiling (supplementary Unicode characters count as 2 units).
  if (trimmed.length > MAX_COMMENTARY_UTF16) return { ok: false, reason: 'COMMENTARY_TOO_LONG' };

  const purpose = raw['purpose'];
  if (typeof purpose !== 'string' || !ALLOWED_PURPOSES.has(purpose as CommentaryPurpose)) {
    return { ok: false, reason: 'COMMENTARY_INVALID_PURPOSE' };
  }

  let evidenceRefs: readonly string[] | undefined;
  if (raw['evidenceRefs'] !== undefined) {
    if (!Array.isArray(raw['evidenceRefs'])) return { ok: false, reason: 'COMMENTARY_INVALID_REFS' };
    const refs: string[] = [];
    for (const item of raw['evidenceRefs']) {
      if (typeof item === 'string') {
        const ref = item.trim();
        if (ref.length > 0 && SAFE_REF.test(ref) && !ref.includes('..')) refs.push(ref);
      }
    }
    evidenceRefs = refs.slice(0, COMMENTARY_MAX_REFS);
  }

  return {
    ok: true,
    value: {
      text: trimmed,
      purpose: purpose as CommentaryPurpose,
      ...(evidenceRefs !== undefined ? { evidenceRefs } : {}),
    },
  };
}

/**
 * Separate the recognized `commentary` key before strict action validation.
 * Invalid commentary is discarded independently without touching action keys,
 * so broken envelopes, unknown action fields, and invalid actions still fail strictly.
 */
export function splitProposalCommentary(content: string): CommentarySplitResult {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > BODY_LIMIT_BYTES) {
    return { malformed: true };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return { malformed: true };
  }
  if (!isPlainObject(raw)) return { malformed: true };
  if (!Object.hasOwn(raw, 'commentary')) {
    return { malformed: false, actionJson: content };
  }
  // Use a null-prototype object so an untrusted own "__proto__" key is preserved for strict rejection.
  const rest: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (key !== 'commentary') rest[key] = value;
  }
  const actionJson = JSON.stringify(rest);
  const checked = validateCommentaryField(raw['commentary']);
  if (!checked.ok) {
    return { malformed: false, actionJson, commentaryDiscarded: checked.reason };
  }
  return { malformed: false, actionJson, commentary: checked.value };
}

export function roleForPurpose(purpose: 'propose-plan' | 'propose-patch' | 'propose-repair' | 'propose-replan'): SpecialistRole {
  return purpose === 'propose-plan' ? 'investigator' : 'coder';
}

export function isSpecialistRole(value: unknown): value is SpecialistRole {
  return typeof value === 'string' && ALLOWED_ROLES.has(value as SpecialistRole);
}

export function assignmentObjective(role: SpecialistRole, handoff: boolean, revision = false, replan = false): string {
  if (role === 'coder' && replan) return `${handoff ? 'Handed off' : 'Assigned'} to ${SPEAKER_LABELS.coder}. Revise the plan.`;
  const objective =
    role === 'investigator' ? 'Investigate the reported bug and propose a fix.' : role === 'reviewer' ? 'Review the verified patch.' : revision ? 'Address the review findings.' : 'Prepare the patch.';
  return `${handoff ? 'Handed off' : 'Assigned'} to ${SPEAKER_LABELS[role]}. ${objective}`;
}

export function transitionFallback(transition: CommentaryTrigger, role: SpecialistRole, detail?: string): string | undefined {
  const speaker = SPEAKER_LABELS[role];
  const note = detail ? sanitizeCommentaryText(detail).slice(0, 200) : '';
  switch (transition) {
    case 'introduction':
      return note || 'Starting the repair workflow.';
    case 'assignment_start':
      return `Assigned to ${speaker}.`;
    case 'handoff':
      return `Handed off to ${speaker}.`;
    case 'verification_failed':
      return note ? `Verification failed: ${note}` : 'Verification check failed; awaiting next step.';
    case 'revision_requested':
      return note ? `Revision requested: ${note}` : 'Review requested changes to the patch.';
    case 'unexpected_failure':
      return note ? `Unexpected failure: ${note}` : 'Unexpected failure occurred.';
    case 'approval_hold':
      return 'Paused for human approval.';
    case 'interrupted':
      return 'Run interrupted; waiting for recovery.';
    case 'terminal':
      return note || 'Repair run ended.';
    case 'tool_phase':
      return undefined;
  }
}

export interface BindCommentaryInput {
  readonly eventId: string;
  readonly runId: string;
  readonly role: SpecialistRole;
  readonly turn: number;
  readonly transition: CommentaryTrigger;
  readonly parsed?: ProposalCommentary | undefined;
  readonly allowedEvidenceRefs?: ReadonlySet<string> | undefined;
  readonly allowedPurposes?: readonly CommentaryPurpose[] | undefined;
  readonly required: boolean;
  readonly confirmedOutcome?: boolean | undefined;
  readonly fallbackText?: string | undefined;
  readonly alreadyAnnounced?: ReadonlySet<string> | undefined;
}

/**
 * Bind host-owned metadata and filter foreign references.
 * Model-authored commentary ALWAYS emits with `confirmedOutcome: false`.
 */
export function bindCommentaryUpdate(input: BindCommentaryInput): BoundCommentaryUpdate | undefined {
  if (!isSpecialistRole(input.role)) return undefined;
  if (input.alreadyAnnounced?.has(input.eventId)) return undefined;

  const isRuntimeConfirmed = Boolean(input.confirmedOutcome) && (input.role === 'runtime' || input.role === 'assistant');

  if (input.parsed && !isRuntimeConfirmed) {
    const allowedPurpose = !input.allowedPurposes || input.allowedPurposes.includes(input.parsed.purpose);
    const cleanedText = allowedPurpose ? sanitizeCommentaryText(input.parsed.text) : '';
    if (cleanedText.length > 0 && cleanedText.length <= MAX_COMMENTARY_UTF16) {
      const boundRefs = input.allowedEvidenceRefs ? (input.parsed.evidenceRefs ?? []).filter(ref => input.allowedEvidenceRefs?.has(ref)) : [];
      return {
        eventId: input.eventId,
        runId: input.runId,
        role: input.role,
        speaker: SPEAKER_LABELS[input.role],
        turn: input.turn,
        transition: input.transition,
        purpose: input.parsed.purpose,
        text: cleanedText,
        evidenceRefs: Object.freeze(boundRefs),
        fallback: false,
        confirmedOutcome: false,
      };
    }
  }

  if (!input.required) return undefined;
  const fallback = input.fallbackText ?? transitionFallback(input.transition, input.role);
  if (!fallback) return undefined;
  const cleanedFallback = sanitizeCommentaryText(fallback).slice(0, MAX_COMMENTARY_UTF16);
  if (!cleanedFallback) return undefined;
  return {
    eventId: input.eventId,
    runId: input.runId,
    role: input.role,
    speaker: SPEAKER_LABELS[input.role],
    turn: input.turn,
    transition: input.transition,
    purpose: input.transition === 'handoff' ? 'handoff' : 'observation',
    text: cleanedFallback,
    evidenceRefs: Object.freeze([]),
    fallback: true,
    confirmedOutcome: isRuntimeConfirmed,
  };
}

export interface CommentaryTracker {
  readonly runId: string;
  readonly assignment: number;
  readonly nextTurn: number;
  readonly activeRole: SpecialistRole | undefined;
  introduce(text?: string, eventId?: string): BoundCommentaryUpdate | undefined;
  assign(role: SpecialistRole, transition: 'assignment_start' | 'handoff', eventId?: string, purpose?: Parameters<typeof roleForPurpose>[0]): BoundCommentaryUpdate | undefined;
  confirmed(
    transition: 'unexpected_failure' | 'verification_failed' | 'revision_requested' | 'approval_hold' | 'interrupted' | 'terminal',
    detail?: string,
    eventId?: string,
  ): BoundCommentaryUpdate | undefined;
  onProposal(input: {
    readonly role: SpecialistRole;
    readonly proposalKind: string;
    readonly commentary?: ProposalCommentary | undefined;
    readonly commentaryDiscarded?: string | undefined;
    readonly allowedEvidenceRefs?: ReadonlySet<string> | undefined;
  }): BoundCommentaryUpdate | undefined;
  flushPendingFallback(): BoundCommentaryUpdate | undefined;
  readonly hasPendingRequest: boolean;
}

export interface CommentaryTrackerState {
  readonly announced: Set<string>;
  activeRole?: SpecialistRole | undefined;
  replanning?: boolean;
  turn: number;
  assignmentSeq: number;
  eventSeq: number;
  pendingRequired?: { role: SpecialistRole; transition: CommentaryTrigger; eventId: string } | undefined;
}

export function createCommentaryTrackerState(): CommentaryTrackerState {
  return { announced: new Set<string>(), turn: 0, assignmentSeq: 0, eventSeq: 0 };
}

/**
 * Deterministic orchestrator commentary policy for one repair run.
 * Pass a shared `state` across continuations of the same run so `eventId`s stay
 * monotonic and never collide across `startExperiment` -> `continueExperiment`.
 */
export function createCommentaryTracker(runId: string, emit: (update: BoundCommentaryUpdate) => void, state: CommentaryTrackerState = createCommentaryTrackerState()): CommentaryTracker {
  const { announced } = state;

  const publish = (update: BoundCommentaryUpdate | undefined): BoundCommentaryUpdate | undefined => {
    if (!update) return undefined;
    announced.add(update.eventId);
    emit(update);
    return update;
  };

  const nextId = (prefix: string) => `${runId}:${prefix}:${++state.eventSeq}`;

  return {
    runId,
    get assignment() {
      return state.assignmentSeq;
    },
    get nextTurn() {
      return state.turn + 1;
    },
    get activeRole() {
      return state.activeRole;
    },
    get hasPendingRequest() {
      return state.pendingRequired !== undefined;
    },
    introduce(text, eventId) {
      const id = eventId ?? `${runId}:intro`;
      return publish(
        bindCommentaryUpdate({
          eventId: id,
          runId,
          role: 'assistant',
          turn: 0,
          transition: 'introduction',
          required: true,
          confirmedOutcome: true,
          fallbackText: text ?? 'I will coordinate this repair and report confirmed updates here.',
          alreadyAnnounced: announced,
        }),
      );
    },
    assign(role, transition, eventId, purpose) {
      if (role === 'runtime' || role === 'assistant') return undefined;
      const replan = purpose === 'propose-replan';
      if (state.activeRole === role && Boolean(state.replanning) === replan && transition === 'assignment_start') return undefined;
      state.replanning = replan;
      if (state.pendingRequired?.role !== role) state.pendingRequired = undefined;
      state.activeRole = role;
      state.assignmentSeq += 1;
      const id = eventId ?? `${runId}:assign:${state.assignmentSeq}:${role}`;
      const effectiveTransition = state.assignmentSeq > 1 ? 'handoff' : transition;
      return publish(
        bindCommentaryUpdate({
          eventId: id,
          runId,
          role: 'runtime',
          turn: state.turn,
          transition: effectiveTransition,
          required: true,
          confirmedOutcome: true,
          fallbackText: assignmentObjective(role, effectiveTransition === 'handoff', state.pendingRequired?.transition === 'revision_requested', replan),
          alreadyAnnounced: announced,
        }),
      );
    },
    confirmed(transition, detail, eventId) {
      const id = eventId ?? nextId(transition);
      if (transition === 'approval_hold' || transition === 'interrupted' || transition === 'terminal') {
        state.pendingRequired = undefined;
      }
      const emitted = publish(
        bindCommentaryUpdate({
          eventId: id,
          runId,
          role: 'runtime',
          turn: state.turn,
          transition,
          required: true,
          confirmedOutcome: true,
          fallbackText: transitionFallback(transition, 'runtime', detail),
          alreadyAnnounced: announced,
        }),
      );
      if (emitted && state.activeRole && (transition === 'unexpected_failure' || transition === 'verification_failed' || transition === 'revision_requested')) {
        state.pendingRequired = { role: transition === 'revision_requested' ? 'coder' : state.activeRole, transition, eventId: `${id}:explain` };
      }
      return emitted;
    },
    onProposal(input) {
      if (input.role === 'runtime' || input.role === 'assistant') return undefined;
      state.turn += 1;
      const pending = state.pendingRequired && state.pendingRequired.role === input.role ? state.pendingRequired : undefined;
      if (state.pendingRequired && state.pendingRequired.role !== input.role) state.pendingRequired = undefined;
      if (pending) {
        state.pendingRequired = undefined;
        return publish(
          bindCommentaryUpdate({
            eventId: pending.eventId,
            runId,
            role: input.role,
            turn: state.turn,
            transition: pending.transition,
            parsed: input.commentary,
            allowedEvidenceRefs: input.allowedEvidenceRefs,
            allowedPurposes: ['direction_change', 'intention', 'observation'],
            required: true,
            fallbackText:
              pending.transition === 'revision_requested'
                ? 'The Coder is responding to review feedback.'
                : pending.transition === 'verification_failed'
                  ? 'The previous check did not pass.'
                  : 'The runtime reported an unexpected failure.',
            alreadyAnnounced: announced,
          }),
        );
      }
      // Inspect turns can report a finding or change of direction, but skip routine read intentions.
      if (!input.commentary || (input.proposalKind === 'inspect' && input.commentary.purpose === 'intention')) return undefined;
      return publish(
        bindCommentaryUpdate({
          eventId: nextId(`turn-${state.turn}`),
          runId,
          role: input.role,
          turn: state.turn,
          transition: input.proposalKind === 'inspect' ? 'tool_phase' : 'assignment_start',
          parsed: input.commentary,
          allowedEvidenceRefs: input.allowedEvidenceRefs,
          required: false,
          alreadyAnnounced: announced,
        }),
      );
    },
    flushPendingFallback() {
      if (!state.pendingRequired) return undefined;
      const pending = state.pendingRequired;
      state.pendingRequired = undefined;
      return publish(
        bindCommentaryUpdate({
          eventId: pending.eventId,
          runId,
          role: pending.role,
          turn: state.turn,
          transition: pending.transition,
          required: true,
          confirmedOutcome: false,
          fallbackText: transitionFallback(pending.transition, pending.role),
          alreadyAnnounced: announced,
        }),
      );
    },
  };
}
