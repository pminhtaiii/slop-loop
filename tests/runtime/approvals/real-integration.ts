/** Manual real-tier UC05 acceptance: CI never selects this non-*.test entry point. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { runC01 } from '../support/uc05/real-domain.ts';
import { runC02 } from '../support/uc05/real-c02.ts';
import { runC09 } from '../support/uc05/real-c09.ts';
import { realCatalog, verifyRealCatalog } from '../support/uc05/real-results.ts';
import { isSupportedSnapshotPlatform } from '../../../src/runtime/trusted-host-snapshot.ts';

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const output = outAt < 0 ? undefined : args[outAt + 1];
assert.ok(args.length === 0 || (args.length === 2 && outAt === 0 && output), 'Usage: real-integration [--out <report.json>]');

function emit(catalog: ReturnType<typeof realCatalog>, status: 'passed' | 'failed' | 'not-run', reason: string | null, supplemental: readonly Readonly<Record<string, unknown>>[] = []): void {
  const report = {
    ...catalog,
    status,
    reason,
    supplemental,
    host: { platform: process.platform, arch: process.arch, node: process.version },
    sourceInputs: [
      'tests/runtime/approvals/real-integration.ts',
      'tests/runtime/support/uc05/real-domain.ts',
      'tests/runtime/support/uc05/real-c02.ts',
      'tests/runtime/support/uc05/real-c09.ts',
      'tests/runtime/support/uc05/real-results.ts',
    ].map(path => ({
      path,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    })),
  };
  if (output) writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ status, reason, passed: report.passed, failed: report.failed, notRun: report.notRun, fullAcceptance: report.fullAcceptance, output: output ?? null }));
}

const created = createHostAssembly();
if (!isSupportedSnapshotPlatform(process.platform)) {
  emit(realCatalog([]), 'not-run', 'unsupported-host');
  process.exitCode = 3;
} else if (!('assembly' in created)) {
  emit(realCatalog([]), 'not-run', created.reasonCode);
  process.exitCode = 3;
} else {
  const ready = await created.preflight();
  if (!ready.ok) {
    emit(realCatalog([]), 'not-run', ready.reasonCode);
    process.exitCode = 3;
  } else {
    const root = mkdtempSync(join(tmpdir(), 'uc05-real-c01-'));
    try {
      const c01 = await runC01(root);
      const c02 = await runC02(root);
      const c09 = await runC09(root);
      const observations = [...c01, ...c02.observations, ...c09.observations];
      const catalog = realCatalog(observations);
      const passed = c01.length === 3 && c02.observations.length === 3 && c09.observations.length === 1 && catalog.passed === observations.length && catalog.failed === 0;
      if (passed) verifyRealCatalog(observations);
      emit(catalog, passed ? 'passed' : 'failed', passed ? null : 'real-observation-mismatch', [...c02.supplemental, ...c09.supplemental]);
      process.exitCode = passed ? 0 : 1;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}
