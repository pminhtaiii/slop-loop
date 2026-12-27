import { spawn } from 'node:child_process';
import type { TaskFiles } from './task-host.ts';
import type { Scope } from './task-live-config.ts';
import { ensure } from './task-state.ts';

// Only file bytes cross stdin. No checkout, operator environment, Docker socket or network in the container.
const program = String.raw`
import json, os, pathlib, subprocess, sys
files, test = json.load(sys.stdin)
for name, text in files.items():
    p = pathlib.Path(name)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding='utf-8')

# Load pinned pytest before exposing project modules. Only the supervising process
# writes the verdict to Docker. An exit code alone cannot establish completion.
runner = """
import json, os, pytest, sys
test, channel = sys.argv[1:]
write = os.write
sys.path.append(os.getcwd())

class Results:
    def __init__(self):
        self.phases = {}
        self.finished = False

    def pytest_collection_finish(self, session):
        self.phases = {item.nodeid: [] for item in session.items}

    def pytest_runtest_logreport(self, report):
        self.phases[report.nodeid].append((report.when, report.outcome))

    def pytest_sessionfinish(self, session):
        self.finished = True

reports = Results()
code = pytest.main(['-p','no:cacheprovider','--noconftest','-q',test], plugins=[reports])
passed, failed = 0, 0
if reports.finished:
    for result in reports.phases.values():
        if result == [('setup','passed'), ('call','passed'), ('teardown','passed')]:
            passed += 1
        elif result == [('setup','passed'), ('call','failed'), ('teardown','passed')]:
            failed += 1
    write(int(channel), json.dumps([len(reports.phases), passed, failed]).encode())
sys.exit(code)
"""
reader, channel = os.pipe()
result = subprocess.run([sys.executable,'-I','-B','-c',runner,test,str(channel)],pass_fds=(channel,),timeout=40,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
os.close(channel)
os.set_blocking(reader, False)
total, passed, failed = json.loads(os.read(reader, 128))
if all(type(n) is int and n >= 0 for n in (total, passed, failed)) and total > 0 and total == passed + failed:
    if result.returncode == 0 and passed == total:
        print('passed')
    elif result.returncode == 1 and failed:
        print('failed')
`;

export async function isolated(scope: Scope, files: TaskFiles, signal: AbortSignal): Promise<boolean> {
  const args = [
    'run',
    '--rm',
    '--pull=never',
    '-i',
    '--network',
    'none',
    '--user',
    '65534:65534',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--memory',
    '256m',
    '--cpus',
    '1',
    '--pids-limit',
    '48',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=16m',
    '--workdir',
    '/tmp',
    '--env',
    'PYTEST_DISABLE_PLUGIN_AUTOLOAD=1',
    scope.image,
    'python',
    '-I',
    '-B',
    '-c',
    program,
  ];
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(path|userprofile|home|systemroot|temp|tmp|localappdata)$/iu.test(name)));
  const child = spawn('docker', args, { env, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'] });
  const result = await new Promise<string>((resolve, reject) => {
    let output = '';
    child.once('error', reject);
    child.stdin.once('error', reject);
    child.stdout.on('data', data => {
      if (output.length < 64) output += String(data);
    });
    child.once('close', code => resolve(code === 0 ? output.trim() : ''));
    child.stdin.end(JSON.stringify([files, scope.test]));
  });
  ensure(result === 'passed' || result === 'failed');
  return result === 'passed';
}
