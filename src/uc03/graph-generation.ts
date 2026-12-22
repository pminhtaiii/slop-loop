import {
  computeCanonicalSha256,
  computeRequestContentDigest,
  validateProviderAdmissionV02,
  validateProviderRequest,
  type BugTask,
  type ClaimReceiptV02,
  type ProviderAdmissionContextV02,
  type SourceEvidence,
  type TaskState,
} from '../contracts/foundation/uc03.ts';
import type { CoderProposal, CoderToolResult, CoderTurnInputV02, CoderTurnResult } from './agent.ts';
import type { CoderAgentV02, CoderTurnResultV02 } from './agent-types.ts';
import type { UC03CoderAdmission, UC03GraphConfig } from './graph-types.ts';
import type { UC03GraphGenerationV02 } from './graph-types-v02.ts';
import { computeContextDigest } from '../foundation/model.ts';
import { sanitizeText } from '../foundation/telemetry.ts';
import { currentPlanBindingDigest, samePaths, trustedExpectedContext } from './graph-validation.ts';
import { reloadAuthoritativeState } from './graph-transitions.ts';
import { currentCommentaryTracker, observeSpecialist } from '../runtime/repair-commentary.ts';
import { roleForPurpose, type ProposalCommentary } from '../runtime/specialist-commentary.ts';

const SUPPLIED_ANSWER_FIELD = { Investigate: 'planDetails', Patch: 'patchContent', Repair: 'repairPatch', AwaitFeedback: 'revisedPlan' } as const;

/**
 * The real profile must obtain its answers from the generation agent. A supplied answer alongside
 * `generation` is refused outright rather than silently preferred; with no supplied answer the
 * agent proposes one through an owner-issued coder admission.
 */
export function generationRefusal(config: UC03GraphConfig | undefined, node: keyof typeof SUPPLIED_ANSWER_FIELD): string | undefined {
  if ((config?.mode !== 'production' && config?.mode !== 'controlled') || (!config.generation && !config.generationV02)) return undefined;
  const field = SUPPLIED_ANSWER_FIELD[node];
  if (config[field] !== undefined || (node === 'Patch' && Boolean(config.targetPaths?.length))) {
    return `REAL_PROFILE_SUPPLIED_ANSWER_REFUSED: ${node} takes no config.${field}; the generation agent must produce it`;
  }
  return undefined;
}

/** True when this route must obtain its answer from the model rather than the config. */
export function generates(config: UC03GraphConfig | undefined): config is UC03GraphConfig {
  return (config?.mode === 'production' || config?.mode === 'controlled') && (config.generation !== undefined || config.generationV02 !== undefined);
}

/** What the owner binds the coder request to: this task/run/state, this purpose, this evidence, and the answer the state carries. */
export function coderContextDigest(task: BugTask, state: TaskState, purpose: CoderPurpose, evidence: readonly SourceEvidence[]): string {
  return computeCanonicalSha256({
    taskId: task.taskId,
    runId: state.runId,
    stateVersion: state.stateVersion,
    purpose,
    evidence: evidence.map(item => item.path),
    clarification: state.clarification?.answer?.answerDigest,
  });
}

export type CoderPurpose = 'propose-plan' | 'propose-patch' | 'propose-repair' | 'propose-replan';

/** Shared only across proposals in one patch node. Never reuse a provider request. */
export interface PatchGenerationContext {
  readonly requests: Set<string>;
  readonly evidence: Map<string, SourceEvidence>;
}

export type CoderGeneration =
  | {
      readonly ok: true;
      readonly proposal: CoderProposal;
      readonly tool?: CoderToolResult | undefined;
      readonly commentary?: ProposalCommentary | undefined;
      readonly commentaryDiscarded?: string | undefined;
    }
  | { readonly ok: false; readonly reason: string };

/**
 * Resolve the owner admission, validate it against the current state, reserve, then dispatch.
 * Every check happens before `agent.turn`, so a refused or mismatched admission never reaches the
 * model. The reservation is the owner's; this route never fabricates a request.
 */
export async function generate(
  config: UC03GraphConfig,
  task: BugTask,
  state: TaskState,
  purpose: CoderPurpose,
  evidence: readonly SourceEvidence[],
  turn?: PatchGenerationContext,
): Promise<CoderGeneration> {
  const generationV02 = config.generationV02;
  if (generationV02) return generateObservedPlan(config, generationV02, task, state, purpose, evidence, turn);
  const trusted = trustedExpectedContext(config, task, state);
  const source = config.coderAdmission;
  if (!trusted?.statePort || !source) return { ok: false, reason: 'REAL_PROFILE_GENERATION_UNWIRED: no owner-issued coder admission for this state' };

  const admission = typeof source === 'function' ? await source({ task, state, purpose, evidence }) : source;
  if (!admission) return { ok: false, reason: 'Owner did not issue a coder admission for the current task state' };

  const contextDigest = coderContextDigest(task, state, purpose, evidence);
  const bound = coderAdmissionBinds(admission, task, state, purpose, contextDigest);
  if (!bound) return { ok: false, reason: 'Coder request or persisted admission does not bind the current task, run, state, and reservation' };

  const claim = await trusted.statePort.claim(admission.context);
  if (!validCoderClaim(claim, admission.context, state)) return { ok: false, reason: 'Owner budget protocol refused the coder allowance before dispatch' };

  const generation = config.generation;
  if (!generation) return { ok: false, reason: 'REAL_PROFILE_GENERATION_UNWIRED: generation is not configured for this route' };
  currentCommentaryTracker()?.assign(roleForPurpose(purpose), 'assignment_start', undefined, purpose);
  return observeSpecialist(admission.request, async () => {
    const turn: CoderTurnResult = await generation.agent.turn(task, state, evidence, admission.request);
    if (turn.outcome === 'proposal') {
      currentCommentaryTracker()?.onProposal({
        role: roleForPurpose(purpose),
        proposalKind: turn.proposal.kind,
        commentary: turn.commentary,
        commentaryDiscarded: turn.commentaryDiscarded,
        allowedEvidenceRefs: new Set([...state.evidenceRefs, ...evidence.map(item => item.path)]),
      });
      return { ok: true, proposal: turn.proposal };
    }
    // `waiting` is a human pause, not a failure; `invalid` carries a safe code and no model text.
    return { ok: false, reason: turn.outcome === 'waiting' ? `HUMAN_WAIT:${turn.reason}` : `REAL_PROFILE_GENERATION_INVALID: ${turn.reason}` };
  });
}

/** Each turn consumes the agent's existing finite call/time budget and a fresh owner admission. */
async function generateObservedPlan(
  config: UC03GraphConfig,
  generation: UC03GraphGenerationV02,
  task: BugTask,
  initialState: TaskState,
  purpose: CoderPurpose,
  initialEvidence: readonly SourceEvidence[],
  turn?: PatchGenerationContext,
): Promise<CoderGeneration> {
  const source = config.coderAdmission;
  if (!source) return { ok: false, reason: 'REAL_PROFILE_GENERATION_UNWIRED: no owner-issued coder admission for this state' };
  const fixedAgent = generation.agent;
  const selector = generation.agentFor;
  if ((fixedAgent !== undefined) === (selector !== undefined)) return { ok: false, reason: 'HOST_CODER_CONFIGURATION_INVALID: exactly one agent or run-scoped selector is required' };
  let state = initialState;
  const evidence = turn?.evidence ?? new Map(initialEvidence.map(item => [item.path, item]));
  const requests = turn?.requests ?? new Set<string>();
  for (;;) {
    const observed = [...evidence.values()];
    const admission = typeof source === 'function' ? await source({ task, state, purpose, evidence: observed }) : source;
    if (!admission || !coderAdmissionBinds(admission, task, state, purpose, computeContextDigest(state, observed))) {
      return { ok: false, reason: 'Coder request or persisted admission does not bind the current task, run, state, and evidence' };
    }
    if (requests.has(admission.request.providerRequestId)) return { ok: false, reason: 'Coder admission reused a provider request within the generation loop' };
    requests.add(admission.request.providerRequestId);
    const input = { task, state, purpose, evidence: observed, admission } satisfies CoderTurnInputV02;
    let agent: CoderAgentV02;
    try {
      if (selector !== undefined) agent = selector(input);
      else if (fixedAgent !== undefined) agent = fixedAgent;
      else return { ok: false, reason: 'HOST_CODER_CONFIGURATION_INVALID: agent selection is unavailable' };
    } catch {
      return { ok: false, reason: 'HOST_CODER_UNAVAILABLE: run-scoped agent selection failed' };
    }
    if (typeof agent?.turn !== 'function' || typeof agent.counters?.modelCalls !== 'number') {
      return { ok: false, reason: 'HOST_CODER_UNAVAILABLE: selected agent is invalid' };
    }
    const beforeCalls = agent.counters.modelCalls;
    currentCommentaryTracker()?.assign(roleForPurpose(purpose), 'assignment_start', undefined, purpose);
    const result = await observeSpecialist(admission.request, async () => {
      const result = await generateV02(agent, input);
      if (!result.ok) return result;
      const refs = new Set([...state.evidenceRefs, ...observed.map(item => item.path)]);
      if (result.tool) for (const item of toolEvidence(result.tool, state.repositoryRevisionDigest)) refs.add(item.path);
      currentCommentaryTracker()?.onProposal({
        role: roleForPurpose(purpose),
        proposalKind: result.proposal.kind,
        commentary: result.commentary,
        commentaryDiscarded: result.commentaryDiscarded,
        allowedEvidenceRefs: refs,
      });
      return result;
    });
    if (!result.ok) return result;
    if (result.proposal.kind !== 'inspect') return result;
    if (!result.tool || agent.counters.modelCalls <= beforeCalls) return { ok: false, reason: 'Inspect did not produce a bounded model turn and observation' };
    for (const item of toolEvidence(result.tool, state.repositoryRevisionDigest)) evidence.set(item.path, item);
    const owner = config.trustedExpectedContext?.statePort;
    if (owner) {
      const current = await reloadAuthoritativeState(state, owner, { allowAccountingChange: true });
      if (!current.ok) return { ok: false, reason: current.reason };
      state = current.state;
    }
  }
}

function toolEvidence(tool: CoderToolResult, revisionDigest: string): readonly SourceEvidence[] {
  if (tool.kind === 'read-file') return [tool.evidence];
  if (tool.kind === 'search-code') return tool.evidence;
  const identity = tool.kind === 'list-dir' ? tool.path : tool.checkId;
  return [
    {
      path: `_observations/${tool.kind}-${computeCanonicalSha256(identity).slice(7)}.json`,
      revisionDigest,
      boundedExcerpt: sanitizeText(
        JSON.stringify(tool.kind === 'list-dir' ? { kind: tool.kind, path: tool.path, entries: tool.entries } : { kind: tool.kind, checkId: tool.checkId, result: tool.result }),
      ),
      resultCount: tool.kind === 'list-dir' ? tool.entries.length : 1,
      truncated: true,
    },
  ];
}

function coderAdmissionBinds(admission: UC03CoderAdmission, task: BugTask, state: TaskState, purpose: CoderPurpose, expectedContextDigest: string): boolean {
  const requestValidation = validateProviderRequest(admission.request, {
    expectedTaskId: state.taskId,
    expectedRunId: state.runId,
    expectedRole: 'coder',
    expectedPurpose: purpose,
    expectedContextDigest,
    expectedProviderRequestId: admission.context.providerRequestId,
  });
  const admissionValidation = validateProviderAdmissionV02(admission.context, admission.trustedContext);
  return (
    requestValidation.ok &&
    admissionValidation.ok &&
    admission.context.providerRequestId === admission.request.providerRequestId &&
    admission.context.role === 'coder' &&
    admission.context.taskId === state.taskId &&
    admission.context.runId === state.runId &&
    admission.context.expectedTaskStateVersion === state.stateVersion &&
    computeCanonicalSha256(admission.context.providerRequest) === computeCanonicalSha256(admission.request) &&
    admission.context.requestContentDigest === computeRequestContentDigest(admission.request) &&
    admission.request.reservationRef === admission.context.requestReservationReceipt &&
    (purpose === 'propose-plan' ? admission.context.planApplicability === 'pre-plan-diagnostic' : planBindingMatches(admission.context, task, state))
  );
}

function planBindingMatches(context: ProviderAdmissionContextV02, task: BugTask, state: TaskState): boolean {
  return context.planApplicability === 'approved-plan' && context.planDecisionRef === state.plan?.decisionRef && context.planBindingDigest === currentPlanBindingDigest(task, state);
}

function validCoderClaim(claim: ClaimReceiptV02 | undefined, admission: ProviderAdmissionContextV02, state: TaskState): claim is ClaimReceiptV02 {
  return (
    !!claim &&
    claim.status === 'claimed' &&
    claim.subjectKind === 'provider-request' &&
    claim.taskId === state.taskId &&
    claim.runId === state.runId &&
    claim.preClaimTaskStateVersion === state.stateVersion &&
    samePaths(claim.reservationRefs, [admission.requestReservationReceipt, ...admission.budgetRefs])
  );
}

/**
 * v0.2 generation: no claim here. The model boundary (`ModelPortV02.propose`) alone reserves,
 * begins the attempt and records the outcome, so a claim on this side would be a second one.
 */
export async function generateV02(agent: CoderAgentV02, input: CoderTurnInputV02): Promise<CoderGeneration> {
  const turn: CoderTurnResultV02 = await agent.turn(input);
  if (turn.outcome === 'proposal') {
    return {
      ok: true,
      proposal: turn.proposal,
      tool: turn.tool,
      ...(turn.commentary !== undefined ? { commentary: turn.commentary } : {}),
      ...(turn.commentaryDiscarded !== undefined ? { commentaryDiscarded: turn.commentaryDiscarded } : {}),
    };
  }
  // `waiting` is a human pause, not a failure; other outcomes carry a safe code and no model text.
  return { ok: false, reason: turn.outcome === 'waiting' ? `HUMAN_WAIT:${turn.reason}` : `REAL_PROFILE_GENERATION_INVALID: ${turn.reason}` };
}
