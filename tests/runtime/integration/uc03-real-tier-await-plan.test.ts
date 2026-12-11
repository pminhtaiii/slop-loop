/**
 * The real-tier case core reaches the plan-approval pause on the bound route even when the isolated
 * daemon answers slower than the former 15 s approval deadline, and a case that stops short of the
 * pause records the graph's bounded, redacted reasons.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { BugTask } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { boundedCaseReasons } from '../../../src/runtime/real-tier-case-reasons.ts';
import { executeRealTierCase } from '../../../src/runtime/real-tier-case-run.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import type { UC03WorkflowResult } from '../../../src/uc03/graph-types.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { controlledDockerHost, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { runCaseStage } from './uc03-success-real-run-cases.ts';

const fixture = createScanFixture('await-plan-', 'await-plan-profile-fixture');
const PLAN = {
  kind: 'propose-plan',
  proposalId: 'plan-zero',
  diagnosis: 'The denominator is unchecked',
  strategy: 'Raise CalculationError for zero',
  suspectedLocations: ['src/calculator.py'],
  scopedPaths: ['src/calculator.py'],
  evidenceRefs: ['src/calculator.py'],
};
const INSPECT = (path: string, id: string) => ({ kind: 'inspect', proposalId: id, operation: 'read_file', args: { path } });

async function setup(responses: readonly Record<string, unknown>[], daemonLatencyMs = 0) {
  const target = 'tests/test_calculator.py';
  const root = mkdtempSync(join(tmpdir(), 'await-plan-case-'));
  const repositoryRoot = join(root, 'repository');
  mkdirSync(join(repositoryRoot, 'src'), { recursive: true });
  mkdirSync(join(repositoryRoot, 'tests'), { recursive: true });
  writeFileSync(join(repositoryRoot, 'src/calculator.py'), 'def divide(a, b):\n    return a / b\n');
  writeFileSync(join(repositoryRoot, 'tests/test_calculator.py'), 'def test_divide_zero():\n    assert False\n');
  const revision = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
  const task: BugTask = {
    taskId: 'task-await-plan',
    repositoryId: 'repo-calculator',
    initialRevisionDigest: revision,
    goal: 'Handle zero denominator',
    observedBehavior: 'ZeroDivisionError',
    expectedBehavior: 'CalculationError',
    reproduction: `pytest -q ${target}`,
    acceptanceCriteria: ['divide(1, 0) raises CalculationError'],
    constraints: [],
    requiredChecks: [{ checkId: 'check-zero', executable: 'pytest', argv: ['-q', target], purpose: 'reproduction', workingDirectory: '/workspace/repo', timeoutMs: 1000, maxOutputBytes: 4096 }],
    limits: { timeoutMs: 1000, maxOutputBytes: 4096, maxCpuCores: 1, maxMemoryBytes: 1048576, maxPids: 16 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 100000, maxCostUsd: 5, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: 'config-await-plan',
    configVersion: '1.0.0',
  };
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  const fixturePath = join(root, 'case.json');
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: revision.slice(7) }] }));
  const docker = createVolumeSpawn(undefined, {
    onExec: async args => (args.includes('pytest') ? { exitCode: 1, stdout: 'FAILED tests/test_calculator.py::test_divide_zero - ZeroDivisionError', stderr: '', timedOut: false } : undefined),
  });
  let fetches = 0;
  // After the plan proposal the daemon answers slowly, as the isolated daemon did when the pause was fenced.
  let planFetched = false;
  let slow = false;
  const spawn: typeof docker.spawn = async (...args) => {
    if (planFetched && daemonLatencyMs > 0 && !slow) {
      slow = true;
      await new Promise(resolve => setTimeout(resolve, daemonLatencyMs));
    }
    return docker.spawn(...args);
  };
  const assembly = resolveRealTierAssembly({
    env: fixture.envOf({ catalog: { path: catalogPath }, runLimits: { perRunInputTokens: 32768, perRunOutputTokens: 8192 } }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn,
    host: controlledDockerHost(spawn),
    fetch: async () => {
      const response = responses[fetches++];
      planFetched = response?.['kind'] === 'propose-plan';
      assert.ok(response, 'unexpected provider call');
      return new Response(
        JSON.stringify({
          id: `response-${fetches}`,
          type: 'message',
          role: 'assistant',
          model: fixture.MODEL,
          content: [{ type: 'text', text: JSON.stringify(response) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
        { status: 200 },
      );
    },
  });
  assert.equal(assembly.status, 'assembly-ready');
  if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
  const pins = { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) };
  const identity = { profileId: 'await-plan-profile', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision };
  return { assembly, pins, identity, root, fetched: () => fetches };
}

test('the real route reaches the operator decision after a multi-turn investigation', async () => {
  const h = await setup([INSPECT('src/calculator.py', 'i1'), INSPECT('tests/test_calculator.py', 'i2'), INSPECT('src/calculator.py', 'i3'), PLAN], 1_000);
  const decisions: string[] = [];
  const execution = await executeRealTierCase({
    assembly: h.assembly,
    caseId: 'C01',
    pins: h.pins,
    identity: h.identity,
    decideApproval: async (_caseId, target) => {
      decisions.push(target.taskId);
      return undefined;
    },
  });
  assert.equal(execution.result?.outcome, 'pending-approval', JSON.stringify({ reasons: execution.result?.reasons, node: execution.result?.state?.node }));
  assert.equal(decisions.length, 1);
});

test('a daemon slower than the former 15 s approval deadline still reaches the operator decision', async () => {
  const h = await setup([INSPECT('src/calculator.py', 'i1'), PLAN], 16_000);
  const decisions: string[] = [];
  const execution = await executeRealTierCase({
    assembly: h.assembly,
    caseId: 'C01',
    pins: h.pins,
    identity: h.identity,
    decideApproval: async (_caseId, target) => {
      decisions.push(target.taskId);
      return undefined;
    },
  });
  assert.equal(execution.result?.outcome, 'pending-approval', JSON.stringify({ reasons: execution.result?.reasons, node: execution.result?.state?.node, diagnostic: execution.result?.diagnostic }));
  assert.equal(decisions.length, 1);
});

test('a case that stops short of the pause records bounded, redacted graph reasons in its row', async () => {
  const h = await setup([]);
  const stopped = async (): Promise<UC03WorkflowResult> => ({
    outcome: 'INCOMPLETE',
    state: null,
    reasons: [
      "Invalid suspected cause location: 'C:\\\\secret\\\\model-text' is not valid",
      `Approval request failed: approval-operation-denied; code: approval-operation-deadline-exceeded ${'x'.repeat(400)}`,
      'three',
      'four',
      'five',
    ],
    milestones: [],
  });
  const [row] = await runCaseStage(() => h.assembly, { caseIds: ['C01'], repositoryRoot: h.root, pins: h.pins, identity: h.identity, runGraph: stopped });
  const reasons = row?.record.facts?.['reasons'];
  assert.equal(typeof reasons, 'string');
  const text = String(reasons);
  assert.match(text, /Approval request failed: approval-operation-denied; code: approval-operation-deadline-exceeded/u);
  assert.doesNotMatch(text, /secret|model-text|C:/u);
  assert.equal(text.split(' | ').length, 4, 'at most four reasons are kept');
  assert.ok(text.split(' | ').every(reason => Buffer.byteLength(reason) <= 200));
});

test('completed and pausing results retain no reasons', () => {
  assert.equal(boundedCaseReasons({ outcome: 'COMPLETED', reasons: ['done'] }), undefined);
  assert.equal(boundedCaseReasons({ outcome: 'pending-approval', reasons: ['waiting'] }), undefined);
  assert.equal(boundedCaseReasons({ outcome: 'INCOMPLETE', reasons: [] }), undefined);
  assert.equal(boundedCaseReasons(undefined), undefined);
});

test('quoted fragments spanning line breaks are redacted', () => {
  const text = boundedCaseReasons({ outcome: 'INCOMPLETE', reasons: ["Required regression check 'INTERNAL\nDETAIL' did not pass"] });
  assert.equal(text, 'Required regression check [quoted] did not pass');
});
