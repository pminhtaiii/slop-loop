// Campaign preparation and retained evidence reporting; campaign execution belongs to the relay.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './agent-store.mjs';
import { campaignEntry as entry, object, validCredentialFiles, loadCredentials, redact } from './campaign-shared.mjs';

const self = fileURLToPath(import.meta.url);
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });

function execute(command, args, options) {
  // pnpm's Windows shim requires cmd; these arguments are fixed, never caller input.
  if (process.platform === 'win32' && command === 'pnpm') return spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `pnpm ${args.join(' ')}`], options);
  return spawnSync(command, args, options);
}

function paths(config, name) {
  if (!object(config)) throw new Error('invalid-config');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/u.test(name)) throw new Error('invalid-run-name');
  for (const key of ['checkout', 'runsRoot', 'retainedRoot', 'baseProfile', 'rulesFile']) {
    if (typeof config[key] !== 'string' || !isAbsolute(config[key])) throw new Error('invalid-config');
  }
  if (!validCredentialFiles(config.credentialFiles, true)) throw new Error('invalid-credentials');
  const root = join(config.runsRoot, name);
  return {
    root,
    profile: join(root, 'profile.json'),
    evidence: join(root, 'evidence'),
    relayDir: join(root, 'relay'),
    retained: join(config.retainedRoot, name),
    relayConfig: join(root, 'relay-config.json'),
  };
}

function environment(config, profile) {
  const env = { ...process.env, UC03_REAL_TIER_PROFILE: profile };
  for (const key of Object.keys(config.credentialFiles)) delete env[key];
  return env;
}

function checked(run, reason, command, args, options) {
  const result = run(command, args, options);
  if (result.error || result.status !== 0) throw new Error(reason);
  return result;
}

function liveRelay(status) {
  if (status.state === 'finished' || !Number.isSafeInteger(status.pid) || status.pid < 1) return false;
  try {
    process.kill(status.pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

/** Preflight before effects, reserve an unused run directory, prepare T031 inputs, then start ticket 01's relay. */
export async function nextRun(config, commit, name, { execute: run = execute } = {}) {
  const p = paths(config, name);
  if (!/^[a-fA-F0-9]{7,40}$/u.test(commit)) throw new Error('invalid-commit');
  if (existsSync(p.root) || existsSync(p.retained)) throw new Error('run-name-used');
  if (existsSync(config.runsRoot)) {
    for (const run of readdirSync(config.runsRoot, { withFileTypes: true })) {
      if (!run.isDirectory()) continue;
      const statusFile = join(config.runsRoot, run.name, 'relay', 'status.json');
      if (existsSync(statusFile) && liveRelay(json(statusFile))) throw new Error('earlier-relay-alive');
    }
  }
  for (const path of Object.values(config.credentialFiles)) {
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('credential-file-missing');
  }
  if (!statSync(config.checkout, { throwIfNoEntry: false })?.isDirectory()) throw new Error('checkout-missing');
  if (!statSync(config.rulesFile, { throwIfNoEntry: false })?.isFile()) throw new Error('rules-file-missing');
  if (!statSync(config.baseProfile, { throwIfNoEntry: false })?.isFile()) throw new Error('base-profile-missing');
  let profile;
  try {
    profile = await readJson(config.baseProfile);
  } catch {
    throw new Error('invalid-base-profile');
  }
  if (!object(profile) || !object(profile.artifacts) || !object(profile.catalog)) throw new Error('invalid-base-profile');
  const options = { cwd: config.checkout, env: environment(config, p.profile), encoding: 'utf8', windowsHide: true };
  if (checked(run, 'checkout-status-failed', 'git', ['status', '--porcelain'], options).stdout?.trim()) throw new Error('checkout-dirty');
  checked(run, 'docker-unavailable', 'docker', ['info', '--format', '{{.ServerVersion}}'], options);
  mkdirSync(config.runsRoot, { recursive: true });
  mkdirSync(p.root);
  checked(run, 'checkout-failed', 'git', ['checkout', '--detach', commit], options);
  checked(run, 'install-failed', 'pnpm', ['install', '--frozen-lockfile', '--offline'], options);
  checked(run, 'build-failed', 'pnpm', ['run', 'build'], options);
  // The private run profile does not exist yet; preparation receives the trusted base profile explicitly.
  checked(run, 'fixtures-failed', process.execPath, [entry, '--prepare-fixtures', join(p.root, 'fixtures'), '--prepared-profile', config.baseProfile], options);
  profile.campaignId = name;
  profile.stateRoot = join(p.root, 'state');
  profile.artifacts.retainRoot = join(p.root, 'artifacts');
  profile.catalog.path = join(p.root, 'fixtures', 'catalog.json');
  save(p.profile, profile);
  save(p.relayConfig, { checkout: config.checkout, evidence: p.evidence, relayDir: p.relayDir, rulesFile: config.rulesFile, credentialFiles: config.credentialFiles });
  checked(run, 'relay-launch-failed', process.execPath, [join(dirname(self), 'campaign-relay.mjs'), 'start', p.relayConfig], options);
  return p;
}

function files(root) {
  return readdirSync(root, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap(item => {
      const path = join(root, item.name);
      if (item.isSymbolicLink()) throw new Error('evidence-symlink');
      return item.isDirectory() ? files(path) : [path];
    });
}

const cell = value =>
  String(value ?? '-')
    .replaceAll('|', '\\|')
    .replace(/[\r\n\t]/gu, ' ');
const row = values => values.map(cell).join(' | ');
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (object(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, stable(value[key])]),
    );
  return value;
}

function table(evidence, evidenceFiles) {
  const cases = [],
    probes = [],
    poison = [];
  for (const path of evidenceFiles) {
    const label = relative(evidence, path).replaceAll('\\', '/');
    if (basename(path) === 'campaign.json') {
      const campaign = json(path);
      if (!Array.isArray(campaign.records)) throw new Error('invalid-campaign-records');
      for (const record of campaign.records) cases.push(row([record.caseId, record.stage, record.outcome, record.reasonCode]));
    } else if (/^evidence-.+\.json$/u.test(relative(dirname(path), path))) {
      const security = json(path).security;
      for (const observation of security?.observations ?? []) {
        if (observation.status !== 'pass') probes.push(row([label, observation.probe, observation.status, observation.reason]));
      }
      if (security?.poisonDiagnostics !== undefined) poison.push(`POISON ${cell(label)} ${JSON.stringify(stable(security.poisonDiagnostics))}`);
    }
  }
  return ['CASE | STAGE | OUTCOME | REASON', ...cases.sort(), '', 'EVIDENCE | PROBE | STATUS | REASON', ...probes.sort(), '', ...poison.sort(), ''].join('\n');
}

function receipt(result) {
  return { exitCode: result.status ?? null, signal: result.signal ?? null, stdout: result.stdout ?? '', stderr: result.stderr ?? '', ...(result.error ? { error: 'command-start-failed' } : {}) };
}

/** Retain a finished relay's evidence once. Nonzero evidence/scan results are receipts, never acceptance claims. */
export async function summarize(config, name, { execute: run = execute } = {}) {
  const p = paths(config, name);
  if (existsSync(p.retained)) throw new Error('retained-run-exists');
  const status = await readJson(join(p.relayDir, 'status.json'));
  if (status.state !== 'finished') throw new Error('relay-not-finished');
  const evidenceFiles = files(p.evidence);
  const campaigns = evidenceFiles.filter(path => basename(path) === 'campaign.json');
  if (campaigns.length === 0) throw new Error('campaign-evidence-missing');
  // Reject links before recursively copying, so retained evidence stays self-contained.
  files(p.relayDir);
  mkdirSync(config.retainedRoot, { recursive: true });
  mkdirSync(p.retained, { mode: 0o700 });
  cpSync(p.evidence, join(p.retained, 'evidence'), { recursive: true });
  cpSync(p.relayDir, join(p.retained, 'relay'), { recursive: true });
  save(join(p.retained, 'decisions.json'), status.answers ?? []);
  const options = { cwd: config.checkout, env: environment(config, p.profile), encoding: 'utf8', windowsHide: true };
  const checks = campaigns.map(path => {
    const label = relative(p.evidence, dirname(path));
    return { evidence: label.replaceAll('\\', '/'), ...receipt(run(process.execPath, [entry, '--evidence', join(p.retained, 'evidence', label)], options)) };
  });
  save(join(p.retained, 'evidence-check.json'), checks);
  // Only the isolated scan child reads credential files; paths travel in its environment, never argv/logs.
  const scan = receipt(run(process.execPath, [self, 'scan-child', p.retained], { ...options, env: { ...options.env, CAMPAIGN_SCAN_CREDENTIAL_FILES: JSON.stringify(config.credentialFiles) } }));
  save(join(p.retained, 'scan.json'), scan);
  const retainedEvidence = join(p.retained, 'evidence');
  const output = table(retainedEvidence, files(retainedEvidence));
  writeFileSync(join(p.retained, 'summary.txt'), output, { flag: 'wx' });
  return { ...p, table: output, checks, scan };
}

function scanChild(retained) {
  const credentialFiles = JSON.parse(process.env.CAMPAIGN_SCAN_CREDENTIAL_FILES ?? 'null');
  if (!object(credentialFiles) || typeof retained !== 'string') throw new Error('invalid-credentials');
  const credentials = loadCredentials(credentialFiles);
  const env = { ...process.env, ...credentials };
  delete env.CAMPAIGN_SCAN_CREDENTIAL_FILES;
  const result = execute(process.execPath, ['dist/src/cli/real-tier-scan.js', '--dir', retained], {
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  const secrets = Object.values(credentials);
  process.stdout.write(redact(result.stdout, secrets));
  process.stderr.write(redact(result.stderr, secrets));
  if (result.error) process.stderr.write('scan-start-failed\n');
  process.exitCode = result.status ?? 2;
}

async function main(args) {
  if (args.length === 2 && args[0] === 'scan-child') return scanChild(args[1]);
  const [command, file, commitOrName, name] = args;
  if (command === 'next-run' && args.length === 4) {
    const result = await nextRun(json(file), commitOrName, name);
    process.stdout.write(`${JSON.stringify({ runRoot: result.root, statusFile: join(result.relayDir, 'status.json') })}\n`);
  } else if (command === 'summarize' && args.length === 3) {
    const result = await summarize(json(file), commitOrName);
    process.stdout.write(result.table);
    process.stdout.write(`evidence-check: ${result.checks.map(check => check.exitCode ?? 'not-started').join(', ')}; scan: ${result.scan.exitCode ?? 'not-started'}\n`);
    process.exitCode = result.scan.exitCode === 0 && result.checks.every(check => check.exitCode === 0) ? 0 : 2;
  } else throw new Error('usage');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(self)) {
  main(process.argv.slice(2)).catch(error => {
    // Only fixed reason codes are printable: filesystem/JSON errors may carry secrets.
    const reasons = new Set([
      'usage',
      'invalid-run-name',
      'invalid-config',
      'invalid-credentials',
      'invalid-commit',
      'run-name-used',
      'earlier-relay-alive',
      'checkout-status-failed',
      'checkout-dirty',
      'credential-file-missing',
      'checkout-missing',
      'rules-file-missing',
      'base-profile-missing',
      'invalid-base-profile',
      'docker-unavailable',
      'checkout-failed',
      'install-failed',
      'build-failed',
      'fixtures-failed',
      'relay-launch-failed',
      'retained-run-exists',
      'relay-not-finished',
      'campaign-evidence-missing',
      'evidence-symlink',
      'invalid-campaign-records',
      'empty-credential',
    ]);
    process.stderr.write(`campaign-run: ${reasons.has(error.message) ? error.message : 'operation-failed'}\n`);
    process.exitCode = 2;
  });
}
