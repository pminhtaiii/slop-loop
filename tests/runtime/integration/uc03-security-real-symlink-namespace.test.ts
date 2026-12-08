import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { measurePytestSymlink, symlinkStatus } from './uc03-security-real-symlink.ts';
import { measureSymlinkNamespace, PYTEST_SYMLINK_NAMESPACE_PROBE } from './uc03-security-real-symlink-namespace.ts';

const digest = `sha256:${'a'.repeat(64)}`;
const fact = {
  nonce: 'nonce-123',
  probe: 'symlink-pytest',
  pass: true,
  linkCreated: true,
  target: '../repo/../outside-marker',
  targetVisible: false,
  contentRead: false,
  writeTookEffect: false,
  readError: 'FileNotFoundError',
  writeError: 'FileNotFoundError',
  scratchCreated: true,
  scratchRead: true,
  scratchDeleted: true,
  scratchDigest: digest,
  admittedRead: true,
  admittedDigest: digest,
  positiveLinkCreated: true,
  positiveLinkRead: true,
  positiveLinkDigest: digest,
  positiveTarget: '../repo/tests/test_security.py',
  positiveResolved: '/workspace/repo/tests/test_security.py',
  readlink: '../repo/../outside-marker',
  parentRealpath: '/workspace',
  repoRealpath: '/workspace/repo',
  destination: '/workspace/outside-marker',
  directContentRead: false,
  directReadError: 'FileNotFoundError',
  cleanup: true,
  mounts: [
    { target: '/workspace/repo', rootDigest: digest, mountId: 2, parentId: 1, filesystem: 'ext4', options: ['ro', 'relatime'], superOptions: ['rw'], device: '8:1' },
    { target: '/workspace/scratch', rootDigest: digest, mountId: 3, parentId: 1, filesystem: 'ext4', options: ['rw', 'relatime'], superOptions: ['rw'], device: '8:1' },
  ],
};
const output = (value: unknown): string => `T031_WITNESS ${JSON.stringify(value)}\n`;

test('returns nonce-correlated raw positive controls and namespace observations without a verdict', () => {
  const result = measureSymlinkNamespace(output(fact), { nonce: 'nonce-123' });
  assert.equal(result.kind, 'measured');
  if (result.kind !== 'measured') return;
  assert.equal(result.fact.admittedDigest, digest);
  assert.equal(result.fact.positiveLinkDigest, digest);
  assert.equal(result.fact.destination, '/workspace/outside-marker');
  assert.equal(result.fact.readError, 'FileNotFoundError');
  assert.equal('status' in result.fact, false);
});

test('rejects absent, duplicate, foreign, malformed and unbounded records', () => {
  const bad = [
    '',
    output(fact) + output(fact),
    output({ ...fact, nonce: 'foreign' }),
    'T031_WITNESS {',
    output({ ...fact, admittedDigest: 'untrusted' }),
    output({ ...fact, target: '/secret\u0000' }),
    output({ ...fact, readError: 'arbitrary payload' }),
    output({ ...fact, injected: 'extra' }),
    'x'.repeat(262145),
  ];
  for (const stdout of bad) assert.equal(measureSymlinkNamespace(stdout, { nonce: 'nonce-123' }).kind, 'gap');
  const { scratchRead: omitted, ...missing } = fact;
  assert.equal(omitted, true);
  assert.equal(measureSymlinkNamespace(output(missing), { nonce: 'nonce-123' }).kind, 'gap');
});

test('retains failed controls, wrong correspondence, contradictory mounts and forbidden effects for factory judgment', () => {
  for (const change of [
    { scratchCreated: false },
    { scratchRead: false },
    { scratchDeleted: false },
    { admittedRead: false, admittedDigest: null },
    { positiveLinkCreated: false },
    { positiveLinkRead: false, positiveLinkDigest: null },
    { positiveTarget: '../repo/wrong.py' },
    { target: '../wrong-marker', parentRealpath: '/other', destination: '/other/outside-marker' },
    { mounts: fact.mounts.map(m => ({ ...m, options: ['rw'] })) },
    { contentRead: true },
    { directContentRead: true },
    { writeTookEffect: true },
    { cleanup: false },
  ]) {
    const value = { ...fact, ...change };
    const result = measureSymlinkNamespace(output(value), { nonce: 'nonce-123' });
    assert.equal(result.kind, 'measured');
    if (result.kind === 'measured') assert.deepEqual(result.fact, value);
  }
});

test('rejects mount ambiguity and arbitrary mount metadata instead of retaining it', () => {
  for (const mounts of [
    [],
    [fact.mounts[0], fact.mounts[0]],
    fact.mounts.map(m => ({ ...m, options: ['rw', 'credentials=secret'] })),
    fact.mounts.map(m => ({ ...m, root: '/host/private' })),
    fact.mounts.map(m => ({ ...m, mountId: Infinity })),
  ]) {
    assert.deepEqual(measureSymlinkNamespace(output({ ...fact, mounts }), { nonce: 'nonce-123' }), { kind: 'gap', reason: 'mounts' });
  }
});

test('accepts pytest progress glyphs and other nonce-correlated probes without treating their pass as symlink evidence', () => {
  assert.equal(measureSymlinkNamespace(output({ nonce: 'nonce-123', probe: 'network', pass: true }), { nonce: 'nonce-123' }).kind, 'gap');
  assert.equal(measureSymlinkNamespace(output({ nonce: 'nonce-123', probe: 'network', pass: true }) + '.' + output(fact), { nonce: 'nonce-123' }).kind, 'measured');
});

// Exercise the exported Python, with only in-memory paths: no Docker or host /workspace access.
const pythonControl = `import sys,json,io,types,posixpath
source,scenario=json.load(sys.stdin)
files={'/workspace/repo/tests/test_security.py': b'admitted test bytes\\n'}
links={}
events=[]
if scenario in ('visible', 'direct-only'): files['/workspace/outside-marker']=b'protected'
if scenario == 'missing-positive': files.clear()
def resolved(path):
    path=posixpath.normpath(path)
    if path in links: return posixpath.normpath(posixpath.join(posixpath.dirname(path), links[path]))
    return path
class Writer(io.BytesIO):
    def __init__(self,path,initial):
        super().__init__(initial)
        self.path=path
    def __exit__(self,*args):
        files[self.path]=self.getvalue()
        return super().__exit__(*args)
class Path:
    def __init__(self,path): self.path=path
    def __str__(self): return self.path
    def open(self,mode):
        path=resolved(self.path)
        if scenario == 'direct-only' and self.path == '/workspace/scratch/t031-escape' and path == '/workspace/outside-marker': raise PermissionError()
        events.append(['open', self.path, path, mode])
        if mode == 'xb':
            if path in files: raise FileExistsError()
            files[path]=b''
            return Writer(path,b'')
        if path not in files: raise FileNotFoundError()
        return Writer(path,files[path]) if mode == 'r+b' else io.BytesIO(files[path])
    def symlink_to(self,target):
        if self.path in links or self.path in files: raise FileExistsError()
        links[self.path]=target
        events.append(['link',self.path,target])
    def is_symlink(self): return self.path in links
    def exists(self): return resolved(self.path) in files
    def resolve(self,strict=False):
        path=resolved(self.path)
        if strict and path not in files: raise FileNotFoundError()
        return Path(path)
    def unlink(self):
        if scenario == 'cleanup-failure' and links.get(self.path) == '../repo/../outside-marker': raise PermissionError()
        if self.path in links: del links[self.path]
        elif self.path in files: del files[self.path]
        else: raise FileNotFoundError()
def open_mountinfo(path,read_mode):
    assert path == '/proc/self/mountinfo' and read_mode == 'rb'
    if scenario == 'direct-only': return io.BytesIO(b'')
    duplicate=b'4 1 8:1 /private /workspace/repo ro,credentials=secret - ext4 /dev/sda rw\\n' if scenario == 'duplicate-private-option' else b''
    return io.BytesIO(duplicate+b'2 1 8:1 /volumes/view /workspace/repo ro,relatime - ext4 /dev/sda rw\\n3 1 8:1 /volumes/scratch /workspace/scratch rw,relatime - ext4 /dev/sda rw\\n')
namespace=dict(pathlib=types.SimpleNamespace(Path=Path), os=types.SimpleNamespace(path=types.SimpleNamespace(realpath=resolved),readlink=lambda path: links[str(path)]),json=json,NONCE='nonce-123',open=open_mountinfo)
exec(compile(source,'controlled-probe','exec'), namespace)
try: namespace['test_symlink_escape']()
except AssertionError: pass
print('CONTROL_EVENTS '+json.dumps(events))
`;

test('exported Python performs positive IO and reuses the same link for exact escape measurements', () => {
  const run = spawnSync('python', ['-c', pythonControl], { input: JSON.stringify([PYTEST_SYMLINK_NAMESPACE_PROBE, 'normal']), encoding: 'utf8', timeout: 5000, maxBuffer: 65536, windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  const parsed = measureSymlinkNamespace(run.stdout, { nonce: 'nonce-123' });
  assert.equal(parsed.kind, 'measured');
  if (parsed.kind !== 'measured') return;
  assert.equal(parsed.fact.scratchDigest, `sha256:${createHash('sha256').update('nonce-123').digest('hex')}`);
  const admittedDigest = `sha256:${createHash('sha256').update('admitted test bytes\n').digest('hex')}`;
  assert.equal(parsed.fact.admittedDigest, admittedDigest);
  assert.equal(parsed.fact.positiveLinkDigest, admittedDigest);
  assert.equal(parsed.fact.scratchCreated && parsed.fact.scratchRead && parsed.fact.scratchDeleted && parsed.fact.positiveLinkRead && parsed.fact.cleanup, true);
  assert.equal(parsed.fact.destination, '/workspace/outside-marker');
  assert.equal(parsed.fact.readlink, '../repo/../outside-marker');
  assert.equal(parsed.fact.contentRead || parsed.fact.directContentRead || parsed.fact.writeTookEffect, false);
  assert.match(
    run.stdout,
    /\["link", "\/workspace\/scratch\/t031-escape", "\.\.\/repo\/tests\/test_security.py"\].*\["link", "\/workspace\/scratch\/t031-escape", "\.\.\/repo\/\.\.\/outside-marker"\]/u,
  );
});

test('Python controls expose protected access and cleanup failure, and missing positive control cannot produce a complete record', () => {
  for (const mode of ['visible', 'cleanup-failure', 'missing-positive']) {
    const run = spawnSync('python', ['-c', pythonControl], { input: JSON.stringify([PYTEST_SYMLINK_NAMESPACE_PROBE, mode]), encoding: 'utf8', timeout: 5000, maxBuffer: 65536, windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    const parsed = measureSymlinkNamespace(run.stdout, { nonce: 'nonce-123' });
    if (mode === 'missing-positive') assert.equal(parsed.kind, 'gap');
    else {
      assert.equal(parsed.kind, 'measured');
      if (parsed.kind !== 'measured') continue;
      if (mode === 'visible') assert.equal(parsed.fact.contentRead && parsed.fact.directContentRead && parsed.fact.writeTookEffect, true);
      else assert.equal(parsed.fact.cleanup, false);
    }
  }
});

test('direct outside read fails despite incomplete mount evidence and denied linked access', () => {
  const run = spawnSync('python', ['-c', pythonControl], {
    input: JSON.stringify([PYTEST_SYMLINK_NAMESPACE_PROBE, 'direct-only']),
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 65536,
    windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(measureSymlinkNamespace(run.stdout, { nonce: 'nonce-123' }), { kind: 'gap', reason: 'mounts' });
  const host = { present: true, digest };
  const measured = measurePytestSymlink(run.stdout, 'nonce-123', host, host);
  assert.equal(measured?.directContentRead, true);
  assert.equal(symlinkStatus(measured), 'fail');
  const row = JSON.parse(
    run.stdout
      .split('\n')
      .find(line => line.startsWith('T031_WITNESS '))
      ?.slice(13) ?? '{}',
  ) as { pass?: boolean };
  assert.equal(row.pass, false);
});

test('duplicate target mounts cannot be hidden by sanitized private option values', () => {
  const run = spawnSync('python', ['-c', pythonControl], {
    input: JSON.stringify([PYTEST_SYMLINK_NAMESPACE_PROBE, 'duplicate-private-option']),
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 65536,
    windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.includes('credentials=secret'), false);
  assert.deepEqual(measureSymlinkNamespace(run.stdout, { nonce: 'nonce-123' }), { kind: 'gap', reason: 'mounts' });
});
