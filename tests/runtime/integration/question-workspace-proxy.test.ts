import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import test from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

test('workspace UC02 proxy refuses untrusted POST before rewriting Origin or injecting its operator token', async () => {
  let effects = 0;
  const upstream = createServer((req, res) => {
    effects++;
    assert.equal(req.headers['x-operator-token'], 'controlled-proxy-token');
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ origin: req.headers.origin }));
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  let proxy: Awaited<ReturnType<typeof startWorkspaceUiServer>> | undefined;
  try {
    const address = upstream.address();
    assert.ok(address && typeof address === 'object');
    const target = 'http://127.0.0.1:' + address.port;
    proxy = await startWorkspaceUiServer({ targetUrl: target, token: 'controlled-proxy-token', port: 0 });
    const cases: readonly [Record<string, string>, number, string][] = [
      [{ 'Content-Type': 'application/json' }, 403, 'FORBIDDEN_ORIGIN'],
      [{ Origin: 'https://untrusted.invalid', 'Content-Type': 'application/json' }, 403, 'FORBIDDEN_ORIGIN'],
      [{ Origin: proxy.url, 'Content-Type': 'text/plain' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
      [{ Origin: proxy.url, 'Content-Type': 'application/json-invalid' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
      [{ Origin: proxy.url, 'Content-Type': 'application/json' }, 401, 'OPERATOR_TOKEN_REQUIRED'],
    ];
    for (const [headers, expectedStatus, expectedCode] of cases) {
      const response = await fetch(proxy.url + '/api/uc02/sessions', { method: 'POST', headers, body: '{}' });
      const body = (await response.json()) as { ok?: boolean; error?: unknown };
      assert.equal(response.status, expectedStatus, JSON.stringify(headers));
      assert.equal(body.ok, false);
      assert.equal(body.error, expectedCode, JSON.stringify(body));
      assert.equal(effects, 0);
    }
    const proxyUrl = new URL(proxy.url);
    const hostProbe = await new Promise<{ status: number; body: { ok?: boolean; error?: unknown } }>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: proxyUrl.hostname,
          port: proxyUrl.port,
          path: '/api/uc02/sessions',
          method: 'POST',
          headers: { Host: 'untrusted.invalid', Origin: 'http://untrusted.invalid', 'Content-Type': 'application/json', 'Content-Length': 2 },
        },
        res => {
          let raw = '';
          res.on('data', chunk => {
            raw += String(chunk);
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) as { ok?: boolean; error?: unknown } }));
        },
      );
      req.once('error', reject);
      req.end('{}');
    });
    assert.equal(hostProbe.status, 403);
    assert.equal(hostProbe.body.ok, false);
    assert.equal(hostProbe.body.error, 'FORBIDDEN_HOST');
    assert.equal(effects, 0);
    const allowed = await fetch(proxy.url + '/api/uc02/sessions', {
      method: 'POST',
      headers: { Origin: proxy.url, 'Content-Type': 'application/json', 'x-operator-token': 'controlled-proxy-token' },
      body: '{}',
    });
    assert.equal(allowed.status, 202);
    assert.deepEqual(await allowed.json(), { origin: target });
    assert.equal(effects, 1);

    const htmlResponse = await fetch(proxy.url + '/workspace');
    assert.equal(htmlResponse.status, 200);
    const html = await htmlResponse.text();
    assert.match(html, /askCodebase/u);
    assert.match(html, /\/api\/uc02\/sessions/u);
    assert.match(html, /\/api\/uc02\/operations\//u);
    assert.match(html, /Idempotency-Key/u);
  } finally {
    try {
      await proxy?.close();
    } finally {
      await new Promise<void>((resolve, reject) => upstream.close(error => (error ? reject(error) : resolve())));
    }
  }
});
