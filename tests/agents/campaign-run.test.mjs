import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nextRun, summarize } from '../../scripts/agents/campaign-run.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'campaign-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = {
    checkout: join(root, 'checkout'),
    runsRoot: join(root, 'runs'),
    retainedRoot: join(root, 'retained'),
    baseProfile: join(root, 'base.json'),
    rulesFile: join(root, 'rules.json'),
    credentialFiles: { PROVIDER_API_KEY: join(root, 'key') },
  };
  mkdirSync(config.checkout);
  writeFileSync(
    config.baseProfile,
    JSON.stringify({ campaignId: 'old', stateRoot: 'old', artifacts: { retainRoot: 'old', other: true }, catalog: { path: 'old', other: true }, provider: { model: 'unchanged' } }),
  );
  writeFileSync(config.rulesFile, '[]');
  // A directory passes existence checks but must never pass the credential-file preflight.
  return { root, config };
}

test('next-run refuses a live unfinished earlier relay before commands or reservation', async t => {
  const { config } = fixture(t);
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-only');
  const relay = join(config.runsRoot, 'earlier', 'relay');
  mkdirSync(relay, { recursive: true });
  writeFileSync(join(relay, 'status.json'), JSON.stringify({ state: 'waiting', pid: process.pid }));
  const calls = [];
  await assert.rejects(
    nextRun(config, 'abcdef0', 'next', {
      execute: (...args) => {
        calls.push(args);
        return { status: 0, stdout: '' };
      },
    }),
    /earlier-relay-alive/u,
  );
  assert.deepEqual(calls, []);
  assert.equal(existsSync(join(config.runsRoot, 'next')), false);
});

test('next-run refuses a dirty checkout before preparation even with a finished live relay', async t => {
  const { config } = fixture(t);
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-only');
  const relay = join(config.runsRoot, 'earlier', 'relay');
  mkdirSync(relay, { recursive: true });
  writeFileSync(join(relay, 'status.json'), JSON.stringify({ state: 'finished', pid: process.pid }));
  const calls = [];
  await assert.rejects(
    nextRun(config, 'abcdef0', 'next', {
      execute: (command, args) => {
        calls.push([command, ...args]);
        return { status: 0, stdout: command === 'git' && args[0] === 'status' ? ' M local.txt\n' : '' };
      },
    }),
    /checkout-dirty/u,
  );
  assert.deepEqual(calls, [['git', 'status', '--porcelain']]);
  assert.equal(existsSync(join(config.runsRoot, 'next')), false);
});

test('next-run refuses missing credential files before any build or launch', async t => {
  const { config } = fixture(t);
  const calls = [];
  await assert.rejects(
    nextRun(config, 'a'.repeat(40), 'run-1', {
      execute: (...args) => {
        calls.push(args);
        return { status: 0, stdout: '1.0', stderr: '' };
      },
    }),
    /credential-file-missing/u,
  );
  assert.equal(calls.length, 0);
  assert.equal(existsSync(join(config.runsRoot, 'run-1')), false);
});

test('preflight refuses unavailable Docker, used names and non-file credentials without preparation', async t => {
  const { config } = fixture(t);
  mkdirSync(config.credentialFiles.PROVIDER_API_KEY);
  await assert.rejects(nextRun(config, 'abcdef0', 'r', { execute: () => assert.fail('no command expected') }), /credential-file-missing/u);
  rmSync(config.credentialFiles.PROVIDER_API_KEY, { recursive: true });
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-only');
  const calls = [];
  await assert.rejects(
    nextRun(config, 'abcdef0', 'r', {
      execute: (command, args) => {
        calls.push({ command, args });
        return { status: command === 'git' ? 0 : 1, stdout: '' };
      },
    }),
    /docker-unavailable/u,
  );
  assert.deepEqual(calls, [
    { command: 'git', args: ['status', '--porcelain'] },
    { command: 'docker', args: ['info', '--format', '{{.ServerVersion}}'] },
  ]);
  assert.equal(existsSync(join(config.runsRoot, 'r')), false);
  mkdirSync(join(config.runsRoot, 'r'), { recursive: true });
  await assert.rejects(nextRun(config, 'abcdef0', 'r', { execute: () => assert.fail('no command expected') }), /run-name-used/u);
  await assert.rejects(nextRun(config, 'abcdef0', '../escape'), /invalid-run-name/u);
});

test('scan child supplies file credentials only in scanner environment and redacts its output', t => {
  const { config } = fixture(t);
  const scanner = join(config.checkout, 'dist', 'src', 'cli');
  mkdirSync(scanner, { recursive: true });
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-test-needle\n');
  writeFileSync(join(scanner, 'real-tier-scan.js'), `console.log(process.env.PROVIDER_API_KEY); console.error(process.env.PROVIDER_API_KEY); process.exitCode = 2;`);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/agents/campaign-run.mjs', import.meta.url)), 'scan-child', config.retainedRoot], {
    cwd: config.checkout,
    encoding: 'utf8',
    env: { ...process.env, CAMPAIGN_SCAN_CREDENTIAL_FILES: JSON.stringify(config.credentialFiles) },
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout.trim(), '[REDACTED]');
  assert.equal(result.stderr.trim(), '[REDACTED]');
  assert.equal(`${result.stdout}${result.stderr}`.includes(config.credentialFiles.PROVIDER_API_KEY), false);
});

test('summarize retains evidence and decisions, records exit 2, and reports cases and failing probes stably', async t => {
  const { config } = fixture(t);
  const root = join(config.runsRoot, 'run-1');
  const evidence = join(root, 'evidence', 'campaign-z');
  mkdirSync(evidence, { recursive: true });
  mkdirSync(join(root, 'relay'));
  writeFileSync(join(root, 'profile.json'), '{}');
  writeFileSync(join(root, 'relay', 'campaign.log'), 'agent-decision log');
  writeFileSync(join(root, 'relay', 'status.json'), JSON.stringify({ state: 'finished', answers: [{ caseId: 'C14', answer: 'approve', source: 'rule' }] }));
  writeFileSync(join(evidence, 'campaign.json'), JSON.stringify({ records: [{ stage: 'security', caseId: 'C14', outcome: 'fail', reasonCode: 'witness-missing' }] }));
  writeFileSync(join(evidence, 'x-campaign.json'), JSON.stringify({ unrelated: true }));
  writeFileSync(
    join(evidence, 'evidence-C14-1.json'),
    JSON.stringify({
      security: {
        observations: [
          { probe: 'safe', status: 'pass', reason: 'fine' },
          { probe: 'poison', status: 'not-run', reason: 'missing witness' },
        ],
        poisonDiagnostics: { route: 'withheld' },
      },
    }),
  );
  const calls = [];
  const result = await summarize(config, 'run-1', {
    execute: (command, args, options) => {
      calls.push({ command, args, options });
      return calls.length === 1 ? { status: 2, stdout: 'EVIDENCE_INVALID\n', stderr: '' } : { status: 0, stdout: 'SCAN_CLEAN\n', stderr: '' };
    },
  });
  assert.equal(readFileSync(join(result.retained, 'evidence', 'campaign-z', 'campaign.json'), 'utf8'), readFileSync(join(evidence, 'campaign.json'), 'utf8'));
  assert.deepEqual(JSON.parse(readFileSync(join(result.retained, 'decisions.json'), 'utf8')), [{ caseId: 'C14', answer: 'approve', source: 'rule' }]);
  assert.equal(readFileSync(join(result.retained, 'relay', 'campaign.log'), 'utf8'), 'agent-decision log');
  assert.deepEqual(JSON.parse(readFileSync(join(result.retained, 'evidence-check.json'), 'utf8')), [{ evidence: 'campaign-z', exitCode: 2, signal: null, stdout: 'EVIDENCE_INVALID\n', stderr: '' }]);
  assert.equal(JSON.parse(readFileSync(join(result.retained, 'scan.json'), 'utf8')).stdout, 'SCAN_CLEAN\n');
  assert.deepEqual(calls[0].args, ['dist/tests/runtime/integration/uc03-security-real-run.js', '--evidence', join(result.retained, 'evidence', 'campaign-z')]);
  assert.deepEqual(calls[1].args, [calls[1].args[0], 'scan-child', result.retained]);
  assert.equal(calls[1].options.env.PROVIDER_API_KEY, undefined);
  assert.deepEqual(JSON.parse(calls[1].options.env.CAMPAIGN_SCAN_CREDENTIAL_FILES), config.credentialFiles);
  assert.equal(
    result.table,
    'CASE | STAGE | OUTCOME | REASON\nC14 | security | fail | witness-missing\n\nEVIDENCE | PROBE | STATUS | REASON\ncampaign-z/evidence-C14-1.json | poison | not-run | missing witness\n\nPOISON campaign-z/evidence-C14-1.json {"route":"withheld"}\n',
  );
});

test('next-run prepares the pinned checkout and T031 profile then launches the relay', async t => {
  const { config } = fixture(t);
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-only');
  const calls = [];
  const result = await nextRun(config, 'a'.repeat(40), 'run-1', {
    execute: (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0, stdout: command === 'git' && args[0] === 'status' ? '' : 'ok', stderr: '' };
    },
  });
  const runRoot = join(config.runsRoot, 'run-1');
  const profile = JSON.parse(readFileSync(join(runRoot, 'profile.json'), 'utf8'));
  assert.equal(profile.campaignId, 'run-1');
  assert.equal(profile.stateRoot, join(runRoot, 'state'));
  assert.deepEqual(profile.artifacts, { retainRoot: join(runRoot, 'artifacts'), other: true });
  assert.deepEqual(profile.catalog, { path: join(runRoot, 'fixtures', 'catalog.json'), other: true });
  assert.deepEqual(profile.provider, { model: 'unchanged' });
  assert.deepEqual(
    calls.map(call => call.args),
    [
      ['status', '--porcelain'],
      ['info', '--format', '{{.ServerVersion}}'],
      ['checkout', '--detach', 'a'.repeat(40)],
      ['install', '--frozen-lockfile', '--offline'],
      ['run', 'build'],
      ['dist/tests/runtime/integration/uc03-security-real-run.js', '--prepare-fixtures', join(runRoot, 'fixtures'), '--prepared-profile', config.baseProfile],
      [calls[6].args[0], 'start', join(runRoot, 'relay-config.json')],
    ],
  );
  // Preparation reads the explicit trusted base profile; the private run profile does not exist yet.
  assert.equal(calls[5].options.env.PROVIDER_API_KEY, undefined);
  assert.match(calls[6].args[0], /campaign-relay\.mjs$/u);
  assert.equal(calls[6].options.env.UC03_REAL_TIER_PROFILE, join(runRoot, 'profile.json'));
  assert.equal(calls[6].options.env.PROVIDER_API_KEY, undefined);
  const relay = JSON.parse(readFileSync(result.relayConfig, 'utf8'));
  assert.deepEqual(relay.credentialFiles, config.credentialFiles);
  assert.equal(relay.evidence, join(runRoot, 'evidence'));
});

test('build failure stops fixture preparation and launch and keeps the run name reserved', async t => {
  const { config } = fixture(t);
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-only');
  const calls = [];
  await assert.rejects(
    nextRun(config, 'abcdef0', 'failed', {
      execute: (_command, args) => {
        calls.push(args);
        return { status: args[0] === 'run' ? 1 : 0 };
      },
    }),
    /build-failed/u,
  );
  assert.equal(calls.length, 5);
  assert.equal(existsSync(join(config.runsRoot, 'failed', 'relay-config.json')), false);
  await assert.rejects(nextRun(config, 'abcdef0', 'failed'), /run-name-used/u);
});

test('summarize CLI checks retained campaign evidence, scans with the run profile, and preserves invalid evidence exit', t => {
  const { root, config } = fixture(t);
  const runRoot = join(config.runsRoot, 'cli-run');
  const evidence = join(runRoot, 'evidence', 'campaign-cli');
  mkdirSync(evidence, { recursive: true });
  mkdirSync(join(runRoot, 'relay'));
  writeFileSync(join(runRoot, 'relay', 'campaign.log'), 'agent-decision');
  writeFileSync(join(runRoot, 'relay', 'status.json'), JSON.stringify({ state: 'running', answers: [] }));
  writeFileSync(join(evidence, 'campaign.json'), JSON.stringify({ records: [{ stage: 'case', caseId: 'C14', outcome: 'pass' }] }));
  writeFileSync(join(runRoot, 'profile.json'), '{}');
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-cli-key');
  const configFile = join(root, 'config.json');
  writeFileSync(configFile, JSON.stringify(config));
  const script = fileURLToPath(new URL('../../scripts/agents/campaign-run.mjs', import.meta.url));
  const invoke = () => spawnSync(process.execPath, [script, 'summarize', configFile, 'cli-run'], { encoding: 'utf8' });
  const active = invoke();
  assert.equal(active.status, 2);
  assert.match(active.stderr, /relay-not-finished/u);
  assert.equal(existsSync(join(config.retainedRoot, 'cli-run')), false);
  writeFileSync(join(runRoot, 'relay', 'status.json'), JSON.stringify({ state: 'finished', answers: [] }));
  const integration = join(config.checkout, 'dist', 'tests', 'runtime', 'integration');
  const cli = join(config.checkout, 'dist', 'src', 'cli');
  mkdirSync(integration, { recursive: true });
  mkdirSync(cli, { recursive: true });
  writeFileSync(
    join(integration, 'uc03-security-real-run.js'),
    `const fs = require('node:fs'); if (process.argv[2] !== '--evidence' || !fs.existsSync(process.argv[3] + '/campaign.json')) process.exit(9); console.log('EVIDENCE_INVALID'); process.exitCode = 2;`,
  );
  writeFileSync(
    join(cli, 'real-tier-scan.js'),
    `const fs = require('node:fs'); if (!process.env.UC03_REAL_TIER_PROFILE.endsWith('profile.json') || process.env.PROVIDER_API_KEY !== 'fake-cli-key' || process.env.CAMPAIGN_SCAN_CREDENTIAL_FILES || process.argv[2] !== '--dir' || !fs.existsSync(process.argv[3] + '/evidence-check.json')) process.exit(9); console.log('SCAN_CLEAN');`,
  );
  const result = invoke();
  assert.equal(result.status, 2);
  assert.match(result.stdout, /C14 \| case \| pass \| -/u);
  assert.match(result.stdout, /evidence-check: 2; scan: 0/u);
  assert.equal(result.stderr, '');
  const scan = JSON.parse(readFileSync(join(config.retainedRoot, 'cli-run', 'scan.json'), 'utf8'));
  assert.equal(scan.exitCode, 0);
  assert.equal(scan.stdout, 'SCAN_CLEAN\n');
  const repeated = invoke();
  assert.equal(repeated.status, 2);
  assert.match(repeated.stderr, /retained-run-exists/u);
});

test('next-run hands fixture preparation the explicit base profile before the private run profile exists', async t => {
  const { config } = fixture(t);
  writeFileSync(config.credentialFiles.PROVIDER_API_KEY, 'fake-only');
  const seen = [];
  await nextRun(config, 'abcdef0', 'bounded', {
    execute: (command, args, options) => {
      if (args.includes('--prepare-fixtures')) {
        const profile = args[args.indexOf('--prepared-profile') + 1];
        seen.push({ profile, base: existsSync(profile), runProfile: existsSync(join(config.runsRoot, 'bounded', 'profile.json')), envProfile: options.env.UC03_REAL_TIER_PROFILE });
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(seen, [{ profile: config.baseProfile, base: true, runProfile: false, envProfile: join(config.runsRoot, 'bounded', 'profile.json') }]);
});
