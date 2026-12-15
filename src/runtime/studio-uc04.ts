import { createHash } from 'node:crypto';
import { runCli } from '../persistence/cli.ts';
import { compactContext } from '../persistence/inspection.ts';
import { mergeLedgers } from '../persistence/recovery-ledgers.ts';
import { DurableStore, isSafeStorageId } from '../persistence/store.ts';
import type { WorkspaceUc04TaskContext } from './workspace-ui-uc04.ts';

interface RecoveryInput {
  readonly taskId: string;
  readonly action: 'inspect' | 'pause' | 'resume' | 'compact';
  readonly version?: string;
}

interface RecoveryView {
  readonly summary: string;
  readonly details: string[];
  readonly version: string;
  readonly actions: string[];
  readonly failed?: boolean;
}

function refused(summary: string): RecoveryView {
  return { summary, details: [], version: '', actions: [], failed: true };
}

/** Re-read local authority for every action. Only Studio actions share this lock.
 * The CLI owns pause and checkpoint reconciliation. Its raw output stays private.
 */
export function createRecoveryOwner(ctx: WorkspaceUc04TaskContext): (input: RecoveryInput) => Promise<RecoveryView> {
  const store = new DurableStore(ctx.storeRoot);
  async function inspect(taskId: string, action: RecoveryInput['action'], afterMutation = false): Promise<RecoveryView> {
    const task = await store.loadTaskState(taskId);
    const checkpoint = await store.loadLatestCheckpoint(taskId);
    const state = task ?? checkpoint?.state;
    if (task && checkpoint && (checkpoint.stateVersion > task.stateVersion || checkpoint.runId !== task.runId)) {
      return refused('Conflicting task and checkpoint. Ask the task owner to reconcile them.');
    }
    if (!state || state.taskId !== taskId || !isSafeStorageId(state.runId)) return refused('Task unavailable. Check the selected task.');
    const journal = await store.loadBudgetJournal(taskId);
    const claims = await store.loadDispatchClaims(taskId);
    const ledgers = mergeLedgers(journal?.ledgers ?? [], state.budgetLedgers);
    const details = [`Task ${taskId} · Run ${state.runId}`];
    for (const ledger of ledgers.slice(0, 10)) {
      details.push(`${ledger.scope} ${ledger.kind} used ${ledger.consumed} of ${ledger.limit}`);
    }
    if (action === 'compact' && task) {
      const compact = compactContext(state);
      details.push(`${compact.completedWork.length} of ${state.plan.length} steps done · ${compact.openRisks.length} open risks · ${compact.constraints.length} constraints`);
    }
    const pause = await store.loadPauseRecord(taskId);
    const version = createHash('sha256')
      .update(JSON.stringify([task, pause, checkpoint?.checksum, journal, claims]))
      .digest('hex');
    const actions = task ? ['compact'] : [];
    if (state.pendingApproval || state.status === 'waiting_approval') details.push('Approval required. Check the approval request.');
    else if (state.status === 'failed' || state.status === 'completed') details.push('Terminal task. No further recovery actions.');
    else if (state.status === 'paused' && !pause?.active) details.push('Recovery hold. Ask the task owner to reconcile it.');
    else if (pause?.active || !task) {
      if (!checkpoint) details.push('Resume requires a checkpoint. Contact the task owner.');
      else if (ledgers.some(ledger => ledger.consumed >= ledger.limit)) details.push('Budget limit reached. Check with the task owner.');
      else if (pause?.outstandingAttemptRefs.length || claims.some(claim => claim.phase !== 'reconciled') || ledgers.some(ledger => ledger.reservations.length))
        details.push('Work remains in flight. Inspect again after settlement.');
      else actions.unshift('resume');
    } else actions.unshift('pause');
    const status = pause?.active ? 'paused' : state.status;
    const failed = afterMutation && (action === 'resume' ? status !== 'running' && status !== 'completed' : status !== 'paused');
    return { ...(failed ? { failed: true } : {}), summary: !task ? `Checkpoint only. Last state was ${state.status}.` : `Task is ${status}.`, details, version, actions };
  }

  return async ({ taskId, action, version }) => {
    if (!isSafeStorageId(taskId)) return refused('Invalid task. Check the selected task.');
    try {
      if (action === 'inspect') return await inspect(taskId, action);
      return await store.withLock(`studio-${createHash('sha256').update(taskId).digest('hex')}`, async () => {
        // Bind the CLI read and its owner compare-and-set to the same pause generation.
        const expectedPauseRevision = (await store.loadPauseRecord(taskId))?.revision ?? null;
        const current = await inspect(taskId, action);
        if (current.failed) return current;
        if (!version || current.version !== version) return refused('Task state changed. Inspect again before continuing.');
        if (!current.actions.includes(action)) return refused('Action unavailable in this state. Inspect the task again.');
        if (action === 'compact') return current;
        const result = await runCli([action, taskId], store, { repoRoot: ctx.repoRoot, expectedPauseRevision });
        if (result.exitCode !== 0) return refused('Task owner refused the action. Check the workspace and inspect again.');
        return inspect(taskId, action, true);
      });
    } catch {
      return refused('Task state unavailable. Inspect again to confirm the outcome.');
    }
  };
}
