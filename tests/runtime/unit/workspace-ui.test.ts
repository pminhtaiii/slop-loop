import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseWorkspaceUiArgs, startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { renderWorkspaceUiHtml, WORKSPACE_UI_CSP } from '../../../src/runtime/workspace-ui-html.ts';
import { WORKSPACE_UI_SCRIPT } from '../../../src/runtime/workspace-ui-script.ts';
import { WORKSPACE_UI_UC_VIEW_SCRIPT } from '../../../src/runtime/workspace-ui-uc-view.ts';
import { WORKSPACE_UI_WIDGETS_SCRIPT } from '../../../src/runtime/workspace-ui-widgets.ts';
import { WORKSPACE_UI_VIEW_SCRIPT } from '../../../src/runtime/workspace-ui-view.ts';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

describe('Workspace UI rendering & security invariants', () => {
  it('renders 3-pane HTML with obsidian, slate, and paper themes and zero innerHTML', () => {
    const html = renderWorkspaceUiHtml();
    assert.ok(html.includes('data-theme="obsidian"'));
    assert.ok(html.includes('[data-theme="slate"]'));
    assert.ok(html.includes('[data-theme="paper"]'));
    assert.ok(html.includes('data-wf="fix"'));
    assert.ok(html.includes('data-wf="triage"'));
    assert.ok(html.includes('data-wf="rag"'));
    assert.ok(html.includes('data-wf="review"'));
    assert.ok(html.includes('data-wf="recovery"'));
    assert.ok(html.includes('id="review-range-row"'));
    assert.ok(html.includes('id="theme-modal"'));
    assert.ok(WORKSPACE_UI_CSP.includes("img-src 'self' data: blob:"));
    assert.equal(WORKSPACE_UI_WIDGETS_SCRIPT.includes('innerHTML'), false);
    assert.ok(html.includes('class="sidebar"'));
    assert.ok(html.includes('class="center-pane'));
    assert.ok(html.includes('class="right-pane'));
    assert.equal(WORKSPACE_UI_SCRIPT.includes('innerHTML'), false);
    assert.equal(WORKSPACE_UI_UC_VIEW_SCRIPT.includes('innerHTML'), false);
    assert.equal(WORKSPACE_UI_VIEW_SCRIPT.includes('innerHTML'), false);
    assert.ok(WORKSPACE_UI_CSP.includes("connect-src 'self'"));
    assert.ok(WORKSPACE_UI_CSP.includes("default-src 'none'"));
  });
});

describe('Workspace UI CLI argument parser', () => {
  it('parses valid --target and --port arguments', () => {
    const parsed = parseWorkspaceUiArgs(['--target', 'http://127.0.0.1:8080', '--port', '4200']);
    assert.equal(parsed.targetUrl, 'http://127.0.0.1:8080');
    assert.equal(parsed.hostPath, undefined);
    assert.equal(parsed.port, 4200);
  });

  it('parses valid --host argument with default port', () => {
    const parsed = parseWorkspaceUiArgs(['--host', './host.json']);
    assert.equal(parsed.hostPath, './host.json');
    assert.equal(parsed.port, 4173);
  });

  it('rejects missing, conflicting, or invalid arguments', () => {
    assert.throws(() => parseWorkspaceUiArgs([]), /MISSING_TARGET_OR_HOST/);
    assert.throws(() => parseWorkspaceUiArgs(['--target', 'http://127.0.0.1:1', '--host', 'h.json']), /CONFLICTING_TARGET_AND_HOST/);
    assert.throws(() => parseWorkspaceUiArgs(['--target', 'http://127.0.0.1:1', '--port', '99999']), /INVALID_PORT/);
  });
});

describe('Workspace UI HTTP server & proxy', () => {
  it('serves UI with CSP and proxies /api/* and /classic to upstream', async () => {
    const upstream = createServer(async (req, res) => {
      const body = await readBody(req);
      if (req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('classic-console-root');
        return;
      }
      if (req.url === '/api/catalog' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            auth: req.headers['x-operator-token'] ?? null,
            origin: req.headers['origin'] ?? null,
            result: { cases: [{ caseId: 'C01' }] },
          }),
        );
        return;
      }
      if (req.url === '/api/experiments' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, received: JSON.parse(body) }));
        return;
      }
      res.writeHead(404);
      res.end('not-found');
    });

    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', () => resolve()));
    const upAddr = upstream.address();
    assert.ok(upAddr && typeof upAddr !== 'string');
    const targetUrl = `http://127.0.0.1:${upAddr.port}`;

    const ui = await startWorkspaceUiServer({ targetUrl, token: 'server-auto-tok', port: 0 });
    try {
      const pageRes = await fetch(`${ui.url}/`);
      assert.equal(pageRes.status, 200);
      assert.equal(pageRes.headers.get('content-security-policy'), WORKSPACE_UI_CSP);
      assert.equal(pageRes.headers.get('x-content-type-options'), 'nosniff');
      const html = await pageRes.text();
      assert.ok(html.includes('slop-loop — Coding Agent Studio'));

      const autoRes = await fetch(`${ui.url}/api/catalog`);
      assert.equal(autoRes.status, 200);
      const autoJson = (await autoRes.json()) as { auth: string };
      assert.equal(autoJson.auth, 'server-auto-tok');

      const catRes = await fetch(`${ui.url}/api/catalog`, {
        headers: { 'x-operator-token': 'tok-123', Origin: ui.url },
      });
      assert.equal(catRes.status, 200);
      const catJson = (await catRes.json()) as {
        ok: boolean;
        auth: string;
        origin: string;
        result: { cases: { caseId: string }[] };
      };
      assert.equal(catJson.auth, 'tok-123');
      assert.equal(catJson.origin, targetUrl);
      assert.equal(catJson.result.cases[0]?.caseId, 'C01');

      const postRes = await fetch(`${ui.url}/api/experiments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId: 'C01' }),
      });
      assert.equal(postRes.status, 201);
      const postJson = (await postRes.json()) as { ok: boolean; received: { caseId: string } };
      assert.equal(postJson.received.caseId, 'C01');

      const classicRes = await fetch(`${ui.url}/classic`);
      assert.equal(classicRes.status, 200);
      assert.equal(await classicRes.text(), 'classic-console-root');

      const missingRes = await fetch(`${ui.url}/unknown`);
      assert.equal(missingRes.status, 404);

      await new Promise<void>(resolve => upstream.close(() => resolve()));
      const downRes = await fetch(`${ui.url}/api/catalog`);
      assert.equal(downRes.status, 502);
      const downJson = (await downRes.json()) as { ok: boolean; error: { code: string } };
      assert.equal(downJson.error.code, 'UPSTREAM_UNREACHABLE');
    } finally {
      await ui.close();
    }
  });

  it('runs UC-06 review, persists to UC-04 store, inspects status, and recovers observation', async () => {
    const storeDir = mkdtempSync(join(tmpdir(), 'ws-ui-uc04-uc06-'));
    const prevKey = process.env['OPENROUTER_API_KEY'];
    process.env['OPENROUTER_API_KEY'] = 'test-openrouter-key-123456';

    const fakeFetch: typeof globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'msg_uc06_test_1',
          type: 'message',
          role: 'assistant',
          model: 'nvidia/nemotron-3.5-lightning:free',
          stop_reason: 'end_turn',
          usage: { input_tokens: 120, output_tokens: 45 },
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                status: 'findings',
                findings: [
                  {
                    file: 'src/app.py',
                    line: 2,
                    side: 'new',
                    severity: 'warning',
                    message: 'Avoid bare except.',
                    evidenceRef: 'ev-diff',
                  },
                ],
              }),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const ui = await startWorkspaceUiServer({ standalone: true, port: 0, storeRoot: storeDir, fetch: fakeFetch });
    try {
      const sampleDiff = ['--- a/src/app.py', '+++ b/src/app.py', '@@ -1,2 +1,3 @@', ' def run():', '+    pass', '     return 1'].join('\n');
      const revRes = await fetch(`${ui.url}/api/uc06/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diff: sampleDiff, criteria: 'Check Python style' }),
      });
      assert.equal(revRes.status, 200);
      const revJson = (await revRes.json()) as {
        ok: boolean;
        result: {
          status: string;
          findings: { file: string; line: number }[];
          persistence: { outcome: string; ack: { receiptId: string } };
          binding: { taskId: string; workspaceId: string; repositoryId: string; headRevisionDigest: string; diffDigest: string };
          authority: Record<string, unknown>;
        };
      };
      assert.equal(revJson.ok, true);
      assert.equal(revJson.result.status, 'findings');
      assert.equal(revJson.result.findings[0]?.file, 'src/app.py');
      assert.equal(revJson.result.persistence.outcome, 'acknowledged');

      const stRes = await fetch(`${ui.url}/api/uc04/status`);
      assert.equal(stRes.status, 200);
      const stJson = (await stRes.json()) as { ok: boolean; result: { reviewEvidenceCount: number } };
      assert.equal(stJson.ok, true);
      assert.equal(stJson.result.reviewEvidenceCount, 1);

      const recRes = await fetch(`${ui.url}/api/uc04/recover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId: revJson.result.binding.taskId,
          workspaceId: revJson.result.binding.workspaceId,
          repositoryId: revJson.result.binding.repositoryId,
          headRevisionDigest: revJson.result.binding.headRevisionDigest,
          diffDigest: revJson.result.binding.diffDigest,
          expectedAuthority: revJson.result.authority,
        }),
      });
      assert.equal(recRes.status, 200);
      const recJson = (await recRes.json()) as { ok: boolean; result: { outcome: string; ack: { receiptId: string } } };
      assert.equal(recJson.ok, true);
      assert.equal(recJson.result.outcome, 'found');
      assert.equal(recJson.result.ack.receiptId, revJson.result.persistence.ack.receiptId);

      // Cross-origin POST, text/plain POST, and unknown UC-04/UC-06 route must fail cleanly
      const csrfRes = await fetch(`${ui.url}/api/uc06/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({ diff: sampleDiff }),
      });
      assert.equal(csrfRes.status, 403);

      const textRes = await fetch(`${ui.url}/api/uc06/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ diff: sampleDiff }),
      });
      assert.equal(textRes.status, 415);

      const unknownUcRes = await fetch(`${ui.url}/api/uc06/review`, { method: 'GET' });
      assert.equal(unknownUcRes.status, 404);
    } finally {
      await ui.close();
      if (prevKey === undefined) delete process.env['OPENROUTER_API_KEY'];
      else process.env['OPENROUTER_API_KEY'] = prevKey;
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});
