import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext, Script } from 'node:vm';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { WORKSPACE_UI_SCRIPT } from '../../../src/runtime/workspace-ui-script.ts';
import { renderWorkspaceUiHtml } from '../../../src/runtime/workspace-ui-html.ts';

const token = 'controlled-routing-test-token';

test('build-free client route requests retain methods, escaped paths and bodies', async () => {
  const script = /<script>([\s\S]*?)<\/script>/u.exec(renderWorkspaceUiHtml())?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script), 'the full inline browser script parses without a build');
  const requests: { path: string; method: string; body?: string }[] = [];
  const storage = { getItem: () => null };
  await runInNewContext(
    WORKSPACE_UI_SCRIPT +
      `
    (async function () {
      await runUc06Review("criteria", "HEAD~1");
      await recoverUc04Review({ binding: { taskId: "task", workspaceId: "workspace", repositoryId: "repo", headRevisionDigest: "head", diffDigest: "diff" }, authority: { owner: "owner" } });
      await runUc04TaskAction("task /?", "resume");
      await routeApi("questionTurn", { sessionId: "session/1", taskId: "task?2" }, { question: "why" });
      await routeApi("files", { path: "docs/a & b.md" });
      await routeApi("artifact", { id: "a/b" });
    })()
  `,
    {
      localStorage: storage,
      sessionStorage: storage,
      document: { getElementById: () => null },
      renderAll: () => undefined,
      fetch: async (path: string, options: { method: string; body?: string }) => {
        requests.push({ path, ...options });
        return { ok: true, json: async () => ({ ok: true, result: {} }) };
      },
    },
  );
  assert.deepEqual(
    requests.map(({ path, method, body }) => ({ path, method, body })),
    [
      { path: '/api/uc06/review', method: 'POST', body: '{"criteria":"criteria","gitRange":"HEAD~1"}' },
      {
        path: '/api/uc04/recover',
        method: 'POST',
        body: '{"taskId":"task","workspaceId":"workspace","repositoryId":"repo","headRevisionDigest":"head","diffDigest":"diff","expectedAuthority":{"owner":"owner"}}',
      },
      { path: '/api/uc04/tasks/task%20%2F%3F/resume', method: 'POST', body: '{}' },
      { path: '/api/uc04/status', method: 'GET', body: undefined },
      { path: '/api/uc02/sessions/session%2F1/tasks/task%3F2/turns', method: 'POST', body: '{"question":"why"}' },
      { path: '/api/uc04/files?path=docs%2Fa%20%26%20b.md', method: 'GET', body: undefined },
      { path: '/api/artifacts/a%2Fb', method: 'GET', body: undefined },
    ],
  );
});

test('standalone routing retains local review refusal and unconfigured upstream errors', async () => {
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0 });
  try {
    const review = await fetch(ui.url + '/api/uc06/review', { method: 'POST', headers: { 'x-operator-token': token, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(review.status, 503);
    assert.deepEqual(await review.json(), {
      ok: false,
      error: { code: 'REVIEW_ROUTE_UNCONFIGURED', message: 'Run review through an admitted UC-03 workflow. This workspace has no bound reviewer authority, accounting or verification context.' },
    });
    for (const [path, status, body] of [
      ['/api/catalog', 503, { ok: false, error: { code: 'UPSTREAM_UNCONFIGURED', message: 'UC-03 console target not configured; use UC-06 Review or UC-04 Recovery.' } }],
      ['/api/uc02/sessions', 503, { ok: false, error: 'UPSTREAM_UNCONFIGURED' }],
      ['/classic', 404, { ok: false, error: { code: 'CLASSIC_UNAVAILABLE', message: 'Classic console requires --target or --host.' } }],
    ] as const) {
      const response = await fetch(ui.url + path, { headers: { 'x-operator-token': token } });
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), body);
    }
  } finally {
    await ui.close();
  }
});

test('routing preserves local refusals and forwards each proxy request exactly once', async () => {
  const forwarded: { method: string | undefined; path: string | undefined; body: string }[] = [];
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    forwarded.push({ method: req.method, path: req.url, body });
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end('{"upstream":"refused"}');
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  assert.ok(address && typeof address !== 'string');
  const storeRoot = await mkdtemp(join(tmpdir(), 'workspace-routing-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${address.port}`, token, port: 0, storeRoot });
  try {
    const cases = [
      ['POST', '/api/uc06/review?case=1', '{}', 409, '{"upstream":"refused"}', true],
      ['POST', '/api/uc04/recover', '{}', 400, '{"ok":false,"error":{"code":"INVALID_RECOVERY_REQUEST","message":"Request must contain a valid candidate binding and expected authority."}}', false],
      ['POST', '/api/uc04/tasks/missing/pause', '{}', 404, '{"ok":false,"error":{"code":"TASK_NOT_FOUND","message":"Task not found in local storage."}}', false],
      ['GET', '/api/uc06/review', undefined, 404, '{"ok":false,"error":{"code":"NOT_FOUND","message":"Route not found: /api/uc06/review"}}', false],
      ['POST', '/api/uc04/unknown', '{}', 404, '{"ok":false,"error":{"code":"NOT_FOUND","message":"Route not found: /api/uc04/unknown"}}', false],
      ['POST', '/classic', '{}', 405, '{"ok":false,"error":{"code":"METHOD_NOT_ALLOWED","message":"Classic document navigation accepts GET or HEAD."}}', false],
      ['GET', '/unknown', undefined, 404, '{"ok":false,"error":{"code":"NOT_FOUND","message":"Route not found: /unknown"}}', false],
      ['POST', '/api/unknown?case=2', '{"input":1}', 409, '{"upstream":"refused"}', true],
      ['GET', '/classic', undefined, 409, '{"upstream":"refused"}', true],
    ] as const;
    for (const [method, path, body, status, responseBody, proxy] of cases) {
      const before = forwarded.length;
      const response = await fetch(ui.url + path, { method, headers: { 'x-operator-token': token, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body }) });
      assert.equal(response.status, status, path);
      assert.equal(await response.text(), responseBody, path);
      assert.equal(forwarded.length - before, proxy ? 1 : 0, path);
      if (proxy) assert.deepEqual(forwarded.at(-1), { method, path: path === '/classic' ? '/' : path, body: body ?? '' });
    }
    const before = forwarded.length;
    const denied = await fetch(ui.url + '/api/uc06/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(denied.status, 401);
    assert.deepEqual(await denied.json(), { ok: false, error: { code: 'OPERATOR_TOKEN_REQUIRED', message: 'Workspace request admission refused.' } });
    assert.equal(forwarded.length, before);
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    const failed = await fetch(ui.url + '/api/uc06/review', { method: 'POST', headers: { 'x-operator-token': token, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), { ok: false, error: { code: 'UPSTREAM_UNREACHABLE', message: 'The configured console could not complete the request.' } });
    assert.equal(forwarded.length, before);
  } finally {
    await ui.close();
    if (upstream.listening) await new Promise<void>(resolve => upstream.close(() => resolve()));
    await rm(storeRoot, { recursive: true, force: true });
  }
});
