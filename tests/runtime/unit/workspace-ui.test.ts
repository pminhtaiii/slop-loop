import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { describe, it } from 'node:test';
import { parseWorkspaceUiArgs, startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { renderWorkspaceUiHtml, WORKSPACE_UI_CSP } from '../../../src/runtime/workspace-ui-html.ts';
import { WORKSPACE_UI_SCRIPT } from '../../../src/runtime/workspace-ui-script.ts';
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
    assert.ok(html.includes('id="btn-mode-ide"'));
    assert.ok(html.includes('id="theme-modal"'));
    assert.ok(WORKSPACE_UI_CSP.includes("img-src 'self' data: blob:"));
    assert.ok(html.includes('class="sidebar"'));
    assert.ok(html.includes('class="center-pane'));
    assert.ok(html.includes('class="right-pane'));
    assert.equal(WORKSPACE_UI_SCRIPT.includes('innerHTML'), false);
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
});
