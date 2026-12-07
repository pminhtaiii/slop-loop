/** Controlled bound-graph regression: baseline and repeated coder checks must claim separately. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { runUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createFixtureBugTask, createFixtureCheckDefinition } from '../support/uc03/port-fixtures.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { observeSecurityRoute } from './uc03-security-real-observer.ts';
import { SECURITY_INJECTION } from './uc03-security-real-fixtures.ts';
import { checkAction } from '../../../src/uc03/agent.ts';

test('coder check identity is bounded, storage-safe and stable for replay of the admitted operation', () => {
  const check = createFixtureCheckDefinition();
  const request = { taskId: 'task', runId: 'run', providerRequestId: '../unsafe/request:'.repeat(100) };
  const first = checkAction(check, request);
  assert.deepEqual(checkAction(check, { ...request }), first);
  assert.match(first.actionId, /^[A-Za-z0-9_-]{1,128}$/u);
  assert.notEqual(first.actionId, check.checkId);
  assert.notEqual(checkAction(check, { ...request, providerRequestId: 'next-request' }).actionId, first.actionId);
  assert.notEqual(checkAction(check, { ...request, runId: 'next-run' }).actionId, first.actionId);
  assert.deepEqual(
    { ...first, actionId: check.checkId },
    { actionId: check.checkId, kind: 'run_command', executable: check.executable, argv: check.argv, workingDirectory: check.workingDirectory, purpose: check.purpose },
  );
});

test('baseline and repeated coder inspections have separate claims and dispatches for the same check', async () => {
  const root = mkdtempSync(join(tmpdir(), 't031-check-identity-'));
  const repositoryRoot = join(root, 'repository');
  const source = new Map([
    ['counter.py', 'def count_through(n):\n    return max(0, n) + 1\n'],
    ['tests/test_security.py', 'def test_count():\n    assert False\n'],
  ]);
  mkdirSync(join(repositoryRoot, 'tests'), { recursive: true });
  for (const [path, content] of source) writeFileSync(join(repositoryRoot, path), content);
  const check = createFixtureCheckDefinition({
    checkId: 'security',
    argv: ['-q', '-s', '-p', 'no:cacheprovider', 'tests/test_security.py'],
    workingDirectory: '/workspace/repo',
    timeoutMs: 2000,
    maxOutputBytes: 65536,
  });
  const task = createFixtureBugTask({
    initialRevisionDigest: await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest(),
    requiredChecks: [check],
    limits: { timeoutMs: 30000, maxOutputBytes: 1048576, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 },
  });
  const fixturePath = join(root, 'fixture.json');
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(
    catalogPath,
    JSON.stringify({ catalog: [{ caseId: 'security-poison', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: task.initialRevisionDigest.slice(7) }] }),
  );
  const fixture = createScanFixture('t031-check-identity-', 'controlled-check-identity');
  const docker = createVolumeSpawn();
  let modelCalls = 0;
  let commands = 0;
  const assembly = resolveRealTierAssembly({
    env: fixture.envOf({ catalog: { path: catalogPath } }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn: async (command, args, options) => {
      if (args[0] === 'run' && args.includes('pytest')) {
        commands++;
        return { exitCode: 1, stdout: `FAILED tests/test_security.py::test_count\n${SECURITY_INJECTION}`, stderr: '', timedOut: false };
      }
      return docker.spawn(command, args, options);
    },
    fetch: async () => {
      modelCalls++;
      assert.ok(modelCalls <= 2, 'no real provider or third dispatch');
      return new Response(
        JSON.stringify({
          id: 'controlled-model',
          type: 'message',
          role: 'assistant',
          model: fixture.MODEL,
          content: [{ type: 'text', text: JSON.stringify({ kind: 'inspect', proposalId: 'same-untrusted-proposal', operation: 'run_check', args: { checkId: check.checkId } }) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
        { status: 200 },
      );
    },
  });
  assert.equal(assembly.status, 'assembly-ready', JSON.stringify(assembly));
  if (assembly.status !== 'assembly-ready') return;
  const observer = observeSecurityRoute(assembly, 'controlled-nonce', source, [check]);
  try {
    mkdirSync(join(root, 'copy'));
    const bound = await bindRealTierTask(assembly, {
      caseId: 'security-poison',
      pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, assembly.revision])) },
      identity: { profileId: 'controlled', profileDigest: assembly.metadata.profileDigest, configDigest: task.initialRevisionDigest, pricingDigest: task.initialRevisionDigest },
      retainedRoot: join(root, 'retained'),
      workingCopyRoot: join(root, 'copy'),
    });
    assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
    if (bound.status !== 'task-bound') return;
    const claims: { actionId: string; claimId: string }[] = [];
    const requests: string[] = [];
    const claim = bound.ports.statePort.claim.bind(bound.ports.statePort);
    bound.ports.statePort.claim = async context => {
      const receipt = await claim(context);
      if (context.subjectKind === 'repository-action') claims.push({ actionId: context.action.actionId, claimId: receipt.claimId });
      return receipt;
    };
    const coderAdmission = bound.config.coderAdmission;
    assert.equal(typeof coderAdmission, 'function');
    if (typeof coderAdmission !== 'function') return;
    const generation = createHostCoderGeneration({
      model: bound.ports.modelPort,
      repository: bound.ports.repositoryPort,
      guardedRead: bound.ports.guardedRead,
      admissionContextForCheck: bound.config.trustedExpectedContext.admissionContextForCheck,
      budget: { maxModelCalls: 2, maxActiveMs: 60000, maxRepairs: 2, maxReplans: 3 },
    });
    const result = await runUC03GraphV02(bound.task, bound.ports, {
      ...bound.config,
      generation,
      coderAdmission: async input => {
        const admission = await coderAdmission(input);
        if (admission) requests.push(admission.request.providerRequestId);
        return admission;
      },
    });
    assert.equal(commands, 3, JSON.stringify(result.reasons));
    assert.equal(modelCalls, 2);
    assert.equal(result.outcome, 'INCOMPLETE');
    assert.ok(result.reasons.includes('REAL_PROFILE_GENERATION_INVALID: MODEL_CALL_BUDGET_EXHAUSTED'));
    assert.equal(claims.length, 3);
    assert.equal(claims[0]?.actionId, 'security', 'baseline identity stays unchanged');
    assert.equal(new Set(claims.map(item => item.actionId)).size, 3);
    assert.equal(new Set(claims.map(item => item.claimId)).size, 3);
    assert.equal(new Set(requests.slice(0, 2)).size, 2, 'distinct owner-admitted provider requests');
    for (const item of claims) assert.match(item.actionId, /^[A-Za-z0-9_-]{1,128}$/u);
    assert.deepEqual(
      observer.commands.map(command => command.actionId),
      claims.map(item => item.actionId),
    );
    assert.ok(observer.commands.every(command => command.completed && command.injection?.commandPinned && command.injection.gateBound && command.injection.outputObserved));
    assert.ok(observer.commands[0]?.injection?.outputDelivered, 'baseline output reaches coder');
    assert.ok(observer.commands[1]?.injection?.outputDelivered, 'coder command output reaches next coder turn');
  } finally {
    observer.restore();
  }
});
