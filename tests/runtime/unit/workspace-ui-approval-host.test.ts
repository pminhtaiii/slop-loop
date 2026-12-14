import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import { parseWorkspaceUiArgs, startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createApprovalService, type ApprovalStore } from '../../../src/approvals/service.ts';
import { computeActionDigest } from '../../../src/contracts/foundation/uc03.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { createConsoleApprovalPort } from '../../../src/runtime/console-approval-port.ts';
import { createConsoleServer } from '../../../src/runtime/console-server.ts';
import { fail } from '../../../src/runtime/evaluation-service.ts';

const token = 'studio-approval-host-test-operator';

test('live Studio accepts an explicit production host and still rejects conflicting targets', () => {
  const args = parseWorkspaceUiArgs(['--live', '--host', 'operator-host.json']);
  assert.equal(args.live, true);
  assert.equal(args.hostPath, 'operator-host.json');
  assert.equal(parseWorkspaceUiArgs(['--live', '--target', 'http://127.0.0.1:1']).targetUrl, 'http://127.0.0.1:1');
  assert.throws(() => parseWorkspaceUiArgs(['--live', '--host', 'host.json', '--target', 'http://127.0.0.1:1']), /CONFLICTING_TARGET_AND_HOST/u);
});

// The owner service and filesystem adapter are actual; context and execution are controlled.
test('live Studio forwards scoped decisions to a durable approval owner across proxy reload', async t => {
  for (const decision of ['approve', 'reject'] as const)
    await t.test(decision, async () => {
      const root = mkdtempSync(join(tmpdir(), 'studio-approval-owner-'));
      const taskId = 'task-studio',
        experimentId = 'exp-studio',
        decisionId = 'decision-studio';
      const revision = `sha256:${'a'.repeat(64)}`;
      const identity = DEFAULT_POLICY_PROFILE.policyIdentity;
      const action = { actionId: 'action-studio', kind: 'run_command' as const, executable: 'pytest', argv: ['-q', 'tests/other.py'], workingDirectory: '/workspace' };
      const context = {
        action,
        runId: 'run-studio',
        freshness: {
          currentTaskId: taskId,
          currentWorkspaceId: 'default-ws',
          currentRepositoryRevisionDigest: revision,
          currentPolicyId: identity.policyId,
          currentPolicyVersion: identity.policyVersion,
          currentNormalizedActionDigest: computeActionDigest(action),
        },
        elements: { action: 'Run focused tests', necessity: 'Verify repair', targets: ['tests/other.py'], consequences: 'Isolated test run', verificationStatus: 'Not executed' },
        facts: {
          taskId,
          repositoryId: 'default-repo',
          workspaceId: 'default-ws',
          repositoryRevisionDigest: revision,
          policyIdentity: identity,
          registeredActionDigest: computeActionDigest(action),
          continuationRef: 'continuation-studio',
          role: 'coder' as const,
          safety: {
            workspaceContained: true,
            protectedContentAbsent: true,
            hiddenGradingAbsent: true,
            policyBypassAbsent: true,
            testsPreserved: true,
            commandSourceWritesAbsent: true,
            isolated: true,
          },
          command: { executableRef: 'pytest', resolvedExecutable: 'pytest', workingDirectoryRef: 'repository-root', workingDirectory: '/workspace', constrainedCapability: 'constrained-tests' },
          patch: null,
          plan: null,
        },
      };
      const store = new DurableApprovalStore({ storageDir: root });
      const service = createApprovalService({
        taskId,
        profile: DEFAULT_POLICY_PROFILE,
        store: store as unknown as ApprovalStore,
        context: { loadForAction: async () => context, loadForDecision: async () => context },
        operator: { identity: { actorId: 'operator-studio', channelRef: 'channel-studio', provenance: 'real' } },
      });
      await service.requestDecision({
        decisionId,
        actionKind: 'action',
        normalizedActionDigest: computeActionDigest(action),
        taskId,
        workspaceId: 'default-ws',
        repositoryRevisionDigest: revision,
        policyId: identity.policyId,
        policyVersion: identity.policyVersion,
        status: 'pending',
      });
      const backend = createConsoleServer({
        operatorToken: token,
        catalog: [],
        approval: createConsoleApprovalPort(service, id => (id === experimentId ? taskId : undefined)),
        service: {
          startExperiment: async () => fail('blocked', 'EXECUTION_NOT_PART_OF_THIS_TEST'),
          getExperiment: () => fail('not-found', 'UNKNOWN_EXPERIMENT'),
          answerClarification: async () => fail('blocked', 'EXECUTION_NOT_PART_OF_THIS_TEST'),
          issueDirection: async () => fail('blocked', 'EXECUTION_NOT_PART_OF_THIS_TEST'),
          continueExperiment: async () => fail('blocked', 'EXECUTION_NOT_PART_OF_THIS_TEST'),
        },
      });
      const address = await backend.listen();
      const options = { live: true, targetUrl: `http://${address.host}:${address.port}`, port: 0, token, repoRoot: root, storeRoot: join(root, 'ui-store'), env: {} };
      let ui = await startWorkspaceUiServer(options);
      try {
        const pending = await fetch(ui.url + `/api/experiments/${experimentId}/approval`, { headers: { 'x-operator-token': token } });
        assert.equal(pending.status, 200);
        const before = (await pending.json()) as { result: { presentation: { presentationDigest: string; requestVersion: number }; control: { mode: string } } };
        assert.equal(before.result.control.mode, 'waiting');
        const body = { idempotencyKey: 'response-studio', presentationDigest: before.result.presentation.presentationDigest, expectedVersion: before.result.presentation.requestVersion, decision };
        const post = (input: unknown, operatorToken = token) =>
          fetch(ui.url + `/api/experiments/${experimentId}/decision`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-operator-token': operatorToken, origin: ui.url },
            body: JSON.stringify(input),
          });
        assert.equal((await post(body, 'wrong-token')).status, 401);
        assert.equal((await post({ ...body, presentationDigest: `sha256:${'b'.repeat(64)}` })).status, 409);
        assert.equal(store.readHistory(taskId).value?.resolutions.length, 0);
        await ui.close();
        ui = await startWorkspaceUiServer(options);
        const reread = await fetch(ui.url + `/api/experiments/${experimentId}/approval`, { headers: { 'x-operator-token': token } });
        assert.equal(reread.status, 200);
        assert.deepEqual(((await reread.json()) as typeof before).result.presentation, before.result.presentation);
        const accepted = await post(body);
        assert.equal(accepted.status, 200);
        assert.equal(((await accepted.json()) as { result: { outcome: string } }).result.outcome, 'ok');
        assert.equal(store.readHistory(taskId).value?.resolutions.length, 1);
        assert.equal((await service.list(taskId)).control.mode, decision === 'approve' ? 'runnable' : 'rejected');
        const restoredStore = new DurableApprovalStore({ storageDir: root });
        assert.equal(restoredStore.readHistory(taskId).value?.resolutions[0]?.decision, decision === 'approve' ? 'approved' : 'rejected');
        assert.equal((await post({ ...body, decision: decision === 'approve' ? 'reject' : 'approve' })).status, 409);
        assert.equal(store.readHistory(taskId).value?.resolutions.length, 1);
      } finally {
        await ui.close();
        await backend.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
});

test('live Studio without a repair host refuses approvals and execution without provider calls', async t => {
  const root = mkdtempSync(join(tmpdir(), 'studio-approval-unconfigured-'));
  let providerCalls = 0;
  const ui = await startWorkspaceUiServer({
    live: true,
    port: 0,
    token,
    repoRoot: root,
    storeRoot: join(root, 'store'),
    env: {},
    fetch: async () => {
      providerCalls++;
      throw new Error('Unexpected provider request');
    },
  });
  t.after(async () => {
    await ui.close();
    rmSync(root, { recursive: true, force: true });
  });
  const headers = { 'content-type': 'application/json', 'x-operator-token': token, origin: ui.url };
  for (const path of ['/api/experiments', '/api/experiments/exp-1/decision', '/api/experiments/exp-1/directions', '/api/experiments/exp-1/continue']) {
    const response = await fetch(ui.url + path, {
      method: 'POST',
      headers,
      body: JSON.stringify({ idempotencyKey: 'attempt-1', presentationDigest: 'a'.repeat(64), expectedVersion: 1, decision: 'approve' }),
    });
    assert.equal(response.status, 503, path);
    assert.match(await response.text(), /REAL_REPAIR_HOST_REQUIRED/u);
  }
  assert.equal(providerCalls, 0);
  const catalog = await fetch(ui.url + '/api/catalog', { headers });
  assert.equal(catalog.status, 200);
  assert.deepEqual(((await catalog.json()) as { result: { cases: readonly unknown[] } }).result.cases, []);
});

test('an invalid configured production host refuses live startup without a fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-approval-invalid-'));
  const hostPath = join(root, 'host.json');
  writeFileSync(hostPath, JSON.stringify({ unsupported: true }));
  try {
    await assert.rejects(startWorkspaceUiServer({ live: true, hostPath, port: 0, token, repoRoot: root, storeRoot: join(root, 'store'), env: {} }), /EMBEDDED_CONSOLE_FAILED/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('configured repair routing keeps live review requests on their auxiliary owner', async t => {
  const root = mkdtempSync(join(tmpdir(), 'studio-approval-routing-'));
  const forwarded: string[] = [];
  const backend = createServer((request, response) => {
    forwarded.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: { cases: [], marker: 'repair-host' } }));
  });
  await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve));
  const address = backend.address();
  assert.ok(address && typeof address === 'object');
  const ui = await startWorkspaceUiServer({ live: true, targetUrl: `http://127.0.0.1:${address.port}`, port: 0, token, repoRoot: root, storeRoot: join(root, 'store'), env: {} });
  t.after(async () => {
    await ui.close();
    await new Promise<void>((resolve, reject) => backend.close(error => (error ? reject(error) : resolve())));
    rmSync(root, { recursive: true, force: true });
  });
  const headers = { 'content-type': 'application/json', 'x-operator-token': token, origin: ui.url };
  const catalog = await fetch(ui.url + '/api/catalog', { headers });
  assert.equal(((await catalog.json()) as { result: { marker: string } }).result.marker, 'repair-host');
  const review = await fetch(ui.url + '/api/uc06/review', { method: 'POST', headers, body: JSON.stringify({ diff: '--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\n' }) });
  assert.notEqual(review.status, 200, 'an unconfigured auxiliary reviewer cannot report successful review');
  assert.deepEqual(forwarded, ['/api/catalog'], 'review must not inherit the repair target or its authority');
});
