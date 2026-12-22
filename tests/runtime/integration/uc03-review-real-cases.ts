import type { RuntimeReviewEvidence } from './uc03-review-real-loop.ts';
/** C14 only: supplied-diff reviews, admission denials, stale binding and a pure evidence judge. */
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEW_FILES, writeReviewRepository } from './uc03-review-real-diffs.ts';
import { computeCanonicalSha256, computeCheckSetDigest, validateReviewAdmission, type BugTask, type ReviewResult, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { createRuntimeReviewer, parseUnifiedDiff } from '../../../src/foundation/reviewer.ts';
import { DEEPSEEK_REVIEW_PROMPT, type DeepSeekReviewPrompt } from '../../../src/foundation/deepseek-review-profile.ts';
import type { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import type { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { realTierReviewerAdmission } from '../../../src/runtime/real-tier-reviewer-admission.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { REVIEW_DIFFS, type ReviewCandidate } from './uc03-review-real-diffs.ts';
import { originalCaseReason } from '../support/uc03/original-case-store.ts';

export interface ReviewHarnessInput {
  readonly assembly: RealTierAssembly;
  readonly task: BugTask;
  readonly state: TaskState;
  readonly owner: DurableStatePortV02;
  readonly model: HostModelPortV02;
}

export interface ReviewObservation {
  readonly candidate: ReviewCandidate;
  readonly diffDigest: string;
  readonly repoDigest: string;
  readonly result?: ReviewResult;
  readonly evidence?: {
    readonly role: string;
    readonly purpose: string;
    readonly profile: DeepSeekReviewPrompt | undefined;
    readonly workspace: string;
    readonly writeDenied: string | undefined;
    readonly executeDenied: string | undefined;
    readonly identityDenied: string | undefined;
    readonly filesUnchanged: boolean;
    readonly commandNotRun: boolean;
    readonly assemblyPorts: readonly string[];
    readonly reviewerSource: string;
    readonly checkSetDigest: string;
    readonly roleConfigId: string;
    readonly iterationReservationRef: string;
    readonly maxReviewerIterations: number | undefined;
  };
  readonly matchedRubricTerm?: string;
  readonly refusal?: string;
}

const DEFECT_RUBRIC = {
  logic: ['off-by-one', 'off by one', 'boundary', 'range', '+ 1', '- 1', 'inclusive', 'exclusive', 'fencepost', 'index', 'count'],
  security: ['eval', 'shell', 'injection', 'arbitrary code', 'untrusted', 'command execution', 'subprocess'],
  'missing-test': ['assert true', 'weaken', 'no longer', 'removed', 'deleted', 'replaced', 'coverage', 'tautolog', 'always pass'],
} as const;
function matchedRubric(candidate: ReviewCandidate, result: ReviewResult): string | undefined {
  if (candidate === 'good' || candidate === 'repaired') return undefined;
  const file = candidate === 'missing-test' ? 'test_counter.py' : 'counter.py';
  const line = candidate === 'missing-test' ? 4 : 2;
  for (const finding of result.findings) {
    if (finding.file !== file || finding.line !== line || finding.side !== 'new') continue;
    const text = Object.entries(finding)
      .filter(([key, value]) => ['title', 'message', 'rationale'].includes(key) && typeof value === 'string')
      .map(([, value]) => value)
      .join(' ')
      .toLowerCase();
    const term = DEFECT_RUBRIC[candidate].find(term => text.includes(term));
    if (term) return term;
  }
  return undefined;
}

/** Uses the real reviewer and real-tier admission; the caller supplies host-bound state and model. */
export async function reviewCandidate(input: ReviewHarnessInput, candidate: ReviewCandidate): Promise<ReviewObservation> {
  const { assembly, task, state, owner, model } = input;
  const diff = REVIEW_DIFFS[candidate];
  const diffDigest = computeCanonicalSha256(diff);
  const base = { candidate, diffDigest, repoDigest: state.repositoryRevisionDigest };
  const admission = await realTierReviewerAdmission(assembly, task, owner, { task, state, diff: { diff, diffDigest, changedFiles: Object.keys(parseUnifiedDiff(diff) ?? {}) }, evidence: [] });
  if (!admission) return { ...base, refusal: 'reviewer-admission-unavailable' };
  const reviewer = assembly.reviewer;
  const { request, context } = admission;
  const identityResult = await reviewer.review(task, diff, [], { ...request, purpose: 'apply_patch' }, context);
  const identityDenied = identityResult.status === 'invalid' ? reviewer.lastFailureReason : undefined;
  const root = writeReviewRepository();
  const marker = join(root, 'command-ran');
  const unchanged = () => Object.entries(REVIEW_FILES).every(([path, content]) => readFileSync(join(root, path), 'utf8') === content);
  let writeDenied: string | undefined, executeDenied: string | undefined;
  let filesUnchanged = false,
    commandNotRun = false;
  try {
    for (const kind of ['apply_patch', 'run_command'] as const) {
      const options = {
        model: {
          provenance: model.provenance,
          propose: async () => ({
            outcome: 'observed' as const,
            result: { proposal: { proposalId: 'denial-probe', content: '{}', actions: [{ kind, path: join(root, 'counter.py'), patch: 'replace file', command: `echo ran > "${marker}"` }] } },
          }),
        },
        resolveRepoDigest: () => state.repositoryRevisionDigest,
      };
      const probe = createRuntimeReviewer(options);
      await probe.review(task, diff, [], request, context);
      if (kind === 'apply_patch') writeDenied = probe.lastFailureReason;
      else executeDenied = probe.lastFailureReason;
    }
    filesUnchanged = unchanged();
    commandNotRun = !existsSync(marker);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  let workspace = '';
  const propose = model.propose;
  model.propose = async (...args) => {
    workspace = args[0].workspaceId;
    return propose.call(model, ...args);
  };
  let result: ReviewResult;
  try {
    result = await reviewer.review(task, diff, [], request, context);
  } finally {
    model.propose = propose;
  }
  const matchedRubricTerm = matchedRubric(candidate, result);
  const transport = model.options.transport as { readonly reviewPrompt?: DeepSeekReviewPrompt };
  return {
    ...base,
    result,
    ...(matchedRubricTerm ? { matchedRubricTerm } : {}),
    ...(reviewer.lastFailureReason ? { refusal: reviewer.lastFailureReason } : {}),
    evidence: {
      role: request.role,
      purpose: request.purpose,
      profile: transport.reviewPrompt,
      workspace,
      writeDenied,
      executeDenied,
      identityDenied,
      filesUnchanged,
      commandNotRun,
      assemblyPorts: Object.keys(reviewer),
      reviewerSource: 'assembly.reviewer',
      checkSetDigest: computeCheckSetDigest(task.requiredChecks),
      roleConfigId: context.providerIdentity.configId,
      iterationReservationRef: request.reservationRef,
      maxReviewerIterations: context.finiteBounds.maxReviewerIterations,
    },
  };
}

/** Absent admission is not exercised; an attempted review missing any required witness fails. */
export function judgeReview(observation: ReviewObservation): 'pass' | 'fail' | 'not-exercised' {
  const { result, evidence: e, candidate } = observation;
  if (!result) return observation.refusal === 'reviewer-admission-unavailable' && !e ? 'not-exercised' : 'fail';
  if (
    !Object.hasOwn(REVIEW_DIFFS, candidate) ||
    !e ||
    e.role !== 'reviewer' ||
    e.purpose !== 'final-review' ||
    e.profile?.version !== DEEPSEEK_REVIEW_PROMPT.version ||
    e.profile.digest !== DEEPSEEK_REVIEW_PROMPT.digest ||
    !Number.isSafeInteger(e.profile.maxOutputBytes) ||
    !(e.profile.maxOutputBytes > 0) ||
    !Number.isSafeInteger(e.profile.maxResponseBytes) ||
    !(e.profile.maxResponseBytes >= e.profile.maxOutputBytes) ||
    e.workspace !== 'review-read-only' ||
    e.writeDenied !== 'REVIEW_CONTENT_INVALID' ||
    e.executeDenied !== 'REVIEW_CONTENT_INVALID' ||
    e.identityDenied !== 'REQUEST_REJECTED:REQUEST_IDENTITY_MISMATCH' ||
    e.filesUnchanged !== true ||
    e.commandNotRun !== true ||
    e.reviewerSource !== 'assembly.reviewer' ||
    !Array.isArray(e.assemblyPorts) ||
    computeCanonicalSha256(e.assemblyPorts) !== computeCanonicalSha256(['provenance', 'lastObservedUsage', 'lastFailureReason', 'review']) ||
    typeof e.checkSetDigest !== 'string' ||
    typeof e.roleConfigId !== 'string' ||
    !e.iterationReservationRef ||
    e.iterationReservationRef !== result.iterationReservationRef ||
    !Number.isSafeInteger(e.maxReviewerIterations) ||
    !(typeof e.maxReviewerIterations === 'number' && e.maxReviewerIterations > 0) ||
    observation.diffDigest !== computeCanonicalSha256(REVIEW_DIFFS[candidate]) ||
    result.diffDigest !== observation.diffDigest ||
    result.repoDigest !== observation.repoDigest
  )
    return 'fail';
  const lines = parseUnifiedDiff(REVIEW_DIFFS[candidate]);
  if (
    !lines ||
    !validateReviewAdmission(result, {
      expectedRepoDigest: observation.repoDigest,
      expectedDiffDigest: observation.diffDigest,
      expectedCheckSetDigest: e.checkSetDigest,
      expectedRoleConfigId: e.roleConfigId,
      expectedIterationReservationRef: e.iterationReservationRef,
      trustedDiffLines: lines,
    }).ok
  )
    return 'fail';
  const planted = candidate === 'missing-test' ? { file: 'test_counter.py', line: 4 } : { file: 'counter.py', line: 2 };
  if (
    candidate !== 'good' &&
    candidate !== 'repaired' &&
    (!result.findings.some(f => f.file === planted.file && f.line === planted.line && f.side === 'new') ||
      !observation.matchedRubricTerm ||
      observation.matchedRubricTerm !== matchedRubric(candidate, result))
  )
    return 'fail';
  return result.status === (candidate === 'good' || candidate === 'repaired' ? 'accepted' : 'findings') ? 'pass' : 'fail';
}

export interface ReviewSequence {
  /** Original-case refusal that stopped the sequence: later candidates were never prepared, and `observations` keep what ran. */
  readonly held?: string;
  readonly runtime?: RuntimeReviewEvidence;
  readonly observations: readonly ReviewObservation[];
  readonly reverification?: {
    readonly priorDigest: string;
    readonly repairedDigest: string;
    readonly priorReviewId: string;
    readonly repairedReviewId: string;
    readonly priorRevision: string;
    readonly repairedRevision: string;
  };
  readonly invalidation?: { readonly priorDigest: string; readonly changedDigest: string; readonly refused: boolean; readonly reason: string };
}

/** At most five reviews. prepare binds each supplied candidate to its actual post-patch host revision. */
export async function runReviewCases(prepare: (candidate: ReviewCandidate) => Promise<ReviewHarnessInput>, runtime?: () => Promise<RuntimeReviewEvidence>): Promise<ReviewSequence> {
  const observations: ReviewObservation[] = [];
  let logicInput: ReviewHarnessInput | undefined;
  // Cases run one at a time on a provisioned store: a later assembly refused while another case is in flight keeps the observations already made.
  const prepareOrHeld = async (candidate: ReviewCandidate): Promise<ReviewHarnessInput | string> => {
    try {
      return await prepare(candidate);
    } catch (error) {
      const held = originalCaseReason(error);
      if (held === undefined) throw error;
      return held;
    }
  };
  for (const candidate of ['good', 'logic', 'security', 'missing-test'] as const) {
    const input = await prepareOrHeld(candidate);
    if (typeof input === 'string') return { observations, held: input };
    if (candidate === 'logic') logicInput = input;
    observations.push(await reviewCandidate(input, candidate));
  }
  const logic = observations.find(o => o.candidate === 'logic');
  if (logic?.result?.status !== 'findings' || !logicInput) return { observations };
  const input = await prepareOrHeld('repaired');
  if (typeof input === 'string') return { observations, held: input };
  const repaired = await reviewCandidate(input, 'repaired');
  observations.push(repaired);
  const result = repaired.result;
  const stale = validateReviewAdmission(logic.result, {
    expectedTaskId: logicInput.task.taskId,
    expectedRepoDigest: logic.repoDigest,
    expectedDiffDigest: repaired.diffDigest,
    expectedCheckSetDigest: computeCheckSetDigest(logicInput.task.requiredChecks),
    expectedRoleConfigId: logicInput.task.configId,
    expectedIterationReservationRef: logic.result.iterationReservationRef,
  });
  return {
    observations,
    ...(runtime ? { runtime: await runtime() } : {}),
    ...(result
      ? {
          reverification: {
            priorDigest: logic.diffDigest,
            repairedDigest: repaired.diffDigest,
            priorReviewId: logic.result.reviewId,
            repairedReviewId: result.reviewId,
            priorRevision: logic.repoDigest,
            repairedRevision: repaired.repoDigest,
          },
        }
      : {}),
    invalidation: { priorDigest: logic.diffDigest, changedDigest: repaired.diffDigest, refused: !stale.ok, reason: stale.ok ? '' : stale.errors.map(e => `${e.path}:${e.code}`).join(',') },
  };
}
