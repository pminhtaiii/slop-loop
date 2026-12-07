import assert from 'node:assert/strict';
import { createServer } from 'node:http';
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
  const address = upstream.address();
  assert.ok(address && typeof address === 'object');
  const target = 'http://127.0.0.1:' + address.port;
  const proxy = await startWorkspaceUiServer({ targetUrl: target, token: 'controlled-proxy-token', port: 0 });
  try {
    for (const headers of [
      { 'Content-Type': 'application/json' },
      { Origin: 'https://untrusted.invalid', 'Content-Type': 'application/json' },
      { Origin: proxy.url, 'Content-Type': 'text/plain' },
      { Origin: proxy.url, 'Content-Type': 'application/json-invalid' },
      { Origin: 'http://untrusted.invalid', Host: 'untrusted.invalid', 'Content-Type': 'application/json' },
    ]) {
      const response = await fetch(proxy.url + '/api/uc02/sessions', { method: 'POST', headers, body: '{}' });
      await response.text();
      assert.ok([403, 415].includes(response.status), String(response.status));
      assert.equal(effects, 0);
    }
    const allowed = await fetch(proxy.url + '/api/uc02/sessions', { method: 'POST', headers: { Origin: proxy.url, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(allowed.status, 202);
    assert.deepEqual(await allowed.json(), { origin: target });
    assert.equal(effects, 1);
  } finally {
    await proxy.close();
    await new Promise<void>((resolve, reject) => upstream.close(error => (error ? reject(error) : resolve())));
  }
});
