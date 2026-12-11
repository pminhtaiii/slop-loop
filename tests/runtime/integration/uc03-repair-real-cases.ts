/** Runs T029 through the shared real composition. Observation wrappers forward every original effect. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { executeRealTierCase } from '../../../src/runtime/real-tier-case-run.ts';
import { bindRealTierTask, type RealTierBoundTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import type { RealTierAssembly, resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { runUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { createRepairNode } from '../../../src/uc03/graph-nodes.ts';
import type { UC03GraphPorts } from '../../../src/uc03/graph-types.ts';
import type { TrustedReplanDirection } from '../../../src/uc03/repair-types.ts';
import type { UC03GraphState } from '../../../src/uc03/graph-state.ts';
import type { ExecuteRealTierCaseOptions } from '../../../src/runtime/real-tier-case-run.ts';
import type { CaseStageOptions, CaseOutcome } from './uc03-success-real-run-cases.ts';
import { CASE_EVIDENCE_SCHEMA } from './uc03-success-real-record.ts';
import { REPAIR_CASES, type RepairCase } from './uc03-repair-real-fixtures.ts';
import { judgeRepair, type BudgetWitness, type CheckObservation, type RepairRequest, type PauseObservation, type RepairArtifact, type RepairObservation } from './uc03-repair-real-observation.ts';

export interface RepairStageOptions extends CaseStageOptions {
  readonly decideFeedback?: ExecuteRealTierCaseOptions['decideFeedback'];
  readonly directions: Map<string, TrustedReplanDirection>;
}

/** Only the exact live operator revise direction can authorize the owner's material replan transaction. */
export function verifyRepairDirection(directions: ReadonlyMap<string, TrustedReplanDirection>, state: TaskState, direction: TrustedReplanDirection): boolean {
  const recorded = directions.get(state.taskId);
  return recorded !== undefined && computeCanonicalSha256(recorded) === computeCanonicalSha256(direction) && recorded.stateVersion === state.stateVersion;
}

async function requiredState(assembly: RealTierAssembly, taskId: string): Promise<TaskState> {
  const state = await assembly.components.statePort.loadTask(taskId);
  if (state === null) throw new Error('REPAIR_TASK_MISSING');
  return state;
}

/** Isolated, disposable repair-node witnesses use the same durable owner and real model ports. */
async function budgetWitness(assembly: RealTierAssembly, binding: RealTierBoundTask, kind: 'absent' | 'exhausted', fetches: () => number): Promise<BudgetWitness> {
  const task = { ...binding.task, taskId: `${binding.task.taskId}-${kind}` };
  const seed = seedTaskState(task, { taskId: task.taskId, runId: `run-${task.taskId}`, workspaceId: `ws-${task.taskId}` });
  const before: TaskState = {
    ...seed,
    node: 'Repair',
    budgetLedgers: seed.budgetLedgers?.flatMap(ledger => (ledger.scope === 'task' && ledger.kind === 'repair' ? (kind === 'absent' ? [] : [{ ...ledger, consumed: ledger.limit }]) : [ledger])),
  };
  const statePort = assembly.owners.taskOwners({ taskId: task.taskId, workspaceId: before.workspaceId, repositoryId: task.repositoryId }).statePort;
  await statePort.transition(before, 0);
  const ports: UC03GraphPorts = {
    statePort,
    repositoryPort: binding.ports.repositoryPort,
    modelPort: binding.ports.modelPort,
    reviewerPort: assembly.reviewer,
    approvalPort: assembly.components.approvalPort,
  };
  // Accounting must refuse before this generation can select or call its real coder.
  const generationV02 = createHostCoderGeneration({
    model: binding.ports.modelPort,
    repository: binding.ports.repositoryPort,
    guardedRead: binding.ports.guardedRead,
    admissionContextForCheck: binding.config.trustedExpectedContext.admissionContextForCheck,
    budget: { maxModelCalls: 4, maxActiveMs: 60000, maxRepairs: 1, maxReplans: 3 },
  });
  const input: UC03GraphState = {
    task,
    state: before,
    baseline: undefined,
    verificationResults: [],
    reviewResult: undefined,
    reviewRequest: undefined,
    patchAdmission: undefined,
    patchReceipt: undefined,
    failureEvidence: [],
    finalReport: undefined,
    reasons: [],
    terminalOutcome: undefined,
    milestones: [],
  };
  const fetchesBefore = fetches();
  const result = await createRepairNode(ports, { mode: 'production', generationV02, coderAdmission: binding.config.coderAdmission })(input);
  return {
    kind,
    before,
    after: await requiredState(assembly, task.taskId),
    fetchesBefore,
    fetchesAfter: fetches(),
    patches: 0,
    outcome: result.terminalOutcome ?? 'none',
    reasons: result.reasons ?? [],
  };
}

async function runAttempt(assembly: RealTierAssembly, caseId: RepairCase, options: RepairStageOptions, workingCopyRoot: string): Promise<RepairObservation> {
  const checks: CheckObservation[] = [],
    repairRequests: RepairRequest[] = [],
    pauses: PauseObservation[] = [];
  let patches = 0;
  const fetches = options.fetches ?? (() => -1);
  const observer: typeof runUC03GraphV02 = async (task, ports, config, initial) => {
    const executionGuard: typeof ports.executionGuard = {
      provenance: ports.executionGuard.provenance,
      executionGuardApiVersion: '0.2.0',
      validateAndExecute: async (action, state, context) => {
        const result = await ports.executionGuard.validateAndExecute(action, state, context);
        if (action.kind === 'apply_patch') patches++;
        if (action.kind === 'run_command' && context.checkId) {
          const check = task.requiredChecks.find(item => item.checkId === context.checkId);
          const command = result.result;
          const exitCode = typeof command === 'object' && command !== null && 'exitCode' in command ? command.exitCode : undefined;
          checks.push({
            node: state.node,
            checkId: context.checkId,
            purpose: check?.purpose ?? 'unknown',
            outcome: result.outcome === 'success' && typeof exitCode === 'number' ? (exitCode === 0 ? 'pass' : 'fail') : 'error',
            actionId: action.actionId,
            revision: context.canonicalRevision,
          });
        }
        return result;
      },
    };
    const generation = config.generation;
    const agentFor = generation?.agentFor;
    const observedGeneration =
      agentFor === undefined
        ? generation
        : {
            agentFor: (input: Parameters<NonNullable<typeof agentFor>>[0]) => {
              const agent = agentFor(input);
              return {
                get counters() {
                  return agent.counters;
                },
                get provenance() {
                  return agent.provenance;
                },
                turn: async (turn: Parameters<typeof agent.turn>[0]) => {
                  const before = agent.counters.modelCalls;
                  const result = await agent.turn(turn);
                  // Keep only the first repair request, whose evidence is exclusively sanitized failure metadata.
                  if (turn.purpose === 'propose-repair' && turn.evidence.every(item => item.path.startsWith('_observations/repair-failure-'))) {
                    repairRequests.push({
                      state: structuredClone(turn.state),
                      evidence: structuredClone(turn.evidence),
                      contextDigest: turn.admission.request.contextDigest,
                      dispatched: agent.counters.modelCalls > before,
                    });
                  }
                  return result;
                },
              };
            },
          };
    return (options.runGraph ?? runUC03GraphV02)(
      task,
      { ...ports, executionGuard },
      { ...config, generation: observedGeneration, trustedExpectedContext: { ...config.trustedExpectedContext, executionGuard } },
      initial,
    );
  };
  const observePause = async (kind: PauseObservation['kind'], taskId: string, decision: string | undefined) => {
    const state = await requiredState(assembly, taskId);
    pauses.push({ kind, state: structuredClone(state), fetches: fetches(), patches, decision: decision ?? null });
    return state;
  };
  const execution = await executeRealTierCase({
    assembly,
    caseId,
    pins: options.pins,
    identity: options.identity,
    binding: options.binding,
    workingCopyRoot,
    runGraph: observer,
    decideApproval: async (id, target) => {
      // Snapshot the pending state before the operator records its decision.
      const state = await requiredState(assembly, target.taskId);
      const decision = await options.decideApproval?.(id, target);
      pauses.push({ kind: 'approval', state: structuredClone(state), fetches: fetches(), patches, decision: decision ?? null });
      return decision;
    },
    decideFeedback: async (id, target) => {
      const decision = await options.decideFeedback?.(id, target);
      const state = await observePause('feedback', target.taskId, decision);
      if (decision === 'revise' && state.plan && state.activeDecisionId)
        options.directions.set(state.taskId, {
          directive: 'revise',
          taskId: state.taskId,
          workspaceId: state.workspaceId,
          repositoryRevisionDigest: state.repositoryRevisionDigest,
          stateVersion: state.stateVersion,
          planVersion: state.planVersion,
          rejectedDecisionId: state.activeDecisionId,
          strategyDigest: state.plan.strategyDigest,
        });
      return decision;
    },
  });
  return {
    identity: execution.identity ?? { taskId: '', runId: '', workspaceId: '' },
    outcome: execution.result?.outcome ?? 'binding-failed',
    reasons: execution.result?.reasons ?? [execution.reasonCode ?? 'binding-failed'],
    state: execution.result?.state ?? null,
    checks,
    repairRequests,
    pauses,
    patches,
    finalFetches: fetches(),
  };
}

/** One fresh assembly per case; C04 deliberately rebinds its durable task through that same assembly. */
export async function runRepairStage(assemble: (caseId: RepairCase) => ReturnType<typeof resolveRealTierAssembly>, options: RepairStageOptions): Promise<readonly CaseOutcome[]> {
  if (!options.fetches) throw new Error('REPAIR_FETCH_COUNTER_REQUIRED');
  const outcomes: CaseOutcome[] = [];
  for (const caseId of REPAIR_CASES) {
    if (!options.binding) throw new Error('REPAIR_BINDING_REQUIRED');
    const assembly = assemble(caseId);
    if (assembly.status !== 'assembly-ready') {
      outcomes.push({ record: { stage: 'case', caseId, outcome: 'not-run', reasonCode: assembly.reasonCode } });
      continue;
    }
    const workingCopyRoot = mkdtempSync(join(tmpdir(), 'uc03-repair-copy-'));
    try {
      let observation: RepairObservation;
      if (caseId === 'C10') {
        const binding = await bindRealTierTask(assembly, { caseId, pins: options.pins, identity: options.identity, workingCopyRoot });
        if (binding.status !== 'task-bound') throw new Error(`REPAIR_BINDING_${binding.reasonCode}`);
        const budgets: BudgetWitness[] = [];
        for (const kind of ['absent', 'exhausted'] as const) budgets.push(await budgetWitness(assembly, binding, kind, options.fetches ?? (() => -1)));
        observation = {
          identity: binding.ids,
          state: await requiredState(assembly, binding.ids.taskId),
          outcome: 'INCOMPLETE',
          reasons: [],
          checks: [],
          repairRequests: [],
          pauses: [],
          patches: 0,
          finalFetches: options.fetches?.() ?? -1,
          budgets,
        };
      } else {
        observation = await runAttempt(assembly, caseId, options, workingCopyRoot);
        if (caseId === 'C04' && observation.state) {
          const before = await requiredState(assembly, observation.identity.taskId);
          const start = options.fetches?.() ?? -1;
          const next = await runAttempt(assembly, caseId, options, workingCopyRoot);
          observation = {
            ...observation,
            newRunId: 'blocked: runtime gap',
            freshAssembly: 'deferred: T032 restart',
            rebound: {
              identity: next.identity,
              before,
              after: await requiredState(assembly, observation.identity.taskId),
              fetches: (options.fetches?.() ?? -1) - start,
              patches: next.patches,
              outcome: next.outcome,
              reasons: next.reasons,
            },
          };
        }
      }
      const verdict = judgeRepair(caseId, observation);
      const body: RepairArtifact = { schema: 'uc03-repair-real/1', caseId, campaignId: options.campaignId ?? '', binding: options.binding, observation };
      // The shared campaign writer preserves this case-specific payload verbatim in its evidence tuple.
      const artifact = {
        schema: CASE_EVIDENCE_SCHEMA as typeof CASE_EVIDENCE_SCHEMA,
        caseId,
        campaignId: body.campaignId,
        attempt: 1,
        binding: body.binding,
        identity: observation.identity,
        finalSnapshotDigest: null,
        evidence: {},
        accounting: { claims: 0, attempts: 0, outcomes: 0 },
        repair: body,
      };
      outcomes.push({
        record: {
          stage: 'case',
          caseId,
          outcome: verdict === 'not-exercised' ? 'not-run' : verdict,
          ...(verdict === 'not-exercised' ? { reasonCode: 'not-exercised' } : {}),
          facts: { workflow: observation.outcome },
        },
        artifact,
      });
    } finally {
      // The admitted W1 copy remains inspection/recovery evidence after terminal disposition.
    }
  }
  return outcomes;
}
