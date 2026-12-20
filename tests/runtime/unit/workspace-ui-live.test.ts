import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorkspaceUiArgs, startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { loadWorkspaceEnv } from '../../../src/runtime/workspace-ui-live-gemini.ts';
import { resolveLiveUc02Artifacts } from '../../../src/runtime/workspace-ui-live-questions.ts';

describe('workspace-ui --live mode', () => {
  it('parses --live flag, UC-02 ONNX artifact flags, and rejects conflicting mode flags', () => {
    const parsed = parseWorkspaceUiArgs([
      '--live',
      '--port',
      '4173',
      '--embed-dir',
      './models/e5',
      '--embed-digest',
      'a'.repeat(64),
      '--embed-variant',
      'multilingual-e5-small',
      '--rerank-dir',
      './models/jina',
      '--rerank-digest',
      'b'.repeat(64),
      '--rerank-variant',
      'jina-reranker-v2-base-multilingual',
    ]);
    assert.equal(parsed.live, true);
    assert.equal(parsed.port, 4173);
    assert.equal(parsed.uc02Artifacts?.embedDir, './models/e5');
    assert.equal(parsed.uc02Artifacts?.rerankVariant, 'jina-reranker-v2-base-multilingual');
    const emptyOperand = parseWorkspaceUiArgs(['--live', '--embed-dir', '']);
    assert.equal(emptyOperand.uc02Artifacts?.embedDir, '');
    assert.throws(() => parseWorkspaceUiArgs(['--live', '--standalone']), /CONFLICTING_TARGET_AND_HOST/u);
  });

  it('resolves UC-02 ONNX host artifacts from env, refuses partial/invalid config, and falls back when unset', () => {
    const root = join(tmpdir(), 'uc02-art-root');
    assert.equal(resolveLiveUc02Artifacts({ repoRoot: root, env: {} }).mode, 'fallback');
    const partial = resolveLiveUc02Artifacts({ repoRoot: root, env: { UC02_EMBED_DIR: './models/e5' } });
    assert.deepEqual(partial, { mode: 'invalid', reasonCode: 'UC02_INCOMPLETE_ARTIFACTS' });
    const onlyVariant = resolveLiveUc02Artifacts({ repoRoot: root, env: { UC02_EMBED_VARIANT: 'unknown' } });
    assert.deepEqual(onlyVariant, { mode: 'invalid', reasonCode: 'UC02_INCOMPLETE_ARTIFACTS' });
    const badDigest = resolveLiveUc02Artifacts({
      repoRoot: root,
      env: {
        UC02_EMBED_DIR: './models/e5',
        UC02_EMBED_DIGEST: 'not-a-digest',
        UC02_RERANK_DIR: './models/jina',
        UC02_RERANK_DIGEST: 'b'.repeat(64),
      },
    });
    assert.deepEqual(badDigest, { mode: 'invalid', reasonCode: 'UC02_INVALID_EMBED_DIGEST' });

    const badVar = resolveLiveUc02Artifacts({
      repoRoot: root,
      env: {
        UC02_EMBED_DIR: './models/e5',
        UC02_EMBED_DIGEST: 'a'.repeat(64),
        UC02_RERANK_DIR: './models/jina',
        UC02_RERANK_DIGEST: 'b'.repeat(64),
        UC02_EMBED_VARIANT: 'unknown',
      },
    });
    assert.deepEqual(badVar, { mode: 'invalid', reasonCode: 'UC02_INVALID_EMBED_VARIANT' });

    const valid = resolveLiveUc02Artifacts({
      repoRoot: root,
      env: {
        UC02_EMBED_DIR: './models/e5',
        UC02_EMBED_DIGEST: 'a'.repeat(64),
        UC02_EMBED_VARIANT: 'multilingual-e5-small',
        UC02_RERANK_DIR: './models/jina',
        UC02_RERANK_DIGEST: 'b'.repeat(64),
        UC02_RERANK_VARIANT: 'jina-reranker-v2-base-multilingual',
        UC02_RERANK_ONNX_PATH: 'onnx/model_quantized.onnx',
      },
    });
    assert.equal(valid.mode, 'host');
    if (valid.mode === 'host') {
      assert.equal(valid.artifacts.embedding.variant, 'multilingual-e5-small');
      assert.equal(valid.artifacts.reranker.variant, 'jina-reranker-v2-base-multilingual');
      assert.equal(valid.artifacts.reranker.onnxRelativePath, 'onnx/model_quantized.onnx');
    }
  });

  it('loads .env keys without overriding existing environment variables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ui-live-env-'));
    try {
      writeFileSync(join(dir, '.env'), '# comment\nGEMINI_API_KEY="from-dotenv"\nEXISTING_KEY=ignored\n', 'utf8');
      const target: Record<string, string | undefined> = { EXISTING_KEY: 'preset' };
      loadWorkspaceEnv(dir, target);
      assert.equal(target['GEMINI_API_KEY'], 'from-dotenv');
      assert.equal(target['EXISTING_KEY'], 'preset');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wires UC-01, UC-02, UC-03, and UC-06 routes in --live mode and calls Gemini API with x-goog-api-key', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ui-live-srv-'));
    const storeRoot = join(root, '.store');
    let geminiKeySeen: string | null = null;
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      geminiKeySeen = headers.get('x-goog-api-key');
      assert.match(String(input), /generativelanguage\.googleapis\.com/u);
      const reqBody = typeof init?.body === 'string' ? init.body : '';
      if (reqBody.includes('UC-01 triage')) assert.match(reqBody, /Write all generated assessment prose in English/u);
      const evMatch = /([A-Za-z0-9-]+:ev-report)/u.exec(reqBody);
      const evId = evMatch?.[1] ?? 'ev-report';
      const replyObj = reqBody.includes('UC-01 triage')
        ? {
            kind: 'assessment',
            proposal: {
              classification: { value: 'defect', assertionIds: ['a1'] },
              severity: {
                value: 'P0',
                functionality: { summary: 'Startup fails', known: true, evidenceIds: [evId] },
                affectedUsers: { summary: 'All users', known: true, evidenceIds: [evId] },
                workaround: { summary: 'None', known: true, evidenceIds: [evId] },
                assertionIds: ['a1'],
              },
              destination: { value: 'uc03-repair', assertionIds: ['a2'] },
              assertions: [
                { id: 'a1', text: 'Reported startup failure', basis: 'fact', evidenceIds: [evId] },
                { id: 'a2', text: 'Matches UC-03 code repair responsibility.', basis: 'inference', evidenceIds: [evId] },
              ],
              uncertainties: [],
              evidenceIds: [evId],
              questions: [],
            },
          }
        : {
            status: 'changes-requested',
            findings: [{ file: 'a.ts', line: 2, side: 'new', severity: 'warn', message: 'Check edge case.' }],
          };
      return new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(replyObj) }] } }],
          usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 18, totalTokenCount: 30 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const token = 'live-test-operator-token-1234';
    const srv = await startWorkspaceUiServer({
      live: true,
      port: 0,
      token,
      repoRoot: root,
      storeRoot,
      env: { GEMINI_API_KEY: 'test-gemini-key' },
      fetch: mockFetch,
    });

    try {
      assert.equal(srv.geminiConfigured, true);

      const catRes = await fetch(`${srv.url}/api/catalog`, { headers: { 'x-operator-token': token } });
      assert.equal(catRes.status, 200);
      const catJson = (await catRes.json()) as { result: { cases: { caseId: string }[] } };
      assert.deepEqual(catJson.result.cases, [], 'repair cases come only from an admitted host');

      const revRes = await fetch(`${srv.url}/api/uc06/review`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-operator-token': token, origin: srv.url },
        body: JSON.stringify({ diff: 'diff --git a/a.ts b/a.ts\n+const x = 1;\n' }),
      });
      assert.equal(revRes.status, 200);
      const revJson = (await revRes.json()) as { ok: boolean; result: { status: string; findings: { file: string; message: string }[] } };
      assert.equal(geminiKeySeen, 'test-gemini-key');
      assert.equal(revJson.ok, true);
      assert.equal(revJson.result.status, 'changes-requested');
      assert.equal(revJson.result.findings[0]?.file, 'a.ts');

      const triageRes = await fetch(`${srv.url}/api/uc01/triage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-operator-token': token, origin: srv.url },
        body: JSON.stringify({
          idempotencyKey: 'live-uc01-1',
          repositoryId: 'workspace',
          issue: { title: 'Bug', body: 'Broken on startup' },
        }),
      });
      const body = (await triageRes.json()) as { result: { triageId: string; version: number; outcome: { assessment: { provenance: string } } } };
      assert.equal(triageRes.status, 200, JSON.stringify(body));
      assert.equal(body.result.version, 1);
      assert.equal(body.result.outcome.assessment.provenance, 'mock');
      const restored = await fetch(srv.url + '/api/uc01/triage/' + body.result.triageId, { headers: { 'x-operator-token': token } });
      assert.equal(restored.status, 200);
      const sessRes = await fetch(`${srv.url}/api/uc02/sessions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-operator-token': token,
          origin: srv.url,
          'idempotency-key': 'live-uc02-sess-1',
        },
        body: '{}',
      });
      assert.equal(sessRes.status, 201);
    } finally {
      await srv.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
