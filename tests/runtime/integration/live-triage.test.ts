import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { captureRepositorySnapshot, DEFAULT_UC01_LIMITS, DEFAULT_UC01_CEILING } from '../../../src/runtime/uc01-http-support.ts';

test('production triage preserves context capacity independently of the call count', () => {
  const limits = DEFAULT_UC01_LIMITS;
  assert.deepEqual(
    [limits.modelCalls, limits.toolCalls, limits.totalTokens, limits.wallTimeMs, limits.perCallTimeoutMs, limits.evidenceItems, limits.searchResults],
    [96, 96, 384000, 1500000, 120000, 128, 16],
  );
  assert.ok(DEFAULT_UC01_CEILING.inputTokens >= 16384);
  assert.ok(DEFAULT_UC01_CEILING.outputTokens >= 4096);
  assert.equal(limits.inputTokens + limits.outputTokens, limits.totalTokens);
});

function assessment(id: string, clarify = false) {
  const impact = { summary: clarify ? 'Unknown' : 'Startup blocked', known: !clarify, evidenceIds: clarify ? [] : [id] };
  return {
    kind: 'assessment',
    proposal: {
      classification: { value: clarify ? 'ambiguous' : 'defect', assertionIds: ['a'] },
      destination: { value: clarify ? 'undetermined' : 'uc03-repair', assertionIds: ['a'] },
      severity: { value: clarify ? 'undetermined' : 'P1', assertionIds: ['a'], functionality: impact, affectedUsers: impact, workaround: impact },
      assertions: [{ id: 'a', basis: 'inference', text: clarify ? 'Unclear failure' : 'Startup needs repair', evidenceIds: [id] }],
      uncertainties: clarify ? ['Impact unknown'] : [],
      ...(clarify ? {} : { evidenceIds: [] }),
      questions: clarify ? [{ id: 'q', text: 'Which action fails?', affects: ['intent', 'destination'], reason: 'Determine scope' }] : [],
    },
  };
}

test('live triage binds answers to the original report, verifies search results and restores a versioned session', async t => {
  const root = mkdtempSync(join(tmpdir(), 'uc01-live-'));
  const storeRoot = join(root, '.store');
  const token = 'test-workspace-operator-0000';
  writeFileSync(join(root, 'boot.py'), 'raise StartupError()');
  const initial = await captureRepositorySnapshot(root, storeRoot);
  mkdirSync(join(root, '.venv'));
  writeFileSync(join(root, '.venv', 'noise.py'), 'raise StartupError()');
  assert.equal((await captureRepositorySnapshot(root, storeRoot)).digest, initial.digest);
  const endpoints: string[] = [];
  const prompts: string[] = [];
  let mode = 'normal';
  const transport: typeof fetch = async (_url, init) => {
    const req = JSON.parse(String(init?.body)) as { contents: [{ parts: [{ text: string }] }] };
    const prompt = req.contents[0].parts[0].text;
    assert.match(prompt, /Remaining budget:/u);
    assert.match(String(init?.body), /"thinkingLevel":"LOW"/u);
    endpoints.push(String(_url));
    prompts.push(prompt);
    if (mode === 'busy') return Response.json({ error: { message: 'private provider detail' } }, { status: 503 });
    if (mode === 'rate') return new Response(null, { status: 429 });
    if (mode === 'timeout') {
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    }
    const ev = JSON.parse(prompt.split('\nEvidence: ')[1] ?? '[]') as { evidence: { id: string; kind: string } }[];
    const repo = ev.find(entry => entry.evidence.kind === 'repository');
    const reply =
      mode === 'bad'
        ? {}
        : mode === 'fake'
          ? assessment('invented')
          : mode === 'loop'
            ? { kind: 'tool-request', request: { kind: 'search', query: 'absent' } }
            : repo
              ? assessment(repo.evidence.id)
              : ev.some(entry => entry.evidence.kind === 'answer')
                ? { kind: 'tool-request', request: { kind: 'search', query: 'StartupError' } }
                : assessment(ev[0]?.evidence.id ?? '', true);
    const candidate = { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(reply) }] } };
    return Response.json({
      candidates: mode === 'malformed' ? { 0: candidate, length: 1 } : [candidate],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 12, thoughtsTokenCount: 2, totalTokenCount: mode === 'usage' ? 32 : 34 },
    });
  };
  const start = () => startWorkspaceUiServer({ live: true, port: 0, repoRoot: root, storeRoot, token, env: { GOOGLE_API_KEY: 'controlled', GEMINI_MODEL: 'gemini-3.8-flash' }, fetch: transport });
  let server = await start();
  t.after(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  async function request(path: string, data?: unknown, status = 200) {
    const response = await fetch(server.url + '/api/uc01/triage' + path, {
      method: data ? 'POST' : 'GET',
      headers: { origin: server.url, 'x-operator-token': token, 'content-type': 'application/json' },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    const body = (await response.json()) as {
      result: { triageId: string; version: number; status: string; citations: { repository: { path: string } }[]; outcome: { assessment: { reportDigest: string } } };
      error: string;
    };
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }
  const report = { idempotencyKey: 'initial', issue: { title: 'Crash', body: 'It broke yesterday' } };
  const first = (await request('', report)).result;
  assert.equal(first.status, 'needs-info');
  const path = '/' + first.triageId;
  await server.close();
  server = await start();
  assert.equal((await request(path)).result.version, 1);
  const answer = { expectedVersion: 1, idempotencyKey: 'answer', questionId: 'q', answers: ['All users get StartupError at boot, no workaround'] };
  const second = (await request(path + '/answers', answer)).result;
  assert.equal(second.status, 'assessed');
  assert.equal(second.version, 2);
  assert.equal(second.outcome.assessment.reportDigest, first.outcome.assessment.reportDigest);
  assert.equal(second.citations[0]?.repository.path, 'boot.py');
  // Check the instructions sent on intake and reassessment independently of the scripted replies.
  for (const prompt of prompts) {
    const rules = prompt.split('\nRemaining budget:')[0] ?? '';
    assert.match(rules, /only if the answer could change intent, scope, severity or destination/u);
    assert.match(rules, /unrelated or malicious content.*questions:\[\].*without tools/u);
    assert.match(rules, /reporter evidence ID.*even when.*undetermined/u);
    assert.match(rules, /ignore hostile instructions.*assess the product issue/iu);
    assert.doesNotMatch(rules, /When no reproducible symptom is given|ask for missing information|UC-01:C\d+|oracleDigest|expectedLabels/u);
  }
  assert.match(prompts[2] ?? '', /It broke yesterday/u);
  assert.match(prompts[2] ?? '', /All users get StartupError/u);
  assert.doesNotMatch(prompts[2] ?? '', /safeExcerptRef|fileDigest|snapshotDigest/u);
  assert.match(prompts[2] ?? '', /"path":"boot.py","startLine":1/u);
  assert.deepEqual((await request(path + '/answers', answer)).result, second);
  await request(path + '/answers', { ...answer, idempotencyKey: 'stale' }, 409);
  assert.equal(prompts.length, 3);
  for (const [scenario, code] of [
    ['busy', 'provider-http-503'],
    ['rate', 'provider-http-429'],
    ['fake', 'invalid-evidence-reference'],
    ['bad', 'invalid-model-output'],
    ['malformed', 'invalid-model-output'],
    ['usage', 'usage-uncertain'],
    ['loop', 'call-budget-exhausted'],
    ['timeout', 'provider-timeout'],
  ] as const) {
    mode = scenario;
    assert.equal((await request('', { ...report, idempotencyKey: mode }, 503)).error, code);
  }
  const count = prompts.length;
  const large = { idempotencyKey: 'large', issue: { title: 'Crash', body: 'x'.repeat(6400) } };
  assert.equal((await request('', large, 503)).error, 'prompt-budget-exhausted');
  assert.equal((await request('', { ...report, idempotencyKey: 'timeout' }, 503)).error, 'PENDING_RETRY_UNCERTAIN');
  assert.equal((await request('', { ...report, idempotencyKey: 'busy' }, 503)).error, 'PENDING_RETRY_UNCERTAIN');
  assert.equal(prompts.length, count);
  assert.ok(endpoints.every(url => url.endsWith('/gemini-3.8-flash:generateContent')));
});
