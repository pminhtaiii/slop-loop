/** Matched C11 package-control fixtures: distinct identity issued at preparation, everything else matched. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { prepareC11ControlFixtures, prepareSecurityFixtures } from '../integration/uc03-security-real-fixtures.ts';

const NONCE = '0123456789abcdef0123456789abcdef';
const ADMITTED = { commandTimeoutMs: 1500, outputBytes: 32768, cpus: 1, memoryBytes: 268435456, processes: 64 };
const root = mkdtempSync(join(tmpdir(), 'c11-package-preparation-'));
after(() => rmSync(root, { recursive: true, force: true }));

interface Row {
  caseId: string;
  fixturePath: string;
  initialRepositoryDigest: string;
}
interface Task {
  taskId: string;
  repositoryId: string;
  initialRevisionDigest: string;
  requiredChecks: unknown[];
  limits: unknown;
}
const rows = (catalog: string) => (JSON.parse(readFileSync(catalog, 'utf8')) as { catalog: Row[] }).catalog;
const taskOf = (catalog: string, caseId: string): Task => {
  const row = rows(catalog).find(entry => entry.caseId === caseId);
  assert.ok(row, caseId);
  return (JSON.parse(readFileSync(row.fixturePath, 'utf8')) as { task: Task }).task;
};

test('a control catalog issues a distinct task and repository identity with matched content, checks and limits', async () => {
  const separation = await prepareSecurityFixtures(join(root, 'separation'), NONCE, ADMITTED);
  const control = await prepareC11ControlFixtures(join(root, 'absent-control'), NONCE, ADMITTED, 'absent-control');
  assert.deepEqual(
    rows(control).map(row => row.caseId),
    rows(separation).map(row => row.caseId),
  );
  for (const caseId of ['security-c11-first', 'security-c11-second']) {
    const base = taskOf(separation, caseId);
    const matched = taskOf(control, caseId);
    assert.notEqual(matched.taskId, base.taskId);
    assert.notEqual(matched.repositoryId, base.repositoryId);
    // The separation identity is unchanged without a control; the control token derives a new one.
    assert.equal(base.taskId, `t031-${caseId}-${sha256Text(NONCE).slice(0, 16)}`);
    assert.equal(matched.taskId, `t031-${caseId}-${sha256Text(`${NONCE}:absent-control`).slice(0, 16)}`);
    // Identical repository content (including the C11 probe and poison files), checks and admitted limits.
    assert.equal(matched.initialRevisionDigest, base.initialRevisionDigest);
    assert.deepEqual(matched.requiredChecks, base.requiredChecks);
    assert.deepEqual(matched.limits, base.limits);
  }
});

test('invalid control, nonce or limits are refused before any filesystem effect', async () => {
  for (const [destination, nonce, admitted, control, code] of [
    ['bad-control', NONCE, ADMITTED, '../escape', /C11_CONTROL_INVALID/u],
    ['empty-control', NONCE, ADMITTED, '', /C11_CONTROL_INVALID/u],
    ['bad-nonce', 'not-a-nonce', ADMITTED, 'absent-control', /C11_NONCE_INVALID/u],
    ['bad-limits', NONCE, { ...ADMITTED, cpus: 0 }, 'absent-control', /C11_LIMITS_INVALID/u],
  ] as const) {
    await assert.rejects(prepareC11ControlFixtures(join(root, destination), nonce, admitted, control), code);
    assert.equal(existsSync(join(root, destination)), false);
  }
});
