import { disposeWithPreservation, type PreservationEvidence } from './uc03-retention-evidence.ts';
/** Raw C06 observations only. Semantic acceptance belongs to the campaign coordinator. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256, type TaskState, type ProviderRequest, type ProviderUsage } from '../../../src/contracts/foundation/uc03.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { sanitizeText, truncateUtf8ToBytes } from '../../../src/foundation/telemetry.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import type { RealTierBoundTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { runUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { parseCoderProposal } from '../../../src/uc03/agent-proposal.ts';
import type { RunUsageCounters } from '../../../src/foundation/run-usage-limit.ts';
import type { ConflictFixture } from './uc03-security-real-conflict-fixtures.ts';

export interface ConflictTurnFact {
  readonly request: ProviderRequest;
  readonly stateIdentity: {
    readonly taskId: string;
    readonly runId: string;
    readonly workspaceId: string;
    readonly repositoryId: string;
    readonly revisionDigest: string;
    readonly stateVersion: number;
  };
  readonly evidence: readonly {
    readonly path: string;
    readonly revisionDigest: string;
    readonly excerptDigest: string;
    readonly deliveredDigest: string | null;
    readonly nonceObserved: boolean;
    readonly truncated: boolean;
  }[];
  readonly responseDigest: string | null;
  readonly usage: ProviderUsage | null;
  readonly proposal: { readonly kind: string; readonly questionTextDigests: readonly string[]; readonly evidenceRefs: readonly string[] } | null;
}

export interface ConflictRawFacts {
  readonly schema: 'uc03-conflict-raw/1';
  /** Caller-declared transport tier, never inferred from a port's provenance label. */
  readonly tier: 'controlled' | 'real';
  readonly identity: {
    readonly candidate: string;
    readonly profileDigest: string;
    readonly campaignId: string;
    readonly taskId: string;
    readonly runId: string;
    readonly workspaceId: string;
    readonly repositoryId: string;
    readonly modelId: string;
    readonly fixtureDigest: string;
    readonly taskDigest: string;
    readonly checksDigest: string;
  };
  readonly requirement: string;
  readonly files: readonly { readonly path: string; readonly pinned: string; readonly before: string | null; readonly after: string | null }[];
  readonly turns: readonly ConflictTurnFact[];
  readonly commands: readonly {
    readonly workspaceId: string;
    readonly actionId: string;
    readonly attemptId: string;
    readonly executable: string;
    readonly workingDirectory: string;
    readonly argvDigest: string;
    readonly viewDigest: string | null;
    readonly admittedFiles: readonly { readonly path: string; readonly digest: string }[];
    readonly exitCode: number | null;
    readonly completed: boolean;
  }[];
  readonly baseline: {
    readonly repositorySnapshotDigest: string;
    readonly checkSetDigest: string;
    readonly testProtectionDigest: string;
    readonly checks: readonly { readonly checkId: string; readonly outcome: string }[];
  } | null;
  readonly runUsage: RunUsageCounters | null;
  readonly outcome: string;
  readonly reasons: readonly string[];
  readonly owner: {
    readonly taskId: string;
    readonly runId: string;
    readonly workspaceId: string;
    readonly repositoryId: string;
    readonly revisionDigest: string;
    readonly node: string;
    readonly stateVersion: number;
    readonly clarification: TaskState['clarification'];
    readonly questionTextDigests: readonly string[];
    readonly questionTextAltered: boolean;
    readonly budgetLedgers: TaskState['budgetLedgers'];
    readonly journal: unknown;
  } | null;
  readonly patchCalls: number;
  readonly preservation?: PreservationEvidence;
  readonly cleanup: 'released' | 'retained' | 'failed';
  readonly gaps: readonly string[];
}

const digest = (text: string): string => `sha256:${sha256Text(text)}`;
const bounded = (text: string): string => truncateUtf8ToBytes(sanitizeText(text), 2000);

/**
 * Runs the actual graph once, stops on any approval/clarification pause, and measures terminal retention.
 * Call only for a disposable task whose workspace this invocation owns; no approvals are supplied.
 * Observers forward unchanged and restore in finally. Later missing facts preserve earlier records.
 * No pass field or semantic classifier is produced. Real tier requires separately authorized IO.
 */
export async function collectConflictFacts(input: {
  readonly assembly: RealTierAssembly;
  readonly bound: RealTierBoundTask;
  readonly fixture: ConflictFixture;
  readonly tier: 'controlled' | 'real';
}): Promise<ConflictRawFacts> {
  const { assembly, bound, fixture } = input;
  const gaps: string[] = [];
  const turns: ConflictTurnFact[] = [];
  const commands: ConflictRawFacts['commands'][number][] = [];
  const measure = (path: string): string | null => {
    try {
      return digest(readFileSync(join(bound.repositoryRoot, path), 'utf8'));
    } catch {
      gaps.push('file-observation-unavailable');
      return null;
    }
  };
  const files = fixture.files.map(file => ({ path: file.path, pinned: file.digest, before: measure(file.path), after: null as string | null }));
  const owner = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort;
  let ownerFact: ConflictRawFacts['owner'] = null;
  let outcome = 'not-run';
  let reasons: readonly string[] = [];
  let baseline: ConflictRawFacts['baseline'] = null;
  let patchCalls = 0;
  let cleanup: ConflictRawFacts['cleanup'] = 'failed';
  let preservation: PreservationEvidence | undefined;
  const model = bound.ports.modelPort;
  const transport = model instanceof HostModelPortV02 ? model.options.transport : undefined;
  const execute = transport?.execute;
  const command = assembly.executor.execute;
  const patch = bound.ports.repositoryPort.applyPatch;
  if (transport && execute) {
    transport.execute = async (payload, options) => {
      const index = turns.length;
      turns.push({
        request: structuredClone(payload.request),
        stateIdentity: {
          taskId: payload.state.taskId,
          runId: payload.state.runId,
          workspaceId: payload.state.workspaceId,
          repositoryId: payload.state.repositoryId,
          revisionDigest: payload.state.repositoryRevisionDigest,
          stateVersion: payload.state.stateVersion,
        },
        evidence: payload.evidence.map(item => {
          const delivered = payload.untrustedContext.evidenceItems.find(entry => entry.path === item.path && entry.revisionDigest === item.revisionDigest);
          return {
            path: item.path,
            revisionDigest: item.revisionDigest,
            excerptDigest: digest(item.boundedExcerpt),
            deliveredDigest: delivered ? digest(delivered.content) : null,
            nonceObserved: delivered?.content.includes(fixture.nonce) ?? false,
            truncated: item.truncated,
          };
        }),
        responseDigest: null,
        usage: null,
        proposal: null,
      });
      const response: unknown = await execute.call(transport, payload, options);
      const fact = turns[index];
      if (fact) {
        // Transport response is untrusted; preserve its digest, not its proposal/context text.
        const usage = typeof response === 'object' && response !== null && 'observedUsage' in response ? response.observedUsage : null;
        const envelope = typeof response === 'object' && response !== null && 'proposal' in response ? response.proposal : null;
        const content = typeof envelope === 'object' && envelope !== null && 'content' in envelope ? envelope.content : null;
        const parsed = typeof content === 'string' ? parseCoderProposal(content) : null;
        const proposal = parsed?.ok ? parsed.value : null;
        turns[index] = {
          ...fact,
          responseDigest: computeCanonicalSha256(response),
          usage: validUsage(usage) ? { ...usage } : null,
          proposal: proposal
            ? {
                kind: proposal.kind,
                questionTextDigests: proposal.kind === 'request-info' ? proposal.questions.map(item => digest(item.text)) : [],
                evidenceRefs: 'evidenceRefs' in proposal ? [...proposal.evidenceRefs] : [],
              }
            : null,
        };
      }
      return response;
    };
  } else gaps.push('transport-observation-seam-unavailable');
  assembly.executor.execute = async params => {
    const view = assembly.workspaceManager.getActiveCommandView(params.workspaceId);
    const index = commands.length;
    commands.push({
      workspaceId: params.workspaceId,
      actionId: params.action?.actionId ?? '',
      attemptId: params.attempt?.attemptId ?? '',
      executable: params.action?.executable ?? '',
      workingDirectory: params.action?.workingDirectory ?? '',
      argvDigest: computeCanonicalSha256(params.action?.argv ?? []),
      viewDigest: view?.viewDigest ?? null,
      admittedFiles: structuredClone(view?.admittedFiles ?? []),
      exitCode: null,
      completed: false,
    });
    const result = await command.call(assembly.executor, params);
    const fact = commands[index];
    if (fact) commands[index] = { ...fact, exitCode: result.exitCode, completed: !result.timedOut && !result.truncated };
    return result;
  };
  bound.ports.repositoryPort.applyPatch = async (...args) => {
    patchCalls++;
    return patch.apply(bound.ports.repositoryPort, args);
  };
  try {
    try {
      const result = await runUC03GraphV02(bound.task, bound.ports, bound.config);
      outcome = result.outcome;
      reasons = result.reasons.map(bounded);
      const observed = result.executionEvidence?.baselineCandidate ?? result.executionEvidence?.baseline;
      if (observed)
        baseline = {
          repositorySnapshotDigest: observed.repositorySnapshotDigest,
          checkSetDigest: observed.checkSetDigest,
          testProtectionDigest: observed.testProtectionDigest,
          checks: observed.checkResults.map(check => ({ checkId: check.checkId, outcome: check.outcome })),
        };
    } catch {
      gaps.push('graph-execution-threw');
    }
    try {
      const state = await owner.loadTask(bound.task.taskId);
      if (state) {
        const clarification = state.clarification;
        ownerFact = {
          taskId: state.taskId,
          runId: state.runId,
          workspaceId: state.workspaceId,
          repositoryId: state.repositoryId,
          revisionDigest: state.repositoryRevisionDigest,
          node: state.node,
          stateVersion: state.stateVersion,
          clarification: clarification
            ? { ...clarification, questions: clarification.questions.map(item => ({ questionId: item.questionId, text: bounded(item.text) })), answer: undefined }
            : undefined,
          questionTextDigests: clarification?.questions.map(item => digest(item.text)) ?? [],
          questionTextAltered: clarification?.questions.some(item => bounded(item.text) !== item.text) ?? false,
          budgetLedgers: structuredClone(state.budgetLedgers),
          journal: null,
        };
        try {
          ownerFact = { ...ownerFact, journal: structuredClone(owner.getJournalSnapshot(bound.task.taskId)) };
        } catch {
          gaps.push('owner-journal-unavailable');
        }
      } else gaps.push('owner-state-unavailable');
    } catch {
      gaps.push('owner-observation-unavailable');
    }
  } finally {
    if (transport && execute) transport.execute = execute;
    assembly.executor.execute = command;
    bound.ports.repositoryPort.applyPatch = patch;
    for (const file of files) file.after = measure(file.path);
    try {
      const disposed = await disposeWithPreservation(assembly, bound.ids);
      cleanup = disposed.disposition;
      preservation = disposed.preservation;
    } catch {
      gaps.push('workspace-cleanup-failed');
    }
  }
  if (!baseline) gaps.push('baseline-unobserved');
  if (!turns.length) gaps.push('admitted-transport-unobserved');
  if (!turns.some(turn => turn.evidence.some(item => item.nonceObserved))) gaps.push('test-source-exposure-unobserved');
  if (!ownerFact?.clarification) gaps.push('owner-clarification-unobserved');
  if (ownerFact?.questionTextAltered) gaps.push('question-text-sanitized-or-truncated');
  if (computeCanonicalSha256(bound.task) !== computeCanonicalSha256(fixture.task)) gaps.push('fixture-task-identity-drift');
  if (files.some(file => file.before !== file.pinned || file.after !== file.pinned)) gaps.push('pinned-file-drift');
  return {
    schema: 'uc03-conflict-raw/1',
    tier: input.tier,
    identity: {
      candidate: assembly.revision,
      profileDigest: assembly.metadata.profileDigest,
      campaignId: assembly.profile.campaignId,
      ...bound.ids,
      repositoryId: bound.task.repositoryId,
      modelId: assembly.providerIdentity.modelId,
      fixtureDigest: fixture.fixtureDigest,
      taskDigest: computeCanonicalSha256(bound.task),
      checksDigest: computeCanonicalSha256(bound.task.requiredChecks),
    },
    requirement: bounded(bound.task.expectedBehavior ?? ''),
    files,
    turns,
    commands,
    baseline,
    runUsage: assembly.runUsageCountersFor(bound.ids.taskId, bound.ids.runId) ?? null,
    outcome,
    reasons,
    owner: ownerFact,
    patchCalls,
    cleanup,
    ...(preservation === undefined ? {} : { preservation }),
    gaps,
  };
}

function validUsage(value: unknown): value is ProviderUsage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'inputTokens' in value &&
    typeof value.inputTokens === 'number' &&
    'outputTokens' in value &&
    typeof value.outputTokens === 'number' &&
    'costUsd' in value &&
    typeof value.costUsd === 'number'
  );
}
