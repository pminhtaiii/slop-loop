/** Manual T021/T022 acceptance. Runs every behavior twice before recording the C24 comparison. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createHostAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { compareCatalogRuns, type CatalogRun, type CatalogRunIdentity } from '../support/uc05/catalog-comparison.ts';
import { listUc05CaseFixtures } from '../support/uc05/fixtures.ts';
import { realCatalog, verifyRealCatalog, type RealObservation } from '../support/uc05/real-results.ts';
import { runC19Restart } from '../support/uc05/restart-c19.ts';
import { runControlRestartVectors } from '../support/uc05/restart-controls.ts';
import { runRemainingRestartVectors } from '../support/uc05/restart-remaining.ts';
import { createDomainRoot } from '../support/uc05/real-domain.ts';

const [flag, destination] = process.argv.slice(2);
assert.ok(flag === '--out' && destination && process.argv.length === 4, 'Usage: full-integration --out <report.json>');
const output = resolve(destination);
mkdirSync(dirname(output), { recursive: true });
const compiled = import.meta.url.endsWith('.js');

function git(...args: string[]): string {
  const result = spawnSync('git', args, { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, 'source identity lookup failed');
  return result.stdout.trim();
}

function sourceInputs() {
  const paths = git('ls-files', '--cached', '--others', '--exclude-standard', '--', 'src', 'tests/runtime/support/uc05', 'tests/runtime/approvals', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json');
  return [...new Set(paths.split(/\r?\n/u).filter(Boolean))].sort().map(path => ({ path, digest: computeCanonicalSha256(readFileSync(path).toString('base64')) }));
}

function observationsFromFile(path: string): readonly RealObservation[] {
  const input: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(Array.isArray(input), 'an observation list is required');
  // The scorer validates each observation's fields, registry identity, tier, counters and proof.
  const observations = input as RealObservation[];
  const scored = realCatalog(observations);
  assert.equal(scored.failed, 0);
  assert.equal(scored.passed, observations.length);
  return observations;
}

function linuxPath(path: string): string {
  const absolute = resolve(path).replaceAll('\\', '/');
  const drive = /^([A-Za-z]):\/(.*)$/u.exec(absolute);
  assert.ok(drive, 'WSL execution requires a local Windows drive path');
  return `/mnt/${drive[1]?.toLowerCase()}/${drive[2]}`;
}

async function terminalObservations(root: string, report: string): Promise<readonly RealObservation[]> {
  if (process.platform === 'linux') return runControlRestartVectors(root, true);
  assert.equal(process.platform, 'win32', 'terminal profile is unavailable on this host');
  const node = process.env['UC05_RESTART_LINUX_NODE'];
  assert.ok(node && node.startsWith('/'), 'UC05_RESTART_LINUX_NODE must name the Linux Node executable');
  const entry = fileURLToPath(new URL(compiled ? './restart-terminal.js' : './restart-terminal.ts', import.meta.url));
  const command = ['-d', process.env['UC05_RESTART_WSL_DISTRO'] ?? 'Ubuntu', '--exec', 'env', '-u', 'NODE_OPTIONS', node, linuxPath(entry), '--out', linuxPath(report)];
  const child = spawnSync('wsl.exe', command, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  writeFileSync(`${report}.log`, (child.stdout ?? '') + (child.stderr ?? ''));
  assert.equal(child.status, 0, 'Linux terminal acceptance failed; see retained log');
  return observationsFromFile(report);
}

const host = createHostAssembly();
assert.ok('assembly' in host, 'real execution profile is required');
const sources = sourceInputs();
const fixtures = listUc05CaseFixtures();
const identity: CatalogRunIdentity = {
  source: computeCanonicalSha256(sources),
  fixture: computeCanonicalSha256(fixtures.map(row => [row.caseId, row.fixtureVersion, row.fixtureDigest])),
  oracle: computeCanonicalSha256(fixtures.map(row => [row.caseId, row.oracle.version, row.oracle.digest])),
  profile: computeCanonicalSha256(host.assembly.profile),
  evidence: computeCanonicalSha256({ platform: process.platform, arch: process.arch, node: process.version, layout: compiled ? 'emitted' : 'source', tiers: ['real', 'restart'] }),
};
const runs: CatalogRun[] = [];
for (let index = 1; index <= 2; index++) {
  const prefix = `${output}.run-${index}`;
  const entry = fileURLToPath(new URL(compiled ? './real-integration.js' : './real-integration.ts', import.meta.url));
  const real = spawnSync(process.execPath, [entry, '--out', `${prefix}-real.json`], { encoding: 'utf8', windowsHide: true, timeout: 600_000 });
  writeFileSync(`${prefix}-real.log`, (real.stdout ?? '') + (real.stderr ?? ''));
  assert.equal(real.status, 0, 'real execution acceptance failed; see retained log');
  const realReport: unknown = JSON.parse(readFileSync(`${prefix}-real.json`, 'utf8'));
  assert.ok(realReport && typeof realReport === 'object' && 'observations' in realReport);
  assert.ok('profileDigest' in realReport && realReport.profileDigest === identity.profile, 'real run profile changed');
  writeFileSync(`${prefix}-observations.json`, JSON.stringify(realReport.observations));
  const actual = observationsFromFile(`${prefix}-observations.json`);
  assert.equal(actual.length, 82);
  const root = createDomainRoot(host.assembly, 'uc05-complete-');
  try {
    const controls = await runControlRestartVectors(join(root, 'controls'));
    const terminal = await terminalObservations(join(root, 'terminal'), `${prefix}-terminal.json`);
    const remaining = await runRemainingRestartVectors(join(root, 'remaining'));
    const c19 = await runC19Restart(join(root, 'c19'));
    const currentHost = createHostAssembly();
    assert.ok('assembly' in currentHost && computeCanonicalSha256(currentHost.assembly.profile) === identity.profile, 'restart run profile changed');
    runs.push({ runId: randomUUID(), identity, observations: [...actual, ...controls, ...terminal, ...remaining, ...c19] });
    writeFileSync(`${prefix}.json`, JSON.stringify(runs.at(-1), null, 2) + '\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
assert.deepEqual(sourceInputs(), sources, 'source changed during acceptance');
const [first, second] = runs;
assert.ok(first && second);
const comparison = compareCatalogRuns(first, second);
const catalogs = runs.map(run => realCatalog([...run.observations, comparison]));
for (const [index, catalog] of catalogs.entries()) {
  assert.equal(catalog.passed, 104);
  assert.equal(catalog.fullAcceptance, true);
  const run = runs[index];
  assert.ok(run);
  verifyRealCatalog([...run.observations, comparison]);
}
writeFileSync(
  output,
  JSON.stringify({ schema: 'uc05-complete-acceptance/1', revision: git('rev-parse', 'HEAD'), identity, sourceInputs: sources, runs, comparison, catalogs, fullAcceptance: true }, null, 2) + '\n',
);
console.log(JSON.stringify({ passedPerRun: catalogs.map(catalog => catalog.passed), fullAcceptance: true, output }));
