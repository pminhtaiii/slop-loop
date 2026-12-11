import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// store-timeout waits out the real-tier approval deadline before the child reports.
import { REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS } from '../../../../src/runtime/real-tier-owners.ts';
const childPath = fileURLToPath(new URL(import.meta.url.endsWith('.js') ? './restart-child.js' : './restart-child.ts', import.meta.url));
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

export interface RestartScenario {
  readonly mode: string;
  readonly vector?: string;
  readonly compare?: boolean;
}
export interface RestartCheckpoint {
  readonly pid: number;
  readonly phase?: 'commit' | 'restore';
  readonly observation: unknown;
  readonly signal: string | null;
  readonly metrics?: unknown;
}
export async function runRestartScenario(root: string, scenario: RestartScenario): Promise<{ readonly committed: RestartCheckpoint; readonly restored: RestartCheckpoint }> {
  async function observe(phase: 'commit' | 'restore') {
    const vector = scenario.vector;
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
    const timeout = setTimeout(
      () => child.kill('SIGKILL'),
      scenario.mode === 'plans' || scenario.mode === 'claims' ? 120_000 : vector === 'store-timeout' ? REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS + 15_000 : 18_000,
    );
    try {
      const message: unknown = await Promise.race([once(child, 'message').then(([value]) => value as unknown), closed.then(() => null)]);
      assert.ok(
        message && typeof message === 'object' && 'pid' in message && typeof message.pid === 'number' && 'phase' in message && 'observation' in message,
        errorText || 'child exited before reporting a durable observation',
      );
      assert.equal(message.pid, child.pid);
      assert.equal(message.phase, phase);
      if (phase === 'commit') assert.equal(child.kill('SIGKILL'), true, 'parent must terminate the still-live process after the commit');
      const [code, signal] = await closed;
      if (phase === 'commit') assert.equal(signal, 'SIGKILL', errorText);
      else {
        assert.equal(code, 0, errorText);
        assert.equal(signal, null);
      }
      return { pid: message.pid, phase, observation: message.observation, signal: signal as string | null, metrics: 'metrics' in message ? message.metrics : undefined };
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
  }

  const committed = await observe('commit');
  const restored = await observe('restore');
  assert.notEqual(restored.pid, committed.pid);
  if (scenario.compare !== false) assert.deepEqual(restored.observation, committed.observation, 'the recovered durable state must be unchanged');
  return { committed, restored };
}
