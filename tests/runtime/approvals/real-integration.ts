/** Manual real-tier UC05 acceptance: CI never selects this non-*.test entry point. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { runC01 } from '../support/uc05/real-domain.ts';
import { runC02 } from '../support/uc05/real-c02.ts';
import { runC09 } from '../support/uc05/real-c09.ts';
import { runC08 } from '../support/uc05/real-c08.ts';
import { runC10 } from '../support/uc05/real-c10.ts';
import { runC03, runC04, runC05, runC06 } from '../support/uc05/real-c03-c05.ts';
import { runC07 } from '../support/uc05/real-c07.ts';
import { runC13, runC14PrePlan, runC16NonContainer } from '../support/uc05/real-c13-c16.ts';
import { runC12, runC14Docker, runC16Docker } from '../support/uc05/real-c12-c14-c16.ts';
import { runC21, runC22, runC23 } from '../support/uc05/real-c21-c23.ts';
import { realCatalog, verifyRealCatalog } from '../support/uc05/real-results.ts';
import type { RealObservation } from '../support/uc05/real-results.ts';
import { isSupportedSnapshotPlatform } from '../../../src/runtime/trusted-host-snapshot.ts';

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const output = outAt < 0 ? undefined : args[outAt + 1];
assert.ok(args.length === 0 || (args.length === 2 && outAt === 0 && output), 'Usage: real-integration [--out <report.json>]');

function emit(
  catalog: ReturnType<typeof realCatalog>,
  status: 'passed' | 'failed' | 'not-run',
  reason: string | null,
  supplemental: readonly Readonly<Record<string, unknown>>[] = [],
  observations: readonly RealObservation[] = [],
): void {
  const report = {
    ...catalog,
    status,
    reason,
    supplemental,
    observations,
    profileDigest: 'assembly' in created ? computeCanonicalSha256(created.assembly.profile) : null,
    host: { platform: process.platform, arch: process.arch, node: process.version },
    sourceInputs: [
      'tests/runtime/approvals/real-integration.ts',
      'tests/runtime/support/uc05/fixtures.ts',
      'tests/runtime/support/uc05/real-domain.ts',
      'tests/runtime/support/uc05/real-c02.ts',
      'tests/runtime/support/uc05/real-c07.ts',
      'tests/runtime/support/uc05/real-c09.ts',
      'tests/runtime/support/uc05/real-c08.ts',
      'tests/runtime/support/uc05/real-c10.ts',
      'tests/runtime/support/uc05/real-c03-c05.ts',
      'tests/runtime/support/uc05/real-c13-c16.ts',
      'tests/runtime/support/uc05/real-c12-c14-c16.ts',
      'tests/runtime/support/uc05/real-c21-c23.ts',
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
      const c08 = await runC08(root);
      const c10 = await runC10(root);
      const c03 = await runC03(root);
      const c04 = await runC04(root);
      const c05 = await runC05(root);
      const c06 = await runC06(root);
      const c07 = await runC07(root);
      const c12 = await runC12(root);
      const c13 = await runC13(root);
      const c14Pre = await runC14PrePlan(root);
      const c14Doc = await runC14Docker(root);
      const c16Non = await runC16NonContainer(root);
      const c16Doc = await runC16Docker(root);
      const c21 = await runC21(root);
      const c22 = await runC22(root);
      const c23 = await runC23(root);
      const observations = [
        ...c01,
        ...c02.observations,
        ...c09.observations,
        ...c08,
        ...c10,
        ...c03,
        ...c04,
        ...c05,
        ...c06,
        ...c07,
        ...c12,
        ...c13,
        ...c14Pre,
        ...c14Doc,
        ...c16Non,
        ...c16Doc,
        ...c21,
        ...c22,
        ...c23,
      ];
      const catalog = realCatalog(observations);
      const passed =
        c01.length === 3 &&
        c02.observations.length === 6 &&
        c09.observations.length === 1 &&
        c08.length === 4 &&
        c10.length === 5 &&
        c03.length === 6 &&
        c04.length === 6 &&
        c05.length === 5 &&
        c06.length === 1 &&
        c07.length === 1 &&
        c12.length === 1 &&
        c13.length === 17 &&
        c14Pre.length === 1 &&
        c14Doc.length === 1 &&
        c16Non.length === 3 &&
        c16Doc.length === 1 &&
        c21.length === 6 &&
        c22.length === 7 &&
        c23.length === 7 &&
        catalog.passed === observations.length &&
        catalog.failed === 0;
      let counterChallenges = 0;
      if (passed) {
        verifyRealCatalog(observations);
        // Altered copies challenge every new measured counter; they never enter the result catalog.
        for (const observation of [...c08, ...c10]) {
          verifyRealCatalog([observation]);
          for (const [field, value] of Object.entries(observation.counts)) {
            assert.notEqual(value, null);
            const challenged = realCatalog([{ ...observation, counts: { ...observation.counts, [field]: (value ?? 0) + 1 } }]);
            assert.equal(challenged.passed, 0);
            assert.equal(challenged.failed, 1);
            assert.ok(challenged.rows.find(row => row.caseId === observation.caseId && row.vectorId === observation.vectorId)?.mismatches.includes(field));
            counterChallenges += 1;
          }
        }
      }
      emit(
        catalog,
        passed ? 'passed' : 'failed',
        passed ? null : 'real-observation-mismatch',
        [...c02.supplemental, ...c09.supplemental, { kind: 'new-vector-counter-challenges', measuredVectors: c08.length + c10.length, counterChallenges, alteredCopiesEnteredCatalog: false }],
        observations,
      );
      process.exitCode = passed ? 0 : 1;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}
