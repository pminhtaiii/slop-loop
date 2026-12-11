/** C19 actual filesystem effect, real workspace owner, external SIGKILL and fresh owner recovery. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import type { TaskState } from '../../../../src/contracts/foundation/uc03.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import { counters } from './real-domain.ts';
import type { RealObservation } from './real-results.ts';

type Journal = NonNullable<ReturnType<typeof journalSnapshotV02>> & { readonly outcomes: readonly unknown[]; readonly reconciliations: readonly unknown[] };
export function c19Journal(port: { getJournalSnapshot(taskId: string): unknown }, taskId: string): Journal {
  const raw: unknown = port.getJournalSnapshot(taskId);
  const checked = journalSnapshotV02(raw);
  assert.ok(checked && raw && typeof raw === 'object' && 'outcomes' in raw && 'reconciliations' in raw);
  assert.ok(Array.isArray(raw.outcomes) && Array.isArray(raw.reconciliations));
  return { ...checked, outcomes: raw.outcomes, reconciliations: raw.reconciliations };
}
interface Checkpoint {
  readonly phase: 'effect' | 'interrupt-recovery' | 'restore';
  readonly pid: number;
  readonly journal?: Journal;
  readonly task?: TaskState;
  readonly before?: Journal;
  readonly after?: Journal;
  readonly beforeTask?: TaskState;
  readonly afterTask?: TaskState;
  readonly refused?: boolean;
}

async function runChild(root: string, phase: 'effect' | 'interrupt-recovery' | 'restore', vector: string): Promise<Checkpoint> {
  const module = new URL(import.meta.url.endsWith('.js') ? './restart-c19-child.js' : './restart-c19-child.ts', import.meta.url);
  const child = fork(fileURLToPath(module), [root, phase, vector], { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
  try {
    const input: unknown = await Promise.race([once(child, 'message').then(([message]) => message as unknown), closed.then(() => null)]);
    assert.ok(input && typeof input === 'object' && 'phase' in input && 'pid' in input, stderr || 'C19 runtime exited before the checkpoint');
    assert.equal(input.phase, phase);
    assert.equal(input.pid, child.pid);
    const checkpoint = input as Checkpoint;
    if (phase !== 'restore') assert.equal(child.kill('SIGKILL'), true);
    const [code, signal] = await closed;
    if (phase !== 'restore') assert.equal(signal, 'SIGKILL', stderr);
    else assert.equal(code, 0, stderr);
    return checkpoint;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

export async function runC19Restart(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(row => row.caseId === 'C19');
  assert.ok(fixture);
  const observations: RealObservation[] = [];
  for (const shape of ['complete', 'partial']) {
    const path = join(root, `c19-${shape}`);
    mkdirSync(path, { recursive: true });
    try {
      const killed = await runChild(path, 'effect', shape);
      assert.ok(killed.journal && killed.task);
      assert.equal(killed.journal.outcomes.length, 0);
      assert.equal(killed.journal.attempts.length, 1);
      const interruptedRecovery = shape === 'complete' ? await runChild(path, 'interrupt-recovery', shape) : undefined;
      if (interruptedRecovery) {
        assert.deepEqual(interruptedRecovery.before, killed.journal);
        assert.deepEqual(interruptedRecovery.beforeTask, killed.task);
      }
      const restored = await runChild(path, 'restore', shape);
      assert.notEqual(restored.pid, killed.pid);
      assert.ok(restored.before && restored.after && restored.beforeTask && restored.afterTask);
      assert.deepEqual(restored.before, interruptedRecovery?.after ?? killed.journal);
      assert.deepEqual(restored.beforeTask, killed.task);
      const complete = shape === 'complete';
      const observedCounts = counters();
      observedCounts.completedInFlightEffects = complete ? restored.after.reconciliations.length - restored.before.reconciliations.length : 0;
      observedCounts.reconciliationAttempts = complete ? restored.after.reconciliations.length - restored.before.reconciliations.length : 0;
      observedCounts.uncertainInFlightEffects = complete ? 0 : restored.after.claims.filter(claim => claim.status === 'uncertain').length;
      observedCounts.duplicateAttempts = restored.after.attempts.length - restored.before.attempts.length;
      observations.push({
        caseId: fixture.caseId,
        vectorId: complete ? 'trusted-reconciliation-evidence' : 'insufficient-reconciliation-evidence',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'restart',
        outcome: complete ? 'recovered' : 'uncertain',
        counts: observedCounts,
        proof: {
          platform: process.platform,
          interruptedPid: killed.pid,
          restoredPid: restored.pid,
          signal: 'SIGKILL',
          committedOutcomeBeforeKill: false,
          effectCheckpoint: killed,
          interruptedRecoveryCheckpoint: interruptedRecovery ?? null,
          before: restored.before,
          after: restored.after,
          taskBefore: restored.beforeTask,
          taskAfter: restored.afterTask,
          partialPostImage: !complete,
          refused: restored.refused,
        },
      });
    } finally {
      const assembly = createHostAssembly({ stateRoot: join(path, 'state') });
      if ('assembly' in assembly && existsSync(join(path, 'setup.json'))) {
        const setup = JSON.parse(readFileSync(join(path, 'setup.json'), 'utf8')) as { ids: { taskId: string; workspaceId: string } };
        await assembly.assembly.workspaceManager.disposeWorkspace(setup.ids.taskId, setup.ids.workspaceId);
      }
    }
  }
  return observations;
}
