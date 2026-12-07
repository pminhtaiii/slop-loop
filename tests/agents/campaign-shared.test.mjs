import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadCredentials, validCredentialFiles, redact } from '../../scripts/agents/campaign-shared.mjs';

test('credential policy validates names and paths, trims file values and redacts exact secrets', t => {
  const root = mkdtempSync(join(tmpdir(), 'campaign-shared-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'key');
  writeFileSync(file, ' fake-needle \n');
  assert.equal(validCredentialFiles({ API_KEY: file }, true), true);
  for (const files of [null, [], { 'invalid-key': file }, { API_KEY: '' }, { API_KEY: 42 }]) {
    assert.equal(validCredentialFiles(files), false);
    assert.throws(() => loadCredentials(files), /invalid-credentials/);
  }
  assert.equal(validCredentialFiles({ API_KEY: 'relative' }), true);
  assert.equal(validCredentialFiles({ API_KEY: 'relative' }, true), false);
  const credentials = loadCredentials({ API_KEY: file });
  assert.deepEqual(credentials, { API_KEY: 'fake-needle' });
  assert.equal(redact('fake-needle / fake-needle', Object.values(credentials)), '[REDACTED] / [REDACTED]');
  assert.equal(redact(undefined, []), '');
  writeFileSync(file, ' \n');
  assert.throws(() => loadCredentials({ API_KEY: file }), /empty-credential/);
});
