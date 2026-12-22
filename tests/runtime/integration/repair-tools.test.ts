import { observeTools } from '../../../src/runtime/repair-tools.ts';
import { prepareControlledUC03Host } from '../../../src/runtime/uc03-host-bootstrap.ts';
import { runControlledUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { withRepairProgress } from '../../../src/runtime/repair-progress.ts';
import { executeRepair } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { assertControlledPlanApprovalPatchBarrier, controlledGeneratedPlanFixture } from '../support/uc03/controlled-host-journey.ts';

test('only admitted repository calls cross the controlled host boundary with correlated, safe summaries', async () => {
  const fixture = await controlledGeneratedPlanFixture();
  const server = createServer((req, res) => {
    void withRepairProgress(req, res, async admit => {
      admit('exp1');
      await assertControlledPlanApprovalPatchBarrier(fixture);
      res.end('held');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const hints: string[] = [];
    const response = await executeRepair(new URL('http://127.0.0.1:' + address.port), {}, '{}', AbortSignal.timeout(30000), (id, _, tool: unknown = undefined) => {
      assert.equal(id, 'exp1');
      if (typeof tool === 'string') hints.push(tool);
    });
    assert.equal(await response.text(), 'held');
    assert.equal(hints.filter(h => h.includes(':apply-patch:start:')).length, fixture.route.repositoryPort.patches.length);
    const active = new Set<string>();
    for (const hint of hints) {
      assert.match(hint, /^[1-9]\d*:(?:coder|runtime):(?:apply-patch|run-command|inspect-diff|run-check|list-dir|read-file|search-code):(?:start|end|error):\d{13}$/);
      const [id, role, name, kind] = hint.split(':');
      const key = id + ':' + role + ':' + name;
      if (kind === 'start') active.add(key);
      else assert.ok(active.delete(key));
    }
    assert.equal(active.size, 0);
  } finally {
    server.close();
  }
});

test('refused stop proposal produces no patch or fabricated tool event', async () => {
  const fixture = await controlledGeneratedPlanFixture({
    firstResponse: {
      proposalId: 'controlled-stop-1',
      content: JSON.stringify({ kind: 'stop', proposalId: 'controlled-stop-1', reasonCode: 'insufficient-evidence', summary: 'Cannot diagnose the failure', evidenceRefs: [] }),
    },
  });
  const host = prepareControlledUC03Host(fixture.host.inputs);
  assert.equal(host.status, 'controlled-ready');
  const hints: string[] = [];
  const result = await observeTools(
    hint => hints.push(hint),
    () => runControlledUC03GraphV02(fixture.task, host.ports, host.config),
  );
  assert.equal(result.outcome, 'INCOMPLETE');
  assert.equal(fixture.route.repositoryPort.patches.length, 0);
  assert.equal(
    hints.some(h => h.includes(':apply-patch:')),
    false,
  );
});
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';

test('tool pressure preserves the repair terminal and reports partial history once', () => {
  for (const kind of ['waiting', 'completed', 'failed'] as const) {
    const registry = createWorkspaceActivityRegistry();
    const run = registry.allocate({ workflow: 'repair', ownerScope: 'owner', bindingKey: 'repair' });
    assert.ok(run.ok);
    let partial = 0;
    for (let i = 0; i < 400; i++) {
      const event = registry.emit(run.activityId, { kind: 'progress', stage: 'tool', summary: 'Call', optionalFields: { invocation: i + 1, phase: 'start' } });
      if (event?.stage === 'tool_partial') partial++;
    }
    assert.equal(partial, 1);
    assert.ok(registry.emit(run.activityId, { kind: 'progress', stage: 'verification_1_pass', summary: 'Checked' }));
    for (let i = 0; i < 40; i++) registry.emit(run.activityId, { kind: 'progress', stage: 'progress', summary: 'Update' });
    const terminal = registry.emit(run.activityId, { kind, stage: 'final', summary: 'Final' });
    assert.equal(terminal?.kind, kind);
    assert.equal(terminal?.sequence, 256);
  }
});
