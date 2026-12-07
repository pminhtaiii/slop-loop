import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

const cli = resolve('scripts/agents/campaign-relay.mjs');
const shape = { action: 'Apply supplied patch', necessity: 'Fix fixture', targets: 'fixture.py', consequences: 'Local changes', verification: 'pending' };
const prompt = `CASE C14: approval required for task task-1.\n${Object.entries(shape)
  .map(([key, value]) => `  ${key}: ${value}`)
  .join('\n')}\n  decision: decision-1 v1 sha256:abc\nType "approve" or "reject" (anything else aborts with no decision):\n`;

async function waitFor(read, predicate) {
  for (let n = 0; n < 200; n++) {
    const value = read();
    if (predicate(value)) return value;
    await delay(50);
  }
  assert.fail('relay did not reach expected state');
}

function fixture(t, rules = []) {
  const dir = mkdtempSync(join(tmpdir(), 'campaign-relay-'));
  const statusFile = join(dir, 'relay', 'status.json');
  const child = join(dir, 'fake.mjs');
  writeFileSync(
    child,
    `import { createInterface } from 'node:readline';
const rl = createInterface({input:process.stdin});
process.stdout.write(${JSON.stringify(prompt)});
rl.on('line', line => { console.log('received=' + line); process.exit(line === 'approve' ? 7 : 0); });`,
  );
  writeFileSync(join(dir, 'rules.json'), JSON.stringify(rules));
  const config = { checkout: dir, evidence: join(dir, 'evidence'), relayDir: join(dir, 'relay'), rulesFile: join(dir, 'rules.json'), entry: child, heartbeatMs: 100, pollMs: 25 };
  const configFile = join(dir, 'config.json');
  const read = () => (existsSync(statusFile) ? JSON.parse(readFileSync(statusFile, 'utf8')) : null);
  t.after(async () => {
    const status = read();
    for (const pid of [status?.childPid, status?.pid]) {
      if (pid && status?.state !== 'finished') {
        try {
          process.kill(pid);
        } catch {
          /* Already exited. */
        }
      }
    }
    await delay(150);
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  return {
    dir,
    config,
    configFile,
    read,
    async start() {
      writeFileSync(configFile, JSON.stringify(config));
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const child = spawn(process.execPath, [cli, 'start', configFile], { stdio: 'ignore', env });
      const [code] = await once(child, 'exit');
      assert.equal(code, 0);
    },
  };
}

test('detached relay answers an exact rule as an agent decision and captures exit code', async t => {
  const f = fixture(t, [{ id: 'supplied', caseId: 'C14', prompt: shape, answer: 'approve', reason: 'Approved fixture rule', userApproval: 'test-only approval' }]);
  await f.start();
  const status = await waitFor(f.read, value => value?.state === 'finished');
  assert.equal(status.exitCode, 7);
  assert.equal(status.currentCase, 'C14');
  assert.equal(status.answers[0].actor, 'agent');
  assert.equal(status.answers[0].rule.id, 'supplied');
  assert.equal(status.answers[0].decisionId, 'decision-1');
  assert.match(readFileSync(join(f.dir, 'relay', 'campaign.log'), 'utf8'), /agent-decision/);
});

test('unmatched prompt survives its launcher, heartbeats atomically, and accepts a separate answer command', async t => {
  const f = fixture(t);
  await f.start();
  const waiting = await waitFor(f.read, value => value?.state === 'waiting');
  assert.match(waiting.pendingPrompt.text, /Apply supplied patch/);
  assert.equal(waiting.pendingPrompt.decisionId, 'decision-1');
  assert.equal(waiting.answers.length, 0);
  await waitFor(f.read, value => value?.heartbeat > waiting.heartbeat);
  const stale = spawnSync(process.execPath, [cli, 'answer', join(f.dir, 'relay', 'status.json'), 'old-prompt', 'approve']);
  assert.equal(stale.status, 2);
  assert.equal(f.read().state, 'waiting');
  const result = spawnSync(process.execPath, [cli, 'answer', join(f.dir, 'relay', 'status.json'), waiting.pendingPrompt.promptId, 'reject']);
  assert.equal(result.status, 0);
  const finished = await waitFor(f.read, value => value?.state === 'finished');
  assert.equal(finished.exitCode, 0);
  assert.equal(finished.answers[0].source, 'separate-command');
  assert.equal(finished.answers[0].rule, null);
});

test('a prompt with extra plan text cannot match a rule for a different presentation', async t => {
  const f = fixture(t, [{ id: 'supplied', caseId: 'C14', prompt: shape, answer: 'approve', reason: 'Fixture', userApproval: 'test-only' }]);
  const file = join(f.dir, 'fake.mjs');
  writeFileSync(file, readFileSync(file, 'utf8').replace('  decision:', '  additional model plan: delete files\\n  decision:'));
  await f.start();
  const status = await waitFor(f.read, value => ['waiting', 'finished'].includes(value?.state));
  assert.equal(status.state, 'waiting');
  assert.equal(status.answers.length, 0);
});

test('credential files reach only the child environment and split output is redacted', async t => {
  const f = fixture(t);
  const secret = 'fake-secret-"quoted"-123';
  const credentialFile = join(f.dir, 'secret.txt');
  writeFileSync(credentialFile, secret);
  f.config.credentialFiles = { RELAY_TEST_TOKEN: credentialFile };
  writeFileSync(
    join(f.dir, 'fake.mjs'),
    `
const secret = process.env.RELAY_TEST_TOKEN;
if (!secret || process.argv.some(arg => arg.includes(secret))) process.exit(99);
process.stdout.write(secret.slice(0, 5));
setTimeout(() => {
  process.stdout.write(secret.slice(5) + '\\n');
  process.stderr.write(secret + '\\n');
  process.stdout.write(${JSON.stringify(prompt)}.replace('Apply supplied patch', secret));
}, 50);
process.stdin.once('data', () => process.exit(0));`,
  );
  await f.start();
  const waiting = await waitFor(f.read, value => value?.state === 'waiting');
  assert.match(waiting.pendingPrompt.text, /\[REDACTED\]/);
  const statusFile = join(f.dir, 'relay', 'status.json');
  assert.equal(readFileSync(statusFile, 'utf8').includes(secret), false);
  assert.equal(readFileSync(join(f.dir, 'relay', 'campaign.log'), 'utf8').includes(secret), false);
  assert.match(readFileSync(join(f.dir, 'relay', 'campaign.log'), 'utf8'), /\[REDACTED\]/);
  assert.equal(spawnSync(process.execPath, [cli, 'answer', statusFile, waiting.pendingPrompt.promptId, 'reject']).status, 0);
  assert.equal((await waitFor(f.read, value => value?.state === 'finished')).exitCode, 0);
});

test('rules without explicit user approval are refused before launching a child', async t => {
  const f = fixture(t, [{ id: 'unsafe', caseId: 'C14', prompt: shape, answer: 'approve', reason: 'unapproved model plan' }]);
  writeFileSync(f.configFile, JSON.stringify(f.config));
  const result = spawnSync(process.execPath, [cli, 'start', f.configFile]);
  assert.equal(result.status, 2);
  assert.equal(f.read(), null);
});

test('credential loading failure is recorded safely without launching a child', async t => {
  const f = fixture(t);
  f.config.credentialFiles = { RELAY_TEST_TOKEN: join(f.dir, 'missing-secret.txt') };
  await f.start();
  const status = await waitFor(f.read, value => value?.state === 'finished');
  assert.equal(status.childPid, null);
  assert.equal(status.exitCode, 2);
  assert.equal(status.error, 'credential-load-failed');
});
