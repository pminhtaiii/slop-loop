import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const childPath = fileURLToPath(new URL(import.meta.url.endsWith('.js') ? '../support/uc05/restart-child.js' : '../support/uc05/restart-child.ts', import.meta.url));

const terminalDriver = `
import os
import pty
import select
import signal
import sys
import time

vector = sys.argv[1]
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[2], sys.argv[2:])

deadline = time.monotonic() + 12
terminated = False
try:
    output = b""
    while b"Type \\"approve\\" or \\"reject\\"" not in output:
        if not select.select([terminal], [], [], max(0, deadline - time.monotonic()))[0]:
            raise TimeoutError("approval prompt was not presented in the PTY")
        output = (output + os.read(terminal, 4096))[-8192:]

    expected = signal.SIGINT if vector == "ctrl-c" else signal.SIGHUP
    if vector == "ctrl-c":
        os.write(terminal, b"\\x03")
    else:
        os.close(terminal)
        terminal = None

    while time.monotonic() < deadline:
        result, status = os.waitpid(pid, os.WNOHANG)
        if result:
            terminated = True
            if os.waitstatus_to_exitcode(status) != -expected:
                raise RuntimeError(f"unexpected terminal exit status: {status}")
            break
        time.sleep(0.02)
    if not terminated:
        raise TimeoutError("operator runtime survived the PTY interruption")
finally:
    if terminal is not None:
        os.close(terminal)
    if not terminated:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
`;

const terminalVectors = ['ctrl-c', 'terminal-close'];
const scenarios = [
  { name: 'C17 waiting', mode: 'waiting' },
  { name: 'C17 rejected', mode: 'rejected' },
  { name: 'C20 commit-response-lost', mode: 'runnable', vector: 'commit-response-lost' },
  ...['missing-flags', 'duplicate-flags', 'malformed-input', 'empty-input', 'eof', 'store-timeout'].map(vector => ({ name: `C11 ${vector}`, mode: 'waiting', vector })),
  ...(process.env['UC05_TEST_PTY'] === '1' ? terminalVectors.map(vector => ({ name: `C11 ${vector}`, mode: 'waiting', vector })) : []),
];

for (const scenario of scenarios) {
  test(`${scenario.name}: a fresh approval runtime retains committed state after process termination`, { timeout: 45_000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'uc05-restart-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    async function observe(phase: 'commit' | 'restore') {
      const vector = 'vector' in scenario ? scenario.vector : undefined;
      if (phase === 'commit' && vector && terminalVectors.includes(vector)) {
        assert.equal(process.platform, 'linux', 'PTY evidence requires a supported Linux host');
        const terminal = spawnSync('python3', ['-c', terminalDriver, vector, process.execPath, childPath, root, phase, scenario.mode, vector], {
          encoding: 'utf8',
          timeout: 15_000,
        });
        assert.equal(terminal.status, 0, terminal.stderr || terminal.error?.message);
        const committed = JSON.parse(readFileSync(join(root, 'operator-checkpoint.json'), 'utf8')) as { pid: number; observation: unknown };
        return { ...committed, signal: vector === 'ctrl-c' ? 'SIGINT' : 'SIGHUP' };
      }
      const usesStdin = phase === 'commit' && (vector === 'eof' || vector === 'empty-input');
      const child = fork(childPath, [root, phase, scenario.mode, ...(vector ? [vector] : [])], {
        stdio: [usesStdin ? 'pipe' : 'ignore', usesStdin ? 'pipe' : 'ignore', 'pipe', 'ipc'],
        execArgv: [],
      });
      let output = '';
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        output = (output + chunk).slice(-4096);
        if (!child.stdin?.writableEnded && output.includes('Type "approve" or "reject"')) {
          child.stdin?.end(vector === 'empty-input' ? '\n' : '');
        }
      });
      let errorText = '';
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        errorText = (errorText + chunk).slice(-4096);
      });
      const closed = once(child, 'close');
      const timeout = setTimeout(() => child.kill('SIGKILL'), vector === 'store-timeout' ? 30_000 : 18_000);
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
