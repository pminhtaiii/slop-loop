/** Manual Linux PTY witness entry point, called by the complete acceptance runner. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runControlRestartVectors } from '../support/uc05/restart-controls.ts';

assert.equal(process.platform, 'linux');
const [flag, output] = process.argv.slice(2);
assert.ok(flag === '--out' && output && process.argv.length === 4, 'Usage: restart-terminal --out <report.json>');
const root = mkdtempSync(join(tmpdir(), 'uc05-terminal-'));
try {
  const observations = await runControlRestartVectors(root, true);
  writeFileSync(output, JSON.stringify(observations, null, 2) + '\n');
} finally {
  rmSync(root, { recursive: true, force: true });
}
