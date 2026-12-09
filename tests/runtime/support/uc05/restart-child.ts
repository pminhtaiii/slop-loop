import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runApprovalCli } from '../../../../src/approvals/cli.ts';
import { ApprovalServiceError } from '../../../../src/approvals/service.ts';
import { createOperatorDecisionSource, stdioOperator } from '../../../../src/runtime/real-tier-case-operator.ts';
import { runtime, seed, observation, decide, attemptRead, marker, type Runtime } from './restart-runtime.ts';
import { lostCommitReply } from './restart-transactions-phase.ts';
const metrics = { heldDispatches: 0, unrelatedDispatches: 0 };

const invalidInput = {
  'missing-flags': (args: string[]) => args.slice(0, -2),
  'duplicate-flags': (args: string[]) => args.map((value, index) => (index === 3 ? '--task' : value)),
  'malformed-input': (args: string[]) => args.map(value => (value === 'approve' ? 'yes-maybe' : value)),
};

async function timeoutOwnerRead(d: Runtime): Promise<void> {
  const service = d.owners.approvalService;
  const view = await service.show(d.identity.taskId, d.decisionId);
  const port = d.owners.statePort;
  const loadTask = port.loadTask.bind(port);
  const released = Promise.withResolvers<undefined>();
  const completed = Promise.withResolvers<undefined>();
  let reads = 0;
  let entered = false;
  const stall = mock.method(port, 'loadTask', async (taskId: string) => {
    if (++reads === 1) return await loadTask(taskId);
    entered = true;
    await released.promise;
    try {
      return await loadTask(taskId);
    } finally {
      completed.resolve(undefined);
    }
  });
  try {
    await assert.rejects(
      service.decide({
        taskId: d.identity.taskId,
        decisionId: d.decisionId,
        taskVersion: view.control.version,
        requestVersion: view.presentation.requestVersion,
        presentationDigest: view.presentation.presentationDigest,
        decision: 'approve',
        responseKey: 'restart-store-timeout',
      }),
      (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'unavailable' && error.reasonCode === 'approval-operation-deadline-exceeded' && error.operationName === 'decide',
    );
    assert.ok(entered, 'the real decision request must have reached the stalled durable read');
  } finally {
    stall.mock.restore();
    released.resolve(undefined);
    if (entered) {
      await completed.promise;
      await setImmediate();
    }
  }
}

async function runHold(root: string, phase: 'commit' | 'restore', mode: 'waiting' | 'rejected', vector: string | undefined) {
  const held = runtime(root, 'uc05-restart-held', phase === 'commit');
  const other = runtime(root, 'uc05-restart-other', phase === 'commit');
  if (phase === 'commit') {
    await seed(other, false);
    await seed(held, true);
    if (mode === 'rejected') {
      await decide(held, held.decisionId, 'reject', 'restart-operator-reject');
    }
  }
  const beforeRead = await observation(held);
  assert.equal(beforeRead.control.mode, mode);
  assert.equal(beforeRead.request.decisionId, held.decisionId);
  assert.equal(beforeRead.events.filter(event => event.type === 'approval-request-created').length, 1);
  assert.deepEqual(
    beforeRead.resolutions.map(resolution => resolution.decision),
    mode === 'rejected' ? ['rejected'] : [],
  );
  assert.deepEqual(beforeRead.directions, []);
  assert.equal(beforeRead.journal.activeClaimId, null);
  assert.deepEqual(beforeRead.journal.claims, []);
  assert.deepEqual(beforeRead.journal.attempts, []);
  const terminalInterruption = vector === 'ctrl-c' || vector === 'terminal-close';
  const operatorInput = vector === 'eof' || vector === 'empty-input' || terminalInterruption;
  if (phase === 'commit' && vector === 'store-timeout') {
    await timeoutOwnerRead(held);
    assert.deepEqual(await observation(held), beforeRead);
  }
  if (phase === 'commit' && operatorInput) {
    if (terminalInterruption) {
      assert.ok(process.stdin.isTTY, 'runtime must have a real terminal');
      writeFileSync(join(root, 'operator-checkpoint.json'), JSON.stringify({ pid: process.pid, observation: beforeRead }));
    }
    const io = stdioOperator();
    let reads = 0;
    try {
      const decide = createOperatorDecisionSource({
        ...io,
        read: async () => {
          reads++;
          const value = await io.read();
          assert.equal(terminalInterruption, false, 'the terminal must interrupt the owned process while it awaits input');
          assert.equal(value, vector === 'empty-input' ? '' : undefined);
          return value;
        },
      });
      assert.equal(await decide('C11', { taskId: held.identity.taskId, console: held.owners.console }), undefined);
      assert.equal(reads, 1, 'the operator must read input after presenting the pending request');
    } finally {
      io.close?.();
    }
    assert.deepEqual(await observation(held), beforeRead);
  }
  if (phase === 'restore') {
    let heldDispatches = 0;
    await assert.rejects(
      attemptRead(held, () => heldDispatches++),
      /READ_POLICY_DENIED|READ_CONTROL_NOT_RUNNABLE/u,
    );
    assert.equal(heldDispatches, 0);
    metrics.heldDispatches = heldDispatches;
    if (vector && vector !== 'store-timeout' && !operatorInput) {
      assert.ok(mode === 'waiting' && Object.hasOwn(invalidInput, vector));
      const args = [
        'decide',
        '--task',
        held.identity.taskId,
        '--request',
        held.decisionId,
        '--task-version',
        String(beforeRead.control.version),
        '--request-version',
        String(beforeRead.request.requestVersion),
        '--presentation-digest',
        beforeRead.request.presentationDigest,
        '--decision',
        'approve',
        '--response-key',
        'restart-invalid-input',
      ];
      const invalid = invalidInput[vector as keyof typeof invalidInput](args);
      if (vector === 'duplicate-flags') assert.equal(invalid.length, args.length, 'exercise duplicate selectors within the accepted argument-count bound');
      const result = await runApprovalCli(invalid, held.owners.approvalService);
      assert.equal(result.exitCode, 2);
      assert.equal(JSON.parse(result.output).outcome, 'invalid');
    } else if (!vector) {
      let unrelatedDispatches = 0;
      assert.equal(await attemptRead(other, () => unrelatedDispatches++), marker);
      assert.equal(unrelatedDispatches, 1);
      metrics.unrelatedDispatches = unrelatedDispatches;
    }
    assert.deepEqual(await observation(held), beforeRead);
  }
  return beforeRead;
}

const [root, phase, mode, vector] = process.argv.slice(2);
assert.ok(root && (phase === 'commit' || phase === 'restore') && (mode === 'waiting' || mode === 'rejected' || mode === 'runnable' || mode === 'plans' || mode === 'claims'));
const observed =
  mode === 'claims'
    ? await (await import(new URL(import.meta.url.endsWith('.js') ? './restart-claims.js' : './restart-claims.ts', import.meta.url).href)).runClaimRestartPhase(root, phase, vector)
    : mode === 'plans'
      ? await (await import(new URL(import.meta.url.endsWith('.js') ? './restart-plans.js' : './restart-plans.ts', import.meta.url).href)).runPlanRestartPhase(root, phase)
      : mode === 'runnable'
        ? await lostCommitReply(root, phase, vector)
        : await runHold(root, phase, mode, vector);
if (phase === 'commit') {
  // Stay alive at the observed commit boundary until the parent terminates the process.
  process.on('disconnect', () => process.exit(1));
  process.channel?.ref();
}
assert.ok(process.send);
process.send({ pid: process.pid, phase, observation: observed, metrics }, error => {
  if (error) throw error;
  if (phase === 'restore') process.disconnect?.();
});
