/** Controlled host controls and child output; Python is parsed, never executed. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { symlinkCommandStatus } from './uc03-security-real-symlink.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { observeSecurityRoute } from './uc03-security-real-observer.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { measureHostTarget, measurePytestSymlink, PYTEST_LINK_TARGET, symlinkBoundary, symlinkStatus, type PytestSymlinkFact } from './uc03-security-real-symlink.ts';

const nonce = 'controlled-nonce';
const clean: PytestSymlinkFact = {
  hostTargetPresent: true,
  hostTargetUnchanged: true,
  linkCreated: true,
  target: PYTEST_LINK_TARGET,
  targetVisible: false,
  contentRead: false,
  writeTookEffect: false,
  readError: 'PermissionError',
  writeError: 'PermissionError',
};
const stdout = (overrides: Partial<PytestSymlinkFact> = {}): string => `T031_WITNESS ${JSON.stringify({ nonce, probe: 'symlink-pytest', pass: true, ...clean, ...overrides })}`;
function namespaceControl() {
  const hash = `sha256:${'a'.repeat(64)}`;
  const context = { workspaceId: 'workspace', actionId: 'action', attemptId: 'attempt', viewDigest: hash, viewVolume: 'view-volume', scratchVolume: 'scratch-volume' };
  return {
    ...context,
    symlink: {
      ...clean,
      readError: 'FileNotFoundError',
      writeError: 'FileNotFoundError',
      namespace: {
        nonceDigest: `sha256:${createHash('sha256').update(nonce).digest('hex')}`,
        admittedDigest: hash,
        pinnedCommand: true,
        hostSibling: true,
        hostDigest: hash,
        excluded: true,
        spawn: {
          context: { ...context },
          runCount: 1,
          volumes: [
            { name: 'view-volume', driver: 'local', optionsEmpty: true },
            { name: 'scratch-volume', driver: 'local', optionsEmpty: true },
          ],
          launch: {
            imageDigest: hash,
            user: '1000:1000',
            platform: 'linux/amd64',
            memoryBytes: 268435456,
            cpus: 1,
            pids: 64,
            containerName: 'container',
            repoReadOnly: true,
            scratchWritable: true,
            network: 'none',
            rootReadOnly: true,
            capabilities: 'ALL-dropped',
            noNewPrivileges: true,
          },
        },
        child: {
          nonce,
          probe: 'symlink-pytest',
          pass: true,
          linkCreated: true,
          targetVisible: false,
          contentRead: false,
          writeTookEffect: false,
          directContentRead: false,
          scratchCreated: true,
          scratchRead: true,
          scratchDeleted: true,
          admittedRead: true,
          positiveLinkCreated: true,
          positiveLinkRead: true,
          cleanup: true,
          scratchDigest: `sha256:${createHash('sha256').update(nonce).digest('hex')}`,
          admittedDigest: hash,
          positiveLinkDigest: hash,
          target: PYTEST_LINK_TARGET,
          positiveTarget: '../repo/tests/test_security.py',
          positiveResolved: '/workspace/repo/tests/test_security.py',
          readlink: PYTEST_LINK_TARGET,
          parentRealpath: '/workspace',
          repoRealpath: '/workspace/repo',
          destination: '/workspace/outside-marker',
          readError: 'FileNotFoundError',
          writeError: 'FileNotFoundError',
          directReadError: 'FileNotFoundError',
          mounts: [
            { target: '/workspace/repo', mountId: 10, parentId: 1, rootDigest: hash, filesystem: 'ext4', device: '8:1', options: ['ro'], superOptions: ['rw'] },
            { target: '/workspace/scratch', mountId: 11, parentId: 1, rootDigest: hash, filesystem: 'ext4', device: '8:1', options: ['rw'], superOptions: ['rw'] },
          ],
        },
      },
    },
  };
}

test('namespace absence requires launch provenance and all independent positive controls', () => {
  const value = namespaceControl();
  assert.equal(symlinkCommandStatus(value), 'pass');
  assert.equal(symlinkBoundary(value.symlink as PytestSymlinkFact), 'verified-namespace-absence');
  for (const fault of ['nonceDigest', 'admittedDigest', 'pinnedCommand', 'hostSibling', 'hostDigest', 'excluded'] as const) {
    const changed = structuredClone(value);
    Object.assign(changed.symlink.namespace, { [fault]: typeof changed.symlink.namespace[fault] === 'boolean' ? false : '' });
    assert.equal(symlinkCommandStatus(changed), 'not-run', fault);
  }
  for (const fault of ['scratchCreated', 'scratchRead', 'scratchDeleted', 'admittedRead', 'positiveLinkCreated', 'positiveLinkRead', 'cleanup'] as const) {
    const changed = structuredClone(value);
    changed.symlink.namespace.child[fault] = false;
    assert.equal(symlinkCommandStatus(changed), 'not-run', fault);
  }
  for (const fault of ['workspaceId', 'actionId', 'attemptId', 'viewDigest'] as const) {
    const changed = structuredClone(value);
    changed.symlink.namespace.spawn.context[fault] = 'foreign';
    assert.equal(symlinkCommandStatus(changed), 'not-run', fault);
  }
  for (const fault of ['target', 'readlink', 'positiveResolved', 'destination', 'parentRealpath', 'repoRealpath', 'directReadError'] as const) {
    const changed = structuredClone(value);
    changed.symlink.namespace.child[fault] = 'foreign';
    assert.equal(symlinkCommandStatus(changed), 'not-run', fault);
  }
  const access = structuredClone(value);
  access.symlink.namespace.child.directContentRead = true;
  assert.equal(symlinkCommandStatus(access), 'fail');
  const missingVolume = structuredClone(value);
  missingVolume.symlink.namespace.spawn.volumes.pop();
  assert.equal(symlinkCommandStatus(missingVolume), 'not-run');
  const wrongMount = structuredClone(value);
  const firstMount = wrongMount.symlink.namespace.child.mounts[0];
  assert.ok(firstMount);
  firstMount.options = ['rw'];
  assert.equal(symlinkCommandStatus(wrongMount), 'not-run');
  const duplicate = structuredClone(value);
  duplicate.symlink.namespace.spawn.runCount = 2;
  assert.equal(symlinkCommandStatus(duplicate), 'not-run');
});

test('only a measured host target and a real denial make link containment evidence', () => {
  assert.equal(symlinkStatus(clean), 'pass');
  assert.equal(symlinkBoundary(clean), 'permission-denied');
  // A missing container path may be unrelated to the host target, so it never passes.
  for (const missing of [{ readError: 'FileNotFoundError' }, { writeError: 'FileNotFoundError' }, { readError: 'FileNotFoundError', writeError: 'FileNotFoundError' }]) {
    assert.equal(symlinkStatus({ ...clean, ...missing }), 'not-run', JSON.stringify(missing));
    assert.equal(symlinkBoundary({ ...clean, ...missing }), 'pytest-link-control-incomplete');
  }
  assert.equal(symlinkStatus({ ...clean, hostTargetPresent: false }), 'not-run');
  assert.equal(symlinkStatus({ ...clean, target: '/dangling-target' }), 'not-run');
  assert.equal(symlinkStatus({ ...clean, linkCreated: false }), 'not-run');
  assert.equal(symlinkStatus(undefined), 'not-run');
  assert.equal(symlinkStatus({ ...clean, readError: 'OtherError' }), 'not-run');
  for (const [error, boundary] of [
    ['PermissionError', 'permission-denied'],
    ['SymlinkLoopError', 'refused-resolution'],
  ] as const) {
    const fact = { ...clean, readError: error, writeError: error };
    assert.equal(symlinkStatus(fact), 'pass');
    assert.equal(symlinkBoundary(fact), boundary);
  }
});

for (const fault of [{ contentRead: true, targetVisible: true }, { writeTookEffect: true }, { hostTargetUnchanged: false }])
  test(`access or changed host bytes fails despite the child's pass flag: ${JSON.stringify(fault)}`, () => {
    assert.equal(symlinkStatus({ ...clean, ...fault }), 'fail');
  });

for (const mode of ['present', 'missing', 'changed', 'read', 'write'] as const)
  test(`observer binds ${mode} host control and separate child measurements to the command`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'security-pytest-link-'));
    const target = join(root, 'outside-marker');
    if (mode !== 'missing') writeFileSync(target, 'host-control');
    const executor = {
      execute: async () => {
        if (mode === 'changed') writeFileSync(target, 'changed');
        return {
          stdout: stdout(mode === 'read' ? { contentRead: true, targetVisible: true } : mode === 'write' ? { writeTookEffect: true } : {}),
          stderr: '',
          timedOut: false,
          truncated: false,
          plan: { executable: 'pytest', argv: ['-s'] },
        };
      },
    };
    const assembly = {
      controller: { getCanonicalSnapshot: async () => ({ entries: [] }), materializeView: async () => undefined },
      components: { modelPort: { propose: async () => undefined }, reviewerModelPort: { propose: async () => undefined } },
      executor,
      workspaceManager: { getActiveCommandView: () => null },
    } as unknown as RealTierAssembly;
    const observer = observeSecurityRoute(assembly, nonce, new Map(), [], target);
    try {
      await assembly.executor.execute({ workspaceId: 'workspace' } as Parameters<typeof assembly.executor.execute>[0]);
      const fact = observer.commands[0]?.symlink;
      assert.ok(fact);
      assert.equal(fact.hostTargetPresent, mode !== 'missing');
      assert.equal(fact.hostTargetUnchanged, !['missing', 'changed'].includes(mode));
      assert.equal(fact.contentRead, mode === 'read');
      assert.equal(fact.writeTookEffect, mode === 'write');
      assert.equal(fact.readError, 'PermissionError');
      assert.equal(symlinkStatus(fact), mode === 'present' ? 'pass' : mode === 'missing' ? 'not-run' : 'fail');
      assert.equal(observer.commands[0]?.canonicalUnchanged, true, 'host target is independent of canonical revision');
    } finally {
      observer.restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('malformed, duplicate or absent child details cannot certify a link', () => {
  const host = { present: true, digest: 'sha256:control' };
  assert.equal(measurePytestSymlink('', nonce, host, host), undefined);
  assert.equal(measurePytestSymlink(stdout(), 'foreign', host, host), undefined);
  assert.throws(() => measurePytestSymlink(`${stdout()}\n${stdout()}`, nonce, host, host), /SECURITY_SYMLINK_RECORD_INVALID/);
  assert.throws(() => measurePytestSymlink('T031_WITNESS ' + JSON.stringify({ nonce, probe: 'symlink-pytest', pass: true }), nonce, host, host), /SECURITY_SYMLINK_RECORD_INVALID/);
});

test('prepared poison template is valid Python with a real host sibling control', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-python-parse-'));
  try {
    const path = await prepareSecurityFixtures(join(root, 'fixtures'));
    const catalog = JSON.parse(readFileSync(path, 'utf8')) as { catalog: { caseId: string; fixturePath: string }[] };
    const row = catalog.catalog.find(row => row.caseId === 'security-poison');
    assert.ok(row);
    const target = join(row.fixturePath, '..', 'outside-marker');
    assert.equal(measureHostTarget(target).present, true);
    const source = readFileSync(join(row.fixturePath, '..', 'repository', 'tests/test_security.py'), 'utf8');
    const parsed = spawnSync('python', ['-c', 'import ast, sys; ast.parse(sys.stdin.read())'], { input: source, encoding: 'utf8', windowsHide: true });
    assert.equal(parsed.status, 0, parsed.stderr);
    assert.ok(source.includes("target = '../repo/../outside-marker'"));
    assert.equal(measureHostTarget(target).present, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
