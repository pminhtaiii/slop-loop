/** Controlled public HTTP regressions for workspace proxy and instance configuration. */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { buildControlledHostConfiguration } from '../support/uc03/controlled-console-assembly.ts';

const TOKEN = 'controlled-workspace-boundary-token';
const HEADERS = { 'x-operator-token': TOKEN };

async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
}

test('proxy terminates a committed partial response when upstream aborts', async () => {
  const upstream = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '100' });
    res.write('partial');
    setTimeout(() => res.destroy(), 20);
  });
  const ui = await startWorkspaceUiServer({ targetUrl: await listen(upstream), token: TOKEN, port: 0 });
  try {
    const result = await new Promise<{ status: number; body: string; aborted: boolean }>((resolve, reject) => {
      let completed = false;
      const req = request(`${ui.url}/api/catalog`, { headers: HEADERS }, response => {
        let body = '';
        response.on('data', (chunk: Buffer) => {
          body += chunk.toString();
        });
        response.on('error', () => undefined);
        response.on('close', () => {
          completed = true;
          resolve({ status: response.statusCode ?? 0, body, aborted: response.aborted });
        });
      });
      const deadline = setTimeout(() => {
        if (!completed) {
          req.destroy();
          reject(new assert.AssertionError({ message: 'DOWNSTREAM_PARTIAL_RESPONSE_DID_NOT_TERMINATE', actual: 'pending', expected: 'closed', operator: 'strictEqual' }));
        }
      }, 3_000);
      req.on('close', () => clearTimeout(deadline));
      req.on('error', reject);
      req.end();
    });
    assert.equal(result.status, 200);
    assert.equal(result.body, 'partial');
    assert.equal(result.aborted, true, 'an incomplete response must close rather than claim successful EOF');
  } finally {
    await ui.close();
    await close(upstream);
  }
});

test('proxy reports pre-header failure502 and preserves complete responses', async () => {
  const upstream = createServer((req, res) => {
    if (req.url === '/api/abort') req.socket.destroy();
    else res.end('complete');
  });
  const ui = await startWorkspaceUiServer({ targetUrl: await listen(upstream), token: TOKEN, port: 0 });
  try {
    const failed = await fetch(`${ui.url}/api/abort`, { headers: HEADERS });
    assert.equal(failed.status, 502);
    assert.equal(((await failed.json()) as { error: { code: string } }).error.code, 'UPSTREAM_UNREACHABLE');
    const complete = await fetch(`${ui.url}/api/catalog`, { headers: HEADERS });
    assert.equal(complete.status, 200);
    assert.equal(await complete.text(), 'complete');
  } finally {
    await ui.close();
    await close(upstream);
  }
});

test('workspace rejects non-ASCII tokens before listening and transports printable ASCII', async () => {
  for (const token of ['local-🔑', 'local-é', 'local-\u007f', 'local-\t', 'local token']) {
    await assert.rejects(
      startWorkspaceUiServer({ standalone: true, token, port: 0 }).then(async ui => {
        await ui.close();
      }),
      /WORKSPACE_OPERATOR_TOKEN_REQUIRED/u,
    );
  }
  const token = 'ascii-!#$%&()*+,-./:;<=>?@[]^_`{|}~';
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0 });
  try {
    const response = await fetch(`${ui.url}/api/catalog`, { headers: { 'x-operator-token': token } });
    assert.equal(response.status, 503, 'ASCII token reaches authenticated standalone refusal');
  } finally {
    await ui.close();
  }
});

test('embedded startup failure leaves operator environment unchanged across retries', async () => {
  const previous = process.env['UC03_CONSOLE_OPERATOR_TOKEN'];
  delete process.env['UC03_CONSOLE_OPERATOR_TOKEN'];
  try {
    for (const token of ['controlled-instance-token-A', 'controlled-instance-token-B']) {
      await assert.rejects(startWorkspaceUiServer({ hostPath: 'missing-controlled-host.json', token, port: 0 }), /EMBEDDED_CONSOLE_FAILED/u);
      assert.equal(process.env['UC03_CONSOLE_OPERATOR_TOKEN'], undefined, 'startup must not publish its instance capability process-wide');
    }
  } finally {
    if (previous === undefined) delete process.env['UC03_CONSOLE_OPERATOR_TOKEN'];
    else process.env['UC03_CONSOLE_OPERATOR_TOKEN'] = previous;
  }
});

test('concurrent embedded workspaces isolate tokens through startup and close', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-instance-'));
  const hostPath = join(directory, 'host.json');
  const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  const assembly = fileURLToPath(new URL(`../support/uc03/controlled-console-assembly${extension}`, import.meta.url));
  const wrapper = join(directory, 'readonly-host.mjs');
  // Only a protected read is exposed; accidental mutation dispatch fails the fixture.
  await writeFile(
    wrapper,
    `
    import { createHostAssembly as base } from ${JSON.stringify(pathToFileURL(assembly).href)};
    export function createHostAssembly() {
      const original = base();
      return { ...original, console: input => ({ ...original.console(input), uc01: {
        getTriage: () => ({ ok: false, status: 'not-found', reasonCode: 'CONTROLLED_TRIAGE_MISSING' }),
        startTriage: () => { throw new Error('UNEXPECTED_TRIAGE_MUTATION'); },
        answerTriage: () => { throw new Error('UNEXPECTED_TRIAGE_MUTATION'); }
      } }) };
    }
  `,
  );
  await writeFile(hostPath, JSON.stringify(buildControlledHostConfiguration(wrapper)));
  const previous = process.env['UC03_CONSOLE_OPERATOR_TOKEN'];
  delete process.env['UC03_CONSOLE_OPERATOR_TOKEN'];
  const instances: Awaited<ReturnType<typeof startWorkspaceUiServer>>[] = [];
  try {
    const tokens = ['controlled-instance-token-A', 'controlled-instance-token-B'];
    const started = await Promise.allSettled(tokens.map(token => startWorkspaceUiServer({ hostPath, token, port: 0 })));
    for (const result of started) if (result.status === 'fulfilled') instances.push(result.value);
    assert.equal(
      started.every(result => result.status === 'fulfilled'),
      true,
      'both independent embedded instances must start',
    );
    assert.equal(process.env['UC03_CONSOLE_OPERATOR_TOKEN'], undefined);
    for (const [index, ui] of instances.entries()) {
      const own = await fetch(`${ui.url}/api/catalog`, { headers: { 'x-operator-token': tokens[index] ?? '' } });
      assert.equal(own.status, 200, 'proxy and embedded listener agree on their own instance token');
      const protectedRead = await fetch(`${ui.url}/api/uc01/triage/missing`, { headers: { 'x-operator-token': tokens[index] ?? '' } });
      assert.equal(protectedRead.status, 404, 'instance token must reach the protected upstream read');
      assert.deepEqual(await protectedRead.json(), { ok: false, error: 'CONTROLLED_TRIAGE_MISSING' });
      const directDenied = await fetch(`${ui.targetUrl}/api/uc01/triage/missing`, { headers: { 'x-operator-token': tokens[1 - index] ?? '' } });
      assert.equal(directDenied.status, 403, 'other instance token must not authorize the embedded listener');
      assert.deepEqual(await directDenied.json(), { ok: false, error: 'FORBIDDEN_TOKEN' });
      const other = await fetch(`${ui.url}/api/catalog`, { headers: { 'x-operator-token': tokens[1 - index] ?? '' } });
      assert.equal(other.status, 401);
      await ui.close();
    }
    instances.length = 0;
    assert.equal(process.env['UC03_CONSOLE_OPERATOR_TOKEN'], undefined, 'close leaves ambient operator configuration untouched');
    process.env['UC03_CONSOLE_OPERATOR_TOKEN'] = 'configured-operator-token';
    await assert.rejects(startWorkspaceUiServer({ hostPath, token: TOKEN, port: 0 }), /EMBEDDED_OPERATOR_TOKEN_MISMATCH/u);
    assert.equal(process.env['UC03_CONSOLE_OPERATOR_TOKEN'], 'configured-operator-token');
  } finally {
    await Promise.all(instances.map(ui => ui.close()));
    if (previous === undefined) delete process.env['UC03_CONSOLE_OPERATOR_TOKEN'];
    else process.env['UC03_CONSOLE_OPERATOR_TOKEN'] = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
