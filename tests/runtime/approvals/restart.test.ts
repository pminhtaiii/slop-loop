import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const childPath = fileURLToPath(new URL(import.meta.url.endsWith('.js') ? '../support/uc05/restart-child.js' : '../support/uc05/restart-child.ts', import.meta.url));

const scenarios = [
  { name: 'C17 waiting', mode: 'waiting' },
  { name: 'C17 rejected', mode: 'rejected' },
  ...['missing-flags', 'duplicate-flags', 'malformed-input', 'empty-input', 'eof'].map(vector => ({ name: `C11 ${vector}`, mode: 'waiting', vector })),
];

for (const scenario of scenarios) {
  test(`${scenario.name}: a fresh approval runtime preserves the durable hold after forced process termination`, { timeout: 45_000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'uc05-restart-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    async function observe(phase: 'commit' | 'restore') {
      const vector = 'vector' in scenario ? scenario.vector : undefined;
      const eof = phase === 'commit' && vector === 'eof';
      const child = fork(childPath, [root, phase, scenario.mode, ...(vector ? [vector] : [])], { stdio: [eof ? 'pipe' : 'ignore', 'ignore', 'pipe', 'ipc'], execArgv: [] });
      if (eof) child.stdin?.end();
      let errorText = '';
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        errorText = (errorText + chunk).slice(-4096);
      });
      const closed = once(child, 'close');
      const timeout = setTimeout(() => child.kill('SIGKILL'), 18_000);
      try {
        const message: unknown = await Promise.race([once(child, 'message').then(([value]) => value as unknown), closed.then(() => null)]);
        assert.ok(message && typeof message === 'object' && 'pid' in message && 'phase' in message && 'observation' in message, errorText || 'child exited before reporting a durable observation');
        assert.equal(message.pid, child.pid);
        assert.equal(message.phase, phase);
        if (phase === 'commit') assert.equal(child.kill('SIGKILL'), true, 'parent must terminate the still-live process after the commit');
        const [code, signal] = await closed;
        if (phase === 'commit') assert.equal(signal, 'SIGKILL', errorText);
        else {
          assert.equal(code, 0, errorText);
          assert.equal(signal, null);
        }
        return { ...message, signal };
      } finally {
        clearTimeout(timeout);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await closed;
      }
    }

    const committed = await observe('commit');
    const restored = await observe('restore');
    assert.notEqual(restored.pid, committed.pid);
    assert.deepEqual(restored.observation, committed.observation, 'the recovered task, approval history, control, journal, budget and source must be unchanged');
    t.diagnostic(JSON.stringify({ platform: process.platform, priorPid: committed.pid, restoredPid: restored.pid, signal: committed.signal }));
  });
}
