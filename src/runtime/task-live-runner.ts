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
result = subprocess.run([sys.executable,'-B','-m','pytest','-p','no:cacheprovider','-q',test],timeout=40,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
if result.returncode in (0,1):
    print('passed' if result.returncode == 0 else 'failed')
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
