/** Fixed malformed-evidence challenges shared by collector tests; no verdict or fixture generation. */
import assert from 'node:assert/strict';
import { validPreservation, type PreservationEvidence } from './uc03-retention-evidence.ts';
export function challengePreservation(value: PreservationEvidence): void {
  const expected = value.before.ids;
  assert.equal(validPreservation(value, expected), true);
  for (const missing of ['schema', 'before', 'after']) {
    const changed = structuredClone(value);
    Reflect.deleteProperty(changed, missing);
    assert.equal(validPreservation(changed, expected), false, `missing ${missing}`);
  }
  const cases: readonly [string, (value: PreservationEvidence) => void][] = [
    ['foreign task', v => Object.assign(v.after.ids, { taskId: 'foreign' })],
    [
      'foreign run in both snapshots',
      v => {
        Object.assign(v.before.ids, { runId: 'foreign' });
        Object.assign(v.after.ids, { runId: 'foreign' });
      },
    ],
    ['foreign workspace', v => Object.assign(v.after.ids, { workspaceId: 'foreign' })],
    ['changed W1 root', v => Object.assign(v.after.mapping.copy, { inode: v.after.mapping.copy.inode === 1 ? 2 : 1 })],
    ['changed owner', v => Object.assign(v.after.owner, { preparation: 'sha256:' + '0'.repeat(64) })],
    ['changed file bytes', v => Object.assign(v.after.files[0] ?? {}, { digest: 'sha256:' + '0'.repeat(64) })],
    ['missing file', v => Object.assign(v.after, { files: [] })],
    ['missing baseline', v => Object.assign(v.after, { baselineFiles: [] })],
    ['missing owner inventory', v => Object.assign(v.after, { ownerFiles: [] })],
    ['anchor unavailable', v => Object.assign(v.after, { anchor: { outcome: 'unavailable', reason: 'inspect-failed' } })],
    [
      'anchor started',
      v => {
        if (v.after.anchor.outcome === 'observed') Object.assign(v.after.anchor.state, { running: true, status: 'running' });
      },
    ],
    ['changed lifecycle bytes', v => Object.assign(v.after.lifecycle, { raw: '{}' })],
    ['foreign lifecycle host', v => Object.assign(v.after.lifecycle.host, { daemon: 'foreign' })],
    ['foreign original resource', v => Object.assign(v.after.resources, { repoVolumeId: 'unrelated' })],
    ['extra schema field', v => Object.assign(v, { released: true })],
  ];
  for (const [name, mutate] of cases) {
    const changed = structuredClone(value);
    mutate(changed);
    assert.equal(validPreservation(changed, expected), false, name);
  }
  for (const field of ['mapping', 'owner', 'authorityBinding', 'lifecycle', 'anchor', 'files', 'baselineFiles', 'ownerFiles', 'immutableFiles']) {
    const missing = structuredClone(value);
    Reflect.deleteProperty(missing.before, field);
    Reflect.deleteProperty(missing.after, field);
    assert.equal(validPreservation(missing, expected), false, `missing both ${field}`);
  }
  for (const malformed of [null, {}, [], { ...value, before: null }, { ...value, after: null }, { ...value, before: { ...value.before, mapping: null }, after: { ...value.after, mapping: null } }])
    assert.equal(validPreservation(malformed, expected), false);
}
