import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runRestartScenario } from '../support/uc05/restart-process.ts';
const terminalVectors = ['ctrl-c', 'terminal-close'];
const scenarios = [
  ...(process.env['UC05_TEST_REAL'] === '1' ? [{ name: 'C15 three-slots-fourth-denied', mode: 'plans', vector: 'three-slots-fourth-denied' }] : []),
  ...(process.env['UC05_TEST_REAL'] === '1'
    ? ['approval-committed-before-claim', 'claim-committed-before-dispatch', 'pause-commits-before-claim', 'claim-commits-before-pause'].map(vector => ({
        name: `C18/C20 ${vector}`,
        mode: 'claims',
        vector,
        compare: false,
      }))
    : []),
  { name: 'C17 waiting', mode: 'waiting' },
  { name: 'C17 rejected', mode: 'rejected' },
  { name: 'C20 commit-response-lost', mode: 'runnable', vector: 'commit-response-lost' },
  ...['pending-transaction-fails', 'decision-transaction-fails', 'pending-request-race'].map(vector => ({ name: `C20 ${vector}`, mode: 'runnable', vector })),
  ...['missing-flags', 'duplicate-flags', 'malformed-input', 'empty-input', 'eof', 'store-timeout'].map(vector => ({ name: `C11 ${vector}`, mode: 'waiting', vector })),
  ...(process.env['UC05_TEST_PTY'] === '1' ? terminalVectors.map(vector => ({ name: `C11 ${vector}`, mode: 'waiting', vector })) : []),
];

for (const scenario of scenarios) {
  test(`${scenario.name}: a fresh approval runtime retains committed state after process termination`, { timeout: 180_000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'uc05-restart-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const { committed, restored } = await runRestartScenario(root, scenario);
    t.diagnostic(JSON.stringify({ platform: process.platform, priorPid: committed.pid, restoredPid: restored.pid, signal: committed.signal }));
  });
}
