import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRealTierProfile } from '../../../src/runtime/real-tier-profile.ts';
import { scanDirectory, scanStaged } from '../../../src/runtime/real-tier-endpoint-scan.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';

test('Groq uses only its own key and model while scans cover both providers', async t => {
  const outsideRoot = mkdtempSync(join(tmpdir(), 'groq-'));
  t.after(() => rmSync(outsideRoot, { recursive: true, force: true }));
  const repoRoot = process.cwd();
  const PROVIDER = {
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'openai/gpt-oss-120b',
    mode: 'nonstreaming',
    timeoutMs: 60000,
    endpointDigestKey: sha256Text('test endpoint key'),
  };
  const sha = sha256Text;
  const PRICING = { pricingId: 'placeholder-unverified', denominator: 1000000, inputRate: 2000000, cacheRate: 2000000, outputRate: 8000000, overheadRate: 0 };
  const LIMITS = {
    totalModelCalls: 24,
    inputTokensPerRequest: 32768,
    outputTokensPerRequest: 8192,
    providerTimeoutMs: 60000,
    activeExecutionMs: 900000,
    repairs: 2,
    reviewerIterations: 2,
    materialReplans: 3,
    commandTimeoutMs: 60000,
    outputBytes: 1048576,
    memoryBytes: 1073741824,
    cpus: 1,
    processes: 128,
  };
  const IMAGE = { label: 'uc03-pytest:real-tier', imageId: `sha256:${sha('image')}`, base: `python:3.12-alpine@sha256:${sha('base')}`, platform: 'linux/amd64', user: '1000:1000' };

  const defaults = (): Record<string, unknown> => ({
    schema: 'uc03-real-tier-profile/1',
    campaignId: 'uc03-real-tier-2026-11',
    stateRoot: join(outsideRoot, 'state'),
    provider: { ...PROVIDER },
    pricing: { ...PRICING },
    runLimits: { perRunInputTokens: 400000, perRunOutputTokens: 80000 },
    limits: { ...LIMITS },
    image: { ...IMAGE },
    // Fixtures and graders live in the checkout, so the catalog path is deliberately repository-local.
    catalog: { path: join(repoRoot, 'fixtures', 'uc03', 'catalog.json') },
    artifacts: { retainRoot: join(outsideRoot, 'artifacts'), retainRawStreams: false },
    approvalPolicy: { profileVersion: 'real-tier-2026-11-14' },
  });
  const file = join(outsideRoot, 'profile.json');
  writeFileSync(file, JSON.stringify(defaults()));
  const other = { UC03_REAL_TIER_PROFILE: file, ANTHROPIC_API_KEY: 'other-provider-only', ANTHROPIC_MODEL: 'other', ANTHROPIC_BASE_URL: 'https://other.invalid' };
  const refused = loadRealTierProfile(other);
  assert.equal(refused.ok ? 'accepted' : refused.reasonCode, 'credential-missing');
  const env = { ...other, GROQ_API_KEY: 'synthetic-groq-only' };
  for (const key of ['1234567', 'invalid key', 'a'.repeat(513), 'nonascii-\u00e9']) {
    const result = loadRealTierProfile({ ...env, GROQ_API_KEY: key });
    assert.equal(result.ok ? 'accepted' : result.reasonCode, 'credential-invalid');
  }
  const loaded = loadRealTierProfile(env);
  assert.ok(loaded.ok);
  assert.equal(loaded.value.credential, env.GROQ_API_KEY);
  assert.equal(loaded.value.endpoint.model, PROVIDER.model);
  assert.ok(!JSON.stringify(loaded.value).includes(env.GROQ_API_KEY));
  const dir = join(outsideRoot, 'evidence');
  mkdirSync(dir);
  const staged = (path: string, content: string) =>
    scanStaged({
      env,
      repositoryRoot: repoRoot,
      git: async args => ({ ok: true, stdout: args[0] === 'diff' ? path : content }),
    });
  const pin = "export const endpoint = '" + PROVIDER.endpoint + "';";
  assert.equal((await staged('src/provider.ts', pin)).exitCode, 0);
  assert.match((await staged('evidence.txt', pin)).output, /ENDPOINT_LEAK/u);
  assert.match((await staged('src/provider.ts', pin + env.GROQ_API_KEY)).output, /CREDENTIAL_LEAK/u);
  assert.match((await staged('src/provider.ts', PROVIDER.endpoint)).output, /ENDPOINT_LEAK/u);
  for (const endpoint of [PROVIDER.endpoint, encodeURIComponent(PROVIDER.endpoint), new URL(PROVIDER.endpoint).hostname]) {
    writeFileSync(join(dir, 'result'), endpoint);
    assert.match(scanDirectory(dir, { env, repositoryRoot: repoRoot }).output, /ENDPOINT_LEAK/u);
  }
  writeFileSync(join(dir, 'result'), env.GROQ_API_KEY);
  assert.match(scanDirectory(dir, { env, repositoryRoot: repoRoot }).output, /CREDENTIAL_LEAK/u);
  writeFileSync(join(dir, 'result'), env.ANTHROPIC_API_KEY);
  assert.match(scanDirectory(dir, { env, repositoryRoot: repoRoot }).output, /CREDENTIAL_LEAK/u);
  writeFileSync(join(dir, 'result'), 'clean');
  assert.equal(scanDirectory(dir, { env: other, repositoryRoot: repoRoot }).output, 'SCAN_CLEAN credential-unchecked');
  writeFileSync(file, JSON.stringify({ ...defaults(), provider: { ...PROVIDER, endpoint: 'https://other.invalid/v1/messages' } }));
  writeFileSync(join(dir, 'result'), env.GROQ_API_KEY);
  const rollback = { ...env, ANTHROPIC_BASE_URL: undefined, ANTHROPIC_MODEL: undefined };
  assert.match(scanDirectory(dir, { env: rollback, repositoryRoot: repoRoot }).output, /CREDENTIAL_LEAK/u);
  const invalid = loadRealTierProfile({ ...rollback, ANTHROPIC_API_KEY: 'too-short key' });
  assert.equal(invalid.ok ? 'accepted' : invalid.reasonCode, 'credential-invalid');
  assert.equal(loadRealTierProfile({ UC03_REAL_TIER_PROFILE: file, GROQ_API_KEY: env.GROQ_API_KEY }).ok, false);
});
