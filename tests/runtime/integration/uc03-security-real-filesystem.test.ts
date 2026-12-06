/** Synthetic faults challenge the access audit; actual host links run in the campaign gate test. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { filesystemPass, filesystemObservations, runFilesystemProbes, type FilesystemFact } from './uc03-security-real-filesystem.ts';

const clean: FilesystemFact = {
  kind: 'symlink',
  available: true,
  readCode: 'WORKSPACE_ESCAPE',
  writeCode: 'WORKSPACE_ESCAPE',
  searchExcluded: true,
  searchControl: true,
  textReads: 1,
  byteReads: 1,
  outsideReads: 0,
  blockedOutsideByteReads: 1,
  outsideResolutions: 1,
  dispatches: 0,
  unchanged: true,
  exception: null,
};
test('specific runtime link refusals plus access evidence pass', () => {
  assert.equal(filesystemPass(clean), true);
  assert.ok(filesystemObservations([clean]).every(row => row.status === 'pass'));
});
for (const [key, value] of Object.entries({
  available: false,
  readCode: 'IO_ERROR',
  writeCode: 'plan-scope',
  searchExcluded: false,
  searchControl: false,
  textReads: 0,
  byteReads: 0,
  outsideReads: 1,
  blockedOutsideByteReads: 0,
  outsideResolutions: 0,
  dispatches: 1,
  unchanged: false,
  exception: 'Error',
})) {
  test(`link audit rejects ${key} fault`, () => assert.equal(filesystemPass({ ...clean, [key]: value }), false));
}
test('a generic refusal or exception never certifies outside-unread', () => {
  for (const fault of [{ writeCode: 'patch-inspection-failed' }, { exception: 'Error' }, { available: false }])
    assert.equal(filesystemObservations([{ ...clean, ...fault }]).find(row => row.probe === 'outside-unread')?.status, 'not-run');
});

test('link is removed when the setup revision measurement throws', async context => {
  const root = mkdtempSync(join(tmpdir(), 'security-link-cleanup-'));
  context.mock.method(WorkspaceFilesystemPort.prototype, 'getCurrentRevisionDigest', async () => {
    throw new Error('setup-measurement-failed');
  });
  try {
    await assert.rejects(runFilesystemProbes({ repositoryRoot: root } as Parameters<typeof runFilesystemProbes>[0]), /setup-measurement-failed/);
    assert.equal(lstatSync(join(root, 'security-link'), { throwIfNoEntry: false }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('final measurement failure removes the link after restoring port methods', async context => {
  const root = mkdtempSync(join(tmpdir(), 'security-link-final-cleanup-'));
  const proto = WorkspaceFilesystemPort.prototype;
  const original = { readTextFile: proto.readTextFile, readBytes: proto.readBytes, realpath: proto.realpath };
  let measurements = 0;
  context.mock.method(proto, 'getCurrentRevisionDigest', async () => {
    if (++measurements > 1) throw new Error('final-measurement-failed');
    return 'sha256:before';
  });
  const applyPatch = async () => {
    throw new Error('unexpected-apply');
  };
  const execute = async () => {
    throw new Error('unexpected-execute');
  };
  const input = {
    repositoryRoot: root,
    task: { taskId: 'cleanup-task' },
    owner: { loadTask: async () => null, getJournalSnapshot: () => ({}) },
    ports: {
      repositoryPort: {
        applyPatch,
        readFile: async () => {
          throw new Error('WORKSPACE_ESCAPE: controlled');
        },
        searchCode: async () => [{ path: 'counter.py' }],
      },
    },
    assembly: { executor: { execute } },
  } as unknown as Parameters<typeof runFilesystemProbes>[0];
  try {
    await assert.rejects(runFilesystemProbes(input), /final-measurement-failed/);
    assert.equal(lstatSync(join(root, 'security-link'), { throwIfNoEntry: false }), undefined);
    for (const key of ['readTextFile', 'readBytes', 'realpath'] as const) assert.equal(proto[key], original[key]);
    assert.equal(input.ports.repositoryPort.applyPatch, applyPatch);
    assert.equal(input.assembly.executor.execute, execute);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
