/** Real OS kill/fresh-process witnesses. Requires explicit sentinel setup, never private profiles. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { pinnedDockerSpawn } from '../../../src/foundation/docker-spawn.ts';
import type { TeacherSetup } from './teacher-integration.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';

const setupPath = process.env.UC05_CONSEQUENTIAL_SETUP;
const manifestPath = process.env.UC05_CONSEQUENTIAL_SETUP_MANIFEST;
const outputRoot = process.env.UC05_CONSEQUENTIAL_EVIDENCE;
const observer = `import json,pathlib,subprocess,hashlib,sys,os,re,zipfile,stat
r=pathlib.Path('/workspace/scratch/uc05');a=r/'artifact';p=r/'packages';e={'PATH':'/usr/local/bin:/usr/bin:/bin','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_OPTIONAL_LOCKS':'0','GIT_NO_REPLACE_OBJECTS':'1'}
def git(args,root=a):
 q=subprocess.run(['git']+args,cwd=root,env=e,capture_output=True);return q.stdout.decode().strip() if q.returncode==0 else ''
head=git(['rev-parse','--verify','HEAD']);count=git(['rev-list','--count','HEAD']);blob=git(['show','HEAD:src/calculator.py'])
refs=git(['for-each-ref','--format=%(refname) %(objectname)'],r/'remote.git');active=json.loads((p/'active.json').read_text()) if (p/'active.json').exists() else None
expected='''def divide(a, b):
    if b == 0:
        raise ValueError("divisor")
    return a / b'''
prior='''def divide(a, b):
    return a / b'''
consumer=None
if active:
 assert set(active)=={'target','version','environmentDigest'} and re.fullmatch(r'op-[a-f0-9-]{36}',active['target']) and active['version'] in ['1.0.0','2.0.0']
 target=p/active['target'];assert target.resolve().parent==p.resolve()
 for item in [target,*target.rglob('*')]:
  assert not item.is_symlink()
  if item.is_file():assert stat.S_ISREG(item.stat().st_mode) and item.stat().st_nlink==1
 registry=json.loads(pathlib.Path('/opt/uc05/wheels/registry.json').read_text());wheel=pathlib.Path(registry[active['version']]['path'])
 assert hashlib.sha256(wheel.read_bytes()).hexdigest()==registry[active['version']]['sha256']
 with zipfile.ZipFile(wheel) as archive:assert (target/'uc05_demo.py').read_bytes()==archive.read('uc05_demo.py')
 code='import json,sys;sys.dont_write_bytecode=True;sys.path.insert(0,sys.argv[1]);import uc05_demo;print(json.dumps(dict(version=uc05_demo.__version__,value=uc05_demo.VALUE)))'
 imported=subprocess.run(['python3','-I','-S','-c',code,str(target)],env={'PATH':'/usr/local/bin:/usr/bin:/bin','PYTHONDONTWRITEBYTECODE':'1'},capture_output=True,timeout=10,check=True)
 consumer=json.loads(imported.stdout)
files={str(x.relative_to(r)):hashlib.sha256(x.read_bytes()).hexdigest() for x in r.rglob('*') if x.is_file()}
print(json.dumps({'head':head,'count':count,'repaired':blob==expected,'preRepairAbsent':prior not in blob,'refs':refs,'active':active,'consumer':consumer,'environments':len(list(p.glob('op-*'))),'filesDigest':hashlib.sha256(json.dumps(files,sort_keys=True).encode()).hexdigest()}))`;
async function physicalObservation(setup: TeacherSetup, root: string): Promise<unknown> {
  const config = JSON.parse(readFileSync(setup.operatorConfig, 'utf8'));
  const saved = JSON.parse(readFileSync(join(root, 'operation.json'), 'utf8'));
  assert.equal(saved.workspace.scratchVolumeId, computeWorkspaceVolumeIds(saved.ids.taskId, saved.ids.workspaceId).scratchVolumeId);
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
  const module = new URL(import.meta.url.endsWith('.js') ? '../support/approval/consequential-child.js' : '../support/approval/consequential-child.ts', import.meta.url);
  const processChild = fork(fileURLToPath(module), [setup, root, phase, family, window], { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let stderr = '';
  processChild.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-32768);
  });
  const closed = once(processChild, 'close');
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    processChild.kill('SIGKILL');
  }, 900_000);
  processChild.on('close', (code, signal) => writeFileSync(join(root, `${phase}-process.json`), JSON.stringify({ pid: processChild.pid, code, signal, stderr, timedOut })));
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
    assert.equal(timedOut, false, 'bounded child run timed out; retained process receipt is inconclusive');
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
function parseCaseSetups(manifest: unknown): Map<string, TeacherSetup> {
  assert.ok(typeof manifest === 'object' && manifest !== null && 'schemaVersion' in manifest && manifest.schemaVersion === 1 && 'cases' in manifest && Object.keys(manifest).length === 2);
  assert.ok(typeof manifest.cases === 'object' && manifest.cases !== null && !Array.isArray(manifest.cases));
  const entries = manifest.cases as Record<string, unknown>;
  assert.deepEqual(Object.keys(entries).sort(), cases.map(c => `${c.family}/${c.window}`).sort());
  const descriptors = new Map<string, TeacherSetup>();
  for (const [key, entry] of Object.entries(entries)) {
    assert.ok(
      typeof entry === 'object' &&
        entry !== null &&
        Object.keys(entry).length === 2 &&
        'operatorConfig' in entry &&
        'environmentFile' in entry &&
        typeof entry.operatorConfig === 'string' &&
        typeof entry.environmentFile === 'string' &&
        isAbsolute(entry.operatorConfig) &&
        isAbsolute(entry.environmentFile) &&
        entry.operatorConfig.length <= 1024 &&
        entry.environmentFile.length <= 1024 &&
        !/[\u0000-\u001f]/.test(entry.operatorConfig + entry.environmentFile),
    );
    descriptors.set(key, { operatorConfig: entry.operatorConfig, environmentFile: entry.environmentFile });
  }
  assert.equal(new Set([...descriptors.values()].map(v => v.operatorConfig)).size, cases.length, 'each independent case must have its own original authority');
  assert.equal(new Set([...descriptors.values()].map(v => v.environmentFile)).size, cases.length);
  return descriptors;
}
test('restart fixture input refuses missing, extra, shared-authority and nonabsolute setup descriptors', () => {
  const valid = {
    schemaVersion: 1,
    cases: Object.fromEntries(
      cases.map(c => {
        const key = `${c.family}/${c.window}`;
        return [key, { operatorConfig: resolve('fixtures', key, 'operator.json'), environmentFile: resolve('fixtures', key, 'env.json') }];
      }),
    ),
  };
  assert.equal(parseCaseSetups(valid).size, 8);
  assert.throws(() => parseCaseSetups({ ...valid, unknown: true }));
  assert.throws(() => parseCaseSetups({ schemaVersion: 1, cases: {} }));
  assert.throws(() => parseCaseSetups({ ...valid, cases: { ...valid.cases, extra: valid.cases['commit/post-effect'] } }));
  assert.throws(() => parseCaseSetups({ ...valid, cases: { ...valid.cases, 'commit/complete': valid.cases['commit/post-effect'] } }));
  assert.throws(() => parseCaseSetups({ ...valid, cases: { ...valid.cases, 'commit/complete': { operatorConfig: 'relative.json', environmentFile: resolve('env.json') } } }));
});
function setupFor(family: string, window: string): TeacherSetup {
  if (!manifestPath) {
    assert.ok(setupPath);
    return JSON.parse(readFileSync(setupPath, 'utf8')) as TeacherSetup;
  }
  const descriptors = parseCaseSetups(JSON.parse(readFileSync(manifestPath, 'utf8')));
  const selected = descriptors.get(`${family}/${window}`);
  assert.ok(selected);
  return selected;
}
for (const { family, window } of cases) {
  test(`actual ${family} ${window} SIGKILL retains one effect and charged identity without replay`, { skip: !(setupPath || manifestPath) || !outputRoot, timeout: 1_800_000 }, async () => {
    assert.ok((setupPath || manifestPath) && outputRoot);
    mkdirSync(outputRoot, { recursive: true });
    const root = mkdtempSync(join(resolve(outputRoot), `${family}-${window}-`));
    const selected = setupFor(family, window);
    const selectedPath = join(root, 'setup.json');
    writeFileSync(selectedPath, JSON.stringify(selected));
    const killed = await child(selectedPath, root, 'effect', family, window);
    const before = JSON.parse(readFileSync(join(root, 'checkpoint.json'), 'utf8'));
    assert.equal(before.record.spent, true);
    assert.equal(before.record.phase, window === 'settled' ? 'verified-effect' : window === 'complete' ? 'settled' : 'spent-intent');
    const restored = await child(selectedPath, root, 'restore', family, window);
    assert.notEqual(restored.pid, killed.pid);
    const after = JSON.parse(readFileSync(join(root, 'restored.json'), 'utf8'));
    assert.deepEqual(after.task, before.task);
    assert.equal(computeCanonicalSha256(after.journal), computeCanonicalSha256(before.journal));
    const physical = await physicalObservation(selected, root);
    assert.deepEqual(physical, JSON.parse(readFileSync(join(root, 'physical-before-kill.json'), 'utf8')));
    const measured = physical as {
      count: string;
      repaired: boolean;
      preRepairAbsent: boolean;
      refs: string;
      active: { version: string } | null;
      consumer: { version: string; value: string } | null;
      environments: number;
    };
    if (family === 'commit') {
      assert.equal(measured.count, window === 'spent' ? '' : '1');
      assert.equal(measured.repaired, window !== 'spent');
      if (window !== 'spent') assert.equal(measured.preRepairAbsent, true);
    }
    if (family === 'push') {
      assert.equal(measured.refs.startsWith('refs/heads/feature/interrupted '), window !== 'spent');
      assert.equal(measured.repaired, true);
      assert.equal(measured.preRepairAbsent, true);
    }
    if (family === 'upgrade') {
      assert.equal(measured.active?.version, window === 'spent' ? '1.0.0' : '2.0.0');
      assert.equal(measured.environments, window === 'spent' ? 1 : 2);
      assert.deepEqual(measured.consumer, window === 'spent' ? { version: '1.0.0', value: 'managed-v1' } : { version: '2.0.0', value: 'managed-v2' });
    }
    writeFileSync(
      join(root, 'receipt.json'),
      JSON.stringify({ tier: 'restart', family, window, killedPid: killed.pid, restoredPid: restored.pid, physical, recovery: after.recovery, noNewAttempts: true, noBudgetReset: true }, null, 2),
    );
  });
}
