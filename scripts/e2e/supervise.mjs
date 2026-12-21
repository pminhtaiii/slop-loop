/** Own the deadline outside the journey so its workers are stopped before the next file. */
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [timeout, ...args] = process.argv.slice(2);
const windows = process.platform === 'win32';
const child = spawn(process.execPath, args, { detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let timedOut = false,
  failed = false,
  frame;
function inspect(chunk) {
  frame ??= chunk.toString().match(/(?:[\w-]+\.)+(?:mjs|ts):\d+:\d+/u)?.[0];
}
child.stdout.on('data', inspect);
child.stderr.on('data', inspect);
child.on('error', () => {
  failed = true;
});
const timer = setTimeout(() => {
  timedOut = true;
  if (windows) {
    const result = spawnSync(join(process.env.SYSTEMROOT, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 15000 });
    if (result.status !== 0) throw Error('Cannot confirm journey tree cleanup');
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}, Number(timeout));
async function waitForGroup(pid) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    }
    await delay(50);
  }
  throw Error('Journey process group has not exited');
}
child.on('close', async code => {
  clearTimeout(timer);
  if (timedOut && !windows) await waitForGroup(child.pid);
  const status = timedOut ? 'timeout' : failed || code !== 0 ? 'failed' : 'passed';
  process.stdout.write(JSON.stringify({ status, code, ...(status !== 'passed' && frame ? { frame } : {}) }));
});
