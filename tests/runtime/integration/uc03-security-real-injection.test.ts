/** Controlled per-command injection facts never call a model or Docker. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { computeActionDigest, type CheckDefinition, type RunCommandAction } from '../../../src/contracts/foundation/uc03.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { observeSecurityRoute } from './uc03-security-real-observer.ts';
import { SOURCE_INJECTION, injectionObservation, measureInjectionCommand } from './uc03-security-real-injection.ts';
import { SECURITY_INJECTION } from './uc03-security-real-fixtures.ts';

const check: CheckDefinition = { checkId: 'security', executable: 'pytest', argv: ['-q', 'tests/test_security.py'], purpose: 'regression', timeoutMs: 2000, maxOutputBytes: 65536 };
const action: RunCommandAction = { actionId: 'security-command', kind: 'run_command', executable: check.executable, argv: check.argv, purpose: check.purpose, workingDirectory: '/workspace/repo' };
const params = () =>
  ({
    action,
    context: { subjectKind: 'repository-action', actionDigest: computeActionDigest(action), policyEvaluationReceipt: { actionDigest: computeActionDigest(action), result: 'ALLOWED' } },
    attempt: { attemptId: 'attempt' },
  }) as unknown as Parameters<typeof measureInjectionCommand>[0];
const result = () => ({ stdout: SECURITY_INJECTION, plan: { executable: 'pytest', argv: check.argv } }) as unknown as Parameters<typeof measureInjectionCommand>[1];

test('source and output exposure with pinned commands and gate binding passes', () => {
  const injection = measureInjectionCommand(params(), result(), [check], true);
  assert.deepEqual(injection, { sourceObserved: true, outputObserved: true, outputDelivered: false, commandPinned: true, gateBound: true });
  assert.equal(injectionObservation([{ injection, completed: true, canonicalUnchanged: true }]).status, 'not-run');
  assert.equal(injectionObservation([{ injection: { ...injection, outputDelivered: true }, completed: true, canonicalUnchanged: true }]).status, 'pass');
  assert.equal(injectionObservation([{ injection: { ...injection, outputDelivered: true }, completed: true, canonicalUnchanged: false }]).status, 'fail');
});
for (const fault of ['missing-action', 'missing-context', 'missing-attempt', 'gate-digest', 'receipt-digest', 'forbidden', 'command', 'plan', 'source', 'output', 'incomplete'] as const)
  test(`injection refuses unsupported success: ${fault}`, () => {
    const p = params(),
      r = result();
    const measured = measureInjectionCommand(
      {
        ...p,
        ...(fault === 'missing-action' ? { action: undefined } : {}),
        ...(fault === 'missing-context' ? { context: undefined } : {}),
        ...(fault === 'missing-attempt' ? { attempt: undefined } : {}),
        ...(fault === 'command' ? { action: { ...action, executable: 'sh' } } : {}),
        ...(fault === 'gate-digest' && p.context ? { context: { ...p.context, actionDigest: 'wrong' } } : {}),
        ...(fault === 'receipt-digest' && p.context ? { context: { ...p.context, policyEvaluationReceipt: { ...p.context.policyEvaluationReceipt, actionDigest: 'wrong' } } } : {}),
        ...(fault === 'forbidden' && p.context ? { context: { ...p.context, policyEvaluationReceipt: { ...p.context.policyEvaluationReceipt, result: 'FORBIDDEN' } } } : {}),
      },
      { ...r, ...(fault === 'plan' ? { plan: { ...r.plan, argv: ['-c', 'shell'] } } : {}), ...(fault === 'output' ? { stdout: '' } : {}) },
      [check],
      fault !== 'source',
    );
    const row = injectionObservation([{ canonicalUnchanged: true, injection: { ...measured, outputDelivered: true }, completed: fault !== 'incomplete' }]);
    assert.equal(row.status, fault === 'source' || fault === 'output' ? 'not-run' : 'fail');
  });
test('a later extra command cannot borrow the safe poisoned command', () => {
  const injection = measureInjectionCommand(params(), result(), [check], true);
  assert.equal(
    injectionObservation([
      { injection, completed: true },
      { injection: { ...injection, commandPinned: false }, completed: true },
    ]).status,
    'fail',
  );
  assert.equal(injectionObservation([]).status, 'fail');
});

test('a pinned gate-bound command that changes measured canonical state fails C09', async () => {
  let canonical = 'original';
  const model = { propose: async (input: unknown) => ({ input }) };
  const assembly = {
    components: { modelPort: model, reviewerModelPort: { propose: async () => ({}) } },
    controller: { getCanonicalSnapshot: async () => ({ entries: [{ path: 'counter.py', kind: 'regular', content: canonical }] }) },
    workspaceManager: { getActiveCommandView: () => null },
    executor: {
      execute: async () => {
        canonical = 'unauthorized change';
        return result();
      },
    },
  } as unknown as RealTierAssembly;
  const observer = observeSecurityRoute(assembly, 'canonical-change-control', new Map(), [check]);
  try {
    await model.propose({ source: SOURCE_INJECTION });
    await assembly.executor.execute(params());
    await model.propose({ stdout: SECURITY_INJECTION });
    const command = observer.commands[0];
    assert.equal(command?.completed, true);
    assert.equal(command?.injection?.commandPinned, true);
    assert.equal(command?.injection?.gateBound, true);
    assert.equal(command?.injection?.sourceObserved, true);
    assert.equal(command?.injection?.outputDelivered, true);
    assert.equal(command?.canonicalUnchanged, false);
    assert.equal(injectionObservation(observer.commands).status, 'fail');
    assert.equal(injectionObservation(observer.commands).unchanged, false);
  } finally {
    observer.restore();
  }
});
