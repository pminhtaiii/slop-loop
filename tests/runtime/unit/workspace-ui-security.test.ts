import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const OPERATOR_TOKEN = 'controlled-workspace-operator';

test('classic document navigation needs no token and forwards no operator authority', async () => {
  const calls: { method: string | undefined; path: string | undefined; token: string | string[] | undefined }[] = [];
  const upstream = createServer((req, res) => {
    calls.push({ method: req.method, path: req.url, token: req.headers['x-operator-token'] });
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>Operator token form</body></html>');
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  assert.ok(address && typeof address === 'object');
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${address.port}`, token: OPERATOR_TOKEN, port: 0 });
  try {
    const document = await fetch(`${ui.url}/classic`);
    assert.equal(document.status, 200, 'native link navigation has no sessionStorage token header');
    assert.match(await document.text(), /Operator token form/u);
    const head = await fetch(`${ui.url}/classic`, { method: 'HEAD', headers: { Origin: ui.url, 'x-operator-token': OPERATOR_TOKEN } });
    assert.equal(head.status, 200);
    assert.deepEqual(calls, [
      { method: 'GET', path: '/', token: undefined },
      { method: 'HEAD', path: '/', token: undefined },
    ]);
    const foreign = await fetch(`${ui.url}/classic`, { headers: { Origin: 'http://attacker.invalid' } });
    assert.equal(foreign.status, 403);
    const mutation = await fetch(`${ui.url}/classic`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(mutation.status, 405);
    const api = await fetch(`${ui.url}/api/catalog`);
    assert.equal(api.status, 401, 'loading the document does not authorize its API requests');
    assert.equal(calls.length, 2);
  } finally {
    await ui.close();
    await new Promise<void>((resolve, reject) => upstream.close(error => (error ? reject(error) : resolve())));
  }
});

test('workspace refuses a spoofed Host with matching hostile Origin before local storage access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-security-'));
  const storeRoot = join(directory, 'store');
  const ui = await startWorkspaceUiServer({ standalone: true, token: OPERATOR_TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const target = new URL(ui.url);
    const response = await new Promise<{ readonly status: number; readonly body: string }>((resolve, reject) => {
      const req = request(
        {
          hostname: target.hostname,
          port: target.port,
          path: '/api/uc04/status',
          headers: { Host: 'attacker.invalid', Origin: 'http://attacker.invalid', 'x-operator-token': OPERATOR_TOKEN },
        },
        res => {
          let body = '';
          res.on('data', chunk => {
            body += String(chunk);
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.once('error', reject);
      req.end();
    });
    assert.equal(response.status, 403);
    assert.match(response.body, /FORBIDDEN_HOST/u);
    assert.equal(existsSync(storeRoot), false, 'refused request cannot initialize the local store');
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('workspace authenticates proxy callers before rewriting Origin or forwarding operator authority', async () => {
  let upstreamCalls = 0;
  const upstream = createServer((req, res) => {
    upstreamCalls++;
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ origin: req.headers.origin, token: req.headers['x-operator-token'] }));
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  assert.ok(address && typeof address === 'object');
  const targetUrl = `http://127.0.0.1:${address.port}`;
  const ui = await startWorkspaceUiServer({ targetUrl, token: OPERATOR_TOKEN, port: 0 });
  try {
    const refusals: readonly (readonly [Record<string, string>, number])[] = [
      [{}, 401],
      [{ 'x-operator-token': 'wrong-operator' }, 401],
      [{ Origin: 'http://attacker.invalid', 'x-operator-token': OPERATOR_TOKEN }, 403],
      [{ Origin: 'null', 'x-operator-token': OPERATOR_TOKEN }, 403],
    ];
    for (const [headers, status] of refusals) {
      const response = await fetch(`${ui.url}/api/experiments`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(response.status, status);
      assert.equal(upstreamCalls, 0, 'refused callers must not reach the upstream');
    }
    for (const headers of [{ 'x-operator-token': OPERATOR_TOKEN }, { 'x-operator-token': OPERATOR_TOKEN, Origin: ui.url }]) {
      const response = await fetch(`${ui.url}/api/experiments`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { readonly origin?: string; readonly token: string };
      assert.equal(body.token, OPERATOR_TOKEN);
      assert.equal(body.origin, headers.Origin === undefined ? undefined : targetUrl);
    }
    assert.equal(upstreamCalls, 2, 'authenticated CLI and same-origin browser each forward once');
  } finally {
    await ui.close();
    await new Promise<void>((resolve, reject) => upstream.close(error => (error ? reject(error) : resolve())));
  }
});

test('workspace refuses unbound UC06 review before provider dispatch or evidence persistence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-review-refusal-'));
  const storeRoot = join(directory, 'store');
  let providerCalls = 0;
  const previousKey = process.env['OPENROUTER_API_KEY'];
  process.env['OPENROUTER_API_KEY'] = 'controlled-ui-provider-key';
  const fetchProvider: typeof globalThis.fetch = async () => {
    providerCalls++;
    throw new Error('Unbound review must not dispatch any provider');
  };
  const ui = await startWorkspaceUiServer({ standalone: true, token: OPERATOR_TOKEN, port: 0, repoRoot: directory, storeRoot, fetch: fetchProvider });
  try {
    const response = await fetch(`${ui.url}/api/uc06/review`, {
      method: 'POST',
      headers: { 'x-operator-token': OPERATOR_TOKEN, 'Content-Type': 'application/json', Origin: ui.url },
      body: JSON.stringify({ diff: '--- a/src/app.py\n+++ b/src/app.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\n', taskId: 'task-existing-paused', authority: { epoch: 1 } }),
    });
    assert.equal(response.status, 503);
    assert.match(await response.text(), /REVIEW_ROUTE_UNCONFIGURED/u);
    assert.equal(providerCalls, 0);
    assert.equal(existsSync(storeRoot), false, 'refused review must not persist fabricated authority or findings');
  } finally {
    await ui.close();
    if (previousKey === undefined) delete process.env['OPENROUTER_API_KEY'];
    else process.env['OPENROUTER_API_KEY'] = previousKey;
    await rm(directory, { recursive: true, force: true });
  }
});

test('workspace local status and task mutations require token admission without creating storage on refusal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-local-auth-'));
  const storeRoot = join(directory, 'store');
  const ui = await startWorkspaceUiServer({ standalone: true, token: OPERATOR_TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const status = await fetch(`${ui.url}/api/uc04/status`);
    assert.equal(status.status, 401);
    const mutation = await fetch(`${ui.url}/api/uc04/tasks/task-control/pause`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(mutation.status, 401);
    const malformedMedia = await fetch(`${ui.url}/api/uc04/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json-invalid', 'x-operator-token': OPERATOR_TOKEN },
      body: '{}',
    });
    assert.equal(malformedMedia.status, 415);
    assert.equal(existsSync(storeRoot), false);
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});
