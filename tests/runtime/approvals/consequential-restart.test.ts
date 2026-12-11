/** Real OS kill/fresh-process witnesses. Requires explicit sentinel setup, never private profiles. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { pinnedDockerSpawn } from '../../../src/foundation/docker-spawn.ts';
import type { TeacherSetup } from './teacher-integration.ts';

const setupPath = process.env.UC05_CONSEQUENTIAL_SETUP;
const outputRoot = process.env.UC05_CONSEQUENTIAL_EVIDENCE;
const observer = `import json,pathlib,subprocess,hashlib,sys,os
r=pathlib.Path('/workspace/scratch/uc05');a=r/'artifact';p=r/'packages';e={'PATH':'/usr/local/bin:/usr/bin:/bin','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_OPTIONAL_LOCKS':'0','GIT_NO_REPLACE_OBJECTS':'1'}
def git(args,root=a):
 q=subprocess.run(['git']+args,cwd=root,env=e,capture_output=True);return q.stdout.decode().strip() if q.returncode==0 else ''
head=git(['rev-parse','--verify','HEAD']);count=git(['rev-list','--count','HEAD']);blob=git(['show','HEAD:src/calculator.py'])
refs=git(['for-each-ref','--format=%(refname) %(objectname)'],r/'remote.git');active=json.loads((p/'active.json').read_text()) if (p/'active.json').exists() else None
files={str(x.relative_to(r)):hashlib.sha256(x.read_bytes()).hexdigest() for x in r.rglob('*') if x.is_file()}
print(json.dumps({'head':head,'count':count,'repaired': 'raise ValueError' in blob,'refs':refs,'active':active,'environments':len(list(p.glob('op-*'))),'filesDigest':hashlib.sha256(json.dumps(files,sort_keys=True).encode()).hexdigest()}))`;
async function physicalObservation(setup: TeacherSetup, root: string): Promise<unknown> {
  const config = JSON.parse(readFileSync(setup.operatorConfig, 'utf8'));
  const saved = JSON.parse(readFileSync(join(root, 'operation.json'), 'utf8'));
  const args = [
    `--host=${config.endpoint}`,
    '--tlsverify',
    `--tlscacert=${join(config.authorityRoot, 'ca.pem')}`,
    `--tlscert=${join(config.authorityRoot, 'client.pem')}`,
    `--tlskey=${join(config.authorityRoot, 'client-key.pem')}`,
    'run',
    '--rm',
    '--pull=never',
    '--network=none',
    '--read-only',
    '--user=1000:1000',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--memory=134217728',
    '--cpus=1',
    '--pids-limit=32',
    `--mount=type=volume,source=${saved.workspace.scratchVolumeId},target=/workspace/scratch,readonly`,
    config.preparedImage,
    'python3',
    '-I',
    '-c',
    observer,
  ];
  const output = await pinnedDockerSpawn('docker', args, { timeoutMs: 30_000, maxOutputBytes: 32768 });
  assert.equal(output.exitCode, 0, output.stderr);
  assert.equal(output.timedOut, false);
  return JSON.parse(output.stdout);
}
async function child(setup: string, root: string, phase: string, family: string, window: string) {
  const module = new URL(import.meta.url.endsWith('.js') ? '../support/uc05/consequential-child.js' : '../support/uc05/consequential-child.ts', import.meta.url);
  const processChild = fork(fileURLToPath(module), [setup, root, phase, family, window], { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let stderr = '';
  processChild.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-32768);
  });
  const closed = once(processChild, 'close');
  const deadline = setTimeout(() => processChild.kill('SIGKILL'), 900_000);
  try {
    const input = await Promise.race([once(processChild, 'message').then(([m]) => m), closed.then(() => undefined)]);
    assert.ok(input, stderr || 'child exited before checkpoint');
    assert.equal(input.pid, processChild.pid);
    if (phase === 'effect') {
      const setupObject = JSON.parse(readFileSync(setup, 'utf8')) as TeacherSetup;
      const physical = await physicalObservation(setupObject, root);
      writeFileSync(join(root, 'physical-before-kill.json'), JSON.stringify(physical));
      assert.equal(processChild.kill('SIGKILL'), true);
    }
    const [code, signal] = await closed;
    writeFileSync(join(root, `${phase}-process.json`), JSON.stringify({ pid: processChild.pid, code, signal, stderr }));
    if (phase === 'effect') assert.equal(signal, 'SIGKILL', stderr);
    else assert.equal(code, 0, stderr);
    return input;
  } finally {
    clearTimeout(deadline);
    if (processChild.exitCode === null && processChild.signalCode === null) processChild.kill('SIGKILL');
    await closed;
  }
}
// Each family exercises physical effect interruption and successful duplicate refusal.
// Spend and settlement-link crash windows share the same receiver/store sequence.
const cases = [
  ...['commit', 'push', 'upgrade'].flatMap(family => ['post-effect', 'complete'].map(window => ({ family, window }))),
  { family: 'commit', window: 'spent' },
  { family: 'commit', window: 'settled' },
];
for (const { family, window } of cases) {
  test(`actual ${family} ${window} SIGKILL retains one effect and charged identity without replay`, { skip: !setupPath || !outputRoot, timeout: 1_800_000 }, async () => {
    assert.ok(setupPath && outputRoot);
    mkdirSync(outputRoot, { recursive: true });
    const root = mkdtempSync(join(resolve(outputRoot), `${family}-${window}-`));
    const killed = await child(setupPath, root, 'effect', family, window);
    const before = JSON.parse(readFileSync(join(root, 'checkpoint.json'), 'utf8'));
    assert.equal(before.record.spent, true);
    assert.equal(before.record.phase, window === 'settled' ? 'verified-effect' : window === 'complete' ? 'settled' : 'spent-intent');
    const restored = await child(setupPath, root, 'restore', family, window);
    assert.notEqual(restored.pid, killed.pid);
    const after = JSON.parse(readFileSync(join(root, 'restored.json'), 'utf8'));
    assert.deepEqual(after.task, before.task);
    assert.equal(computeCanonicalSha256(after.journal), computeCanonicalSha256(before.journal));
    const setup = JSON.parse(readFileSync(setupPath, 'utf8')) as TeacherSetup;
    const physical = await physicalObservation(setup, root);
    assert.deepEqual(physical, JSON.parse(readFileSync(join(root, 'physical-before-kill.json'), 'utf8')));
    const measured = physical as { count: string; repaired: boolean; refs: string; active: { version: string } | null; environments: number };
    if (family === 'commit') {
      assert.equal(measured.count, window === 'spent' ? '' : '1');
      assert.equal(measured.repaired, window !== 'spent');
    }
    if (family === 'push') assert.equal(measured.refs.startsWith('refs/heads/feature/interrupted '), window !== 'spent');
    if (family === 'upgrade') {
      assert.equal(measured.active?.version, window === 'spent' ? '1.0.0' : '2.0.0');
      assert.equal(measured.environments, window === 'spent' ? 1 : 2);
    }
    writeFileSync(
      join(root, 'receipt.json'),
      JSON.stringify({ tier: 'restart', family, window, killedPid: killed.pid, restoredPid: restored.pid, physical, recovery: after.recovery, noNewAttempts: true, noBudgetReset: true }, null, 2),
    );
  });
}
