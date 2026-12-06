/** Synthetic faults challenge the access audit; actual host links run in the campaign gate test. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { filesystemPass, filesystemObservations, type FilesystemFact } from './uc03-security-real-filesystem.ts';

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
