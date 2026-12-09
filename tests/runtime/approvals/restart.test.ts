import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHostAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { DockerWorkspaceManager } from '../../../src/foundation/docker-workspace-manager.ts';
import { runRestartScenario } from '../support/uc05/restart-process.ts';
import { createDomainRoot } from '../support/uc05/real-domain.ts';
import { runPlanRestartPhase } from '../support/uc05/restart-plans.ts';
const terminalVectors = ['ctrl-c', 'terminal-close'];
const scenarios = [
  ...(process.env['UC05_TEST_REAL'] === '1' ? [{ name: 'C15 three-slots-fourth-denied', mode: 'plans', vector: 'three-slots-fourth-denied' }] : []),
  ...(process.env['UC05_TEST_REAL'] === '1'
    ? ['approval-committed-before-claim', 'claim-committed-before-dispatch', 'pause-commits-before-claim', 'claim-commits-before-pause', 'claim-cancelled-before-restart'].map(vector => ({
        name: `C18/C20 ${vector}`,
        mode: 'claims',
        vector,
        compare: false,
      }))
    : []),
  { name: 'C17 waiting', mode: 'waiting' },
  { name: 'C17 rejected', mode: 'rejected' },
  { name: 'C20 commit-response-lost', mode: 'runnable', vector: 'commit-response-lost' },
  ...['pending-transaction-fails', 'pending-lock-contention', 'decision-transaction-fails', 'pending-request-race'].map(vector => ({ name: `C20 ${vector}`, mode: 'runnable', vector })),
  ...['missing-flags', 'duplicate-flags', 'malformed-input', 'empty-input', 'eof', 'store-timeout'].map(vector => ({ name: `C11 ${vector}`, mode: 'waiting', vector })),
  ...(process.env['UC05_TEST_PTY'] === '1' ? terminalVectors.map(vector => ({ name: `C11 ${vector}`, mode: 'waiting', vector })) : []),
];

for (const scenario of scenarios) {
  test(`${scenario.name}: a fresh approval runtime retains committed state after process termination`, { timeout: 180_000 }, async t => {
    let root: string;
    if (scenario.mode === 'plans' || scenario.mode === 'claims') {
      const host = createHostAssembly();
      assert.ok('assembly' in host, 'real restart execution profile is required');
      root = createDomainRoot(host.assembly, 'uc05-restart-');
    } else root = realpathSync(mkdtempSync(join(tmpdir(), 'uc05-restart-')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const { committed, restored } = await runRestartScenario(root, scenario);
    if (scenario.vector === 'pending-transaction-fails') {
      const observed = restored.observation as { journal: { mode: string; holdRef: string | null } };
      assert.equal(observed.journal.mode, 'paused', 'failure after shared pause must retain the durable stop');
      assert.ok(observed.journal.holdRef);
    }
    if (scenario.vector === 'claim-commits-before-pause') {
      const observed = restored.observation as { snapshot: { journal: { claims: { status: string }[] } }; replayOutcome: string };
      assert.equal(observed.replayOutcome, 'uncertain-effect');
      assert.equal(observed.snapshot.journal.claims.length, 1);
      assert.notEqual(observed.snapshot.journal.claims[0]?.status, 'closed', 'crash checkpoint must precede durable claim closure');
    }
    if (scenario.vector === 'commit-response-lost') {
      const observed = restored.observation as { serviceReceipt?: { outcome: string; eventRef: string | null }; resolutions: { responseKey: string; eventId: string }[] };
      assert.equal(observed.serviceReceipt?.outcome, 'ok', 'fresh service must accept the exact original response after acknowledgement loss');
      const resolution = observed.resolutions.find(item => item.responseKey === 'restart-lost-reply');
      assert.equal(observed.serviceReceipt?.eventRef, resolution?.eventId);
    }
    t.diagnostic(JSON.stringify({ platform: process.platform, priorPid: committed.pid, restoredPid: restored.pid, signal: committed.signal }));
  });
}

if (process.env['UC05_TEST_REAL'] === '1') {
  test('C15 successful restore propagates workspace cleanup failure', { timeout: 180_000 }, async t => {
    const host = createHostAssembly();
    assert.ok('assembly' in host);
    const root = createDomainRoot(host.assembly, 'uc05-restart-cleanup-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    await runPlanRestartPhase(root, 'commit');
    const release = DockerWorkspaceManager.prototype.releaseWorkspace;
    const failure = new Error('UC05_TEST_RELEASE_FAILURE');
    t.mock.method(DockerWorkspaceManager.prototype, 'releaseWorkspace', async function (this: DockerWorkspaceManager, taskId: string, workspaceId: string) {
      await release.call(this, taskId, workspaceId);
      throw failure;
    });
    await assert.rejects(runPlanRestartPhase(root, 'restore'), error => error === failure);
  });
}
