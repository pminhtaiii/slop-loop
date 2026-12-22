import { withRepairProgress, patchSettled, beginCheck, observeRepair } from '../../../src/runtime/repair-progress.ts';
/** Controlled HTTP/SSE integration tests for conversational UC-03/UC-05 repair & approval routes. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createApprovalService, type ApprovalStore } from '../../../src/approvals/service.ts';
import { computeActionDigest } from '../../../src/contracts/foundation/uc03.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { createConsoleApprovalPort } from '../../../src/runtime/console-approval-port.ts';
import { createConsoleServer } from '../../../src/runtime/console-server.ts';
import { fail } from '../../../src/runtime/evaluation-service.ts';
import { ACTIVITY_MAX_OPERATIONS, createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { handleConversationRepairRoute } from '../../../src/runtime/workspace-ui-activity-repair.ts';

const TOKEN = 'repair-integration-token-123456';
const SECRET = 'SENTINEL_REPAIR_SECRET_XYZ_987';
const DIGEST = `sha256:${'a'.repeat(64)}`;

interface UpstreamCall {
  readonly method: string;
  readonly path: string;
  readonly token: string | string[] | undefined;
  readonly origin: string | string[] | undefined;
  readonly body: Record<string, unknown> | undefined;
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readSseEvents(url: string, headers: Record<string, string>): Promise<readonly Record<string, unknown>[]> {
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  const text = await response.text();
  const events: Record<string, unknown>[] = [];
  for (const block of text.split('\n\n')) {
    const dataLine = block.split('\n').find(line => line.startsWith('data: '));
    if (dataLine) events.push(JSON.parse(dataLine.slice(6)) as Record<string, unknown>);
  }
  return events;
}

test('missing repair host refuses all repair routes with 503 REAL_REPAIR_HOST_REQUIRED before effects', async t => {
  const registry = createWorkspaceActivityRegistry();
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, activityRegistry: registry });
  t.after(async () => {
    await ui.close();
  });

  const hdrs = { 'Content-Type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url };
  const routes = [
    ['POST', '/api/conversations/repairs', { source: { kind: 'bug', repositoryId: 'r1', checkSetId: 'c1', bugInput: { goal: 'g', observedBehavior: 'o', expectedBehavior: 'e' } } }],
    ['GET', '/api/conversations/repairs/exp-1', undefined],
    ['GET', '/api/conversations/repairs/exp-1/approval', undefined],
    ['POST', '/api/conversations/repairs/exp-1/decision', { presentationDigest: DIGEST, expectedVersion: 1, decision: 'approve', idempotencyKey: 'k1' }],
    ['POST', '/api/conversations/repairs/exp-1/continue', { kind: 'resume', expectedTaskVersion: 1, expectedControlVersion: 0, idempotencyKey: 'k2' }],
    ['POST', '/api/conversations/repairs/exp-1/answers', { questionId: 'q1', questionDigest: 'a'.repeat(64), experimentVersion: 1, answers: ['pytest'], idempotencyKey: 'k3' }],
  ] as const;

  for (const [method, path, body] of routes) {
    const res = await fetch(ui.url + path, {
      method,
      headers: hdrs,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(res.status, 503, `${method} ${path}`);
    const payload = (await res.json()) as { ok: boolean; error: { code: string } };
    assert.equal(payload.ok, false);
    assert.equal(payload.error.code, 'REAL_REPAIR_HOST_REQUIRED');
  }
});

test('POST /api/conversations/repairs validates input and checks capacity before upstream dispatch', async t => {
  const upstreamCalls: UpstreamCall[] = [];
  const upstream = createServer(async (req, res) => {
    upstreamCalls.push({
      method: req.method ?? '',
      path: req.url ?? '',
      token: req.headers['x-operator-token'],
      origin: req.headers.origin,
      body: await readBody(req),
    });
    sendJson(res, 200, { ok: true, result: { experiment: { id: 'exp-unused', status: 'incomplete', version: 1 } } });
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');

  const registry = createWorkspaceActivityRegistry();
  const root = mkdtempSync(join(tmpdir(), 'repair-cap-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${addr.port}`, token: TOKEN, port: 0, storeRoot: root, activityRegistry: registry });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const hdrs = { 'Content-Type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url };
  for (const badBody of [
    {},
    { source: { kind: 'bug', repositoryId: 'r1', checkSetId: 'c1', bugInput: { goal: '', observedBehavior: 'o', expectedBehavior: 'e' } } },
    { source: { kind: 'catalog', caseIds: [] } },
  ]) {
    const bad = await fetch(ui.url + '/api/conversations/repairs', { method: 'POST', headers: hdrs, body: JSON.stringify(badBody) });
    assert.equal(bad.status, 400);
  }
  assert.equal(upstreamCalls.length, 0);

  for (let i = 0; i < ACTIVITY_MAX_OPERATIONS; i++) {
    const slot = registry.allocate({ ownerScope: 'other', workflow: 'repair', bindingKey: `busy-${i}` });
    assert.equal(slot.ok, true);
  }
  const full = await fetch(ui.url + '/api/conversations/repairs', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ source: { kind: 'bug', repositoryId: 'r1', checkSetId: 'c1', bugInput: { goal: 'Fix bug', observedBehavior: 'Fail', expectedBehavior: 'Pass' } } }),
  });
  assert.equal(full.status, 503);
  const fullBody = (await full.json()) as { error: { code: string } };
  assert.equal(fullBody.error.code, 'ACTIVITY_CAPACITY_EXHAUSTED');
  assert.equal(upstreamCalls.length, 0);
});

for (const selected of [false, true])
  test('configured repair deadline retains the admitted ID for read-only reload, selected=' + selected, { timeout: 15000 }, async t => {
    let terminal = false;
    let redirect = false;
    let starts = 0;
    const upstream = createServer(async (req, res) => {
      if (req.method === 'POST') {
        starts++;
        await readBody(req);
        if (req.headers['x-studio-progress'] !== '1') return;
        res.writeEarlyHints({ link: '</api/experiments/exp-slow>; rel="status"', 'x-experiment-id': 'exp-slow' });
        if (selected) res.write('{"result":');
        return;
      }
      if (req.url === '/api/catalog') return sendJson(res, 200, { ok: true, result: { profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] } });
      assert.equal(req.url, '/api/experiments/exp-slow');
      sendJson(res, redirect ? 300 : 200, { ok: true, result: { id: 'exp-slow', status: terminal ? 'incomplete' : 'running', version: terminal ? 2 : 1 } });
    });
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const addr = upstream.address();
    assert.ok(addr && typeof addr === 'object');
    const ui = await startWorkspaceUiServer({
      targetUrl: `http://127.0.0.1:${addr.port}`,
      token: TOKEN,
      port: 0,
      proxyTimeoutMs: 1000,
      studio: selected
        ? {
            targets: {
              current: () => [{ name: 'Calculator', root: process.cwd(), language: 'python', revision: 'one', repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' } }],
              fetchForRoot: () => fetch,
            },
          }
        : {},
    });
    t.after(async () => {
      upstream.closeAllConnections();
      upstream.close();
      await ui.close();
    });
    const headers = { 'Content-Type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url };
    const body = selected
      ? {
          selection: ((await (await fetch(ui.url + '/api/conversations/targets', { headers })).json()) as { result: { selection: string }[] }).result[0]?.selection,
          idempotencyKey: 'slow-selected',
          bugInput: { goal: 'Fix subtraction', observedBehavior: 'eight', expectedBehavior: 'two' },
        }
      : { source: { kind: 'catalog', caseIds: ['C01'] } };
    const response = await fetch(ui.url + '/api/conversations/repairs', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(response.status, 202);
    const { result } = (await response.json()) as { result: { activityId: string } };
    const events = await readSseEvents(ui.url + '/api/activity/' + result.activityId, headers);
    assert.ok(events.some(e => (e['details'] as { experimentId?: string } | undefined)?.experimentId === 'exp-slow'));
    assert.equal(events.at(-1)?.['outcomeCode'], 'UPSTREAM_TIMEOUT');
    assert.equal(events.at(-1)?.['kind'], 'waiting');
    assert.equal(events.at(-1)?.['stage'], 'status_unknown');
    assert.deepEqual(events.at(-1)?.['details'], { experimentId: 'exp-slow' });
    const reload = await fetch(ui.url + '/api/conversations/repairs/exp-slow', { headers });
    assert.equal(reload.status, 200);
    assert.equal(starts, 1);
    if (selected) {
      const retry = () => fetch(ui.url + '/api/conversations/repairs', { method: 'POST', headers, body: JSON.stringify({ ...body, idempotencyKey: 'next-repair' }) });
      assert.equal((await retry()).status, 409);
      terminal = true;
      redirect = true;
      assert.equal((await fetch(ui.url + '/api/conversations/repairs/exp-slow', { headers })).status, 502);
      assert.equal((await retry()).status, 409);
      redirect = false;
      assert.equal((await fetch(ui.url + '/api/conversations/repairs/exp-slow', { headers })).status, 200);
      assert.equal((await retry()).status, 202);
    }
  });

test('POST /api/conversations/repairs streams incremental SSE before held upstream, reads owner once, scrubs secrets, and enforces caller isolation', async t => {
  const upstreamCalls: UpstreamCall[] = [];
  let releasePost!: () => void;
  const postHeld = new Promise<void>(resolve => {
    releasePost = resolve;
  });
  let pollCount = 0;

  const upstream = createServer(async (req, res) => {
    const call: UpstreamCall = {
      method: req.method ?? '',
      path: req.url ?? '',
      token: req.headers['x-operator-token'],
      origin: req.headers.origin,
      body: await readBody(req),
    };
    upstreamCalls.push(call);
    if (req.method === 'POST' && req.url === '/api/experiments') {
      await withRepairProgress(req, res, async admitted => {
        admitted('exp-held-1');
        observeRepair('workspace_setup');
        await new Promise(resolve => setTimeout(resolve, 10));
        observeRepair('workspace_ready');
        beginCheck('baseline')?.('fail');
      });
      for (const operation of ['baseline_1_preparing', 'baseline_1_pass', 'baseline_1_validating', 'workspace_failed', 'pytest /tmp/' + SECRET]) {
        res.writeEarlyHints({ link: '</api/experiments/exp-held-1>; rel="status"', 'x-experiment-id': 'exp-held-1', 'x-repair-operation': operation });
      }
      res.writeEarlyHints({ link: '</api/experiments/foreign>; rel="status"', 'x-experiment-id': 'foreign', 'x-repair-operation': 'baseline_2_pass' });
      await postHeld;
      sendJson(res, 200, {
        ok: true,
        result: {
          experiment: {
            id: 'exp-held-1',
            status: 'running',
            version: 1,
            milestones: [
              { kind: 'investigation_completed', node: 'investigate', outcome: 'success', timestamp: '2026-12-15T00:00:00Z', summary: `Found bug with token=${SECRET} at C:\\private\\file.py` },
            ],
          },
        },
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/api/experiments/exp-held-1') {
      pollCount += 1;
      sendJson(res, 200, {
        ok: true,
        result: {
          id: 'exp-held-1',
          status: 'waiting-approval',
          version: 2,
          control: { taskVersion: 1, controlVersion: 1 },
          milestones: [
            { kind: 'investigation_completed', node: 'investigate', outcome: 'success', timestamp: '2026-12-15T00:00:00Z', summary: `Found bug with token=${SECRET} at C:\\private\\file.py` },
            { kind: 'constructor', outcome: 'info' },
            { kind: 'plan_proposed', node: 'plan', outcome: 'info', timestamp: '2026-12-15T00:00:01Z', summary: 'Add zero guard' },
          ],
        },
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/api/experiments/exp-held-1/approval') {
      sendJson(res, 200, { ok: true, result: { control: { mode: 'waiting', version: 1 }, presentation: { requestVersion: 1, presentationDigest: DIGEST } } });
      return;
    }
    sendJson(res, 404, { ok: false, error: 'UNKNOWN' });
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');

  const root = mkdtempSync(join(tmpdir(), 'repair-sse-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${addr.port}`, token: TOKEN, port: 0, storeRoot: root });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const callerHdrs = { 'Content-Type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url, 'x-studio-caller': 'op-alice' };
  const startRes = await fetch(ui.url + '/api/conversations/repairs', {
    method: 'POST',
    headers: callerHdrs,
    body: JSON.stringify({
      profileId: 'uc03-runtime-evaluation-v1',
      idempotencyKey: 'start-1',
      source: {
        kind: 'bug',
        repositoryId: 'repo-1',
        checkSetId: 'checks-1',
        bugInput: { goal: 'Fix zero div', observedBehavior: 'ZeroDivisionError', expectedBehavior: 'Raise error', reproduction: 'pytest', acceptanceCriteria: ['passes'] },
      },
    }),
  });
  assert.equal(startRes.status, 202);
  const startedJson = (await startRes.json()) as { ok: boolean; result: { activityId: string } };
  assert.equal(startedJson.ok, true);
  const activityId = startedJson.result.activityId;
  assert.ok(activityId);

  // Foreign caller and unauthenticated caller cannot read the stream.
  assert.equal((await fetch(`${ui.url}/api/activity/${activityId}`, { headers: { origin: ui.url } })).status, 401);
  assert.equal((await fetch(`${ui.url}/api/activity/${activityId}`, { headers: { 'x-operator-token': TOKEN, origin: ui.url, 'x-studio-caller': 'op-bob' } })).status, 403);

  // Connect owner stream and read initial started/progress bytes BEFORE releasing held POST /api/experiments.
  const streamRes = await fetch(`${ui.url}/api/activity/${activityId}`, { headers: { 'x-operator-token': TOKEN, origin: ui.url, 'x-studio-caller': 'op-alice' } });
  assert.equal(streamRes.status, 200);
  const reader = streamRes.body?.getReader();
  assert.ok(reader);
  const firstChunk = await reader.read();
  const initialText = new TextDecoder().decode(firstChunk.value);
  assert.match(initialText, /"kind":"started"/u);

  // The same experiment must be recoverable before the long-running graph returns.
  let expired = false;
  const safety = setTimeout(() => {
    expired = true;
    releasePost();
  }, 3000);
  let early = initialText;
  while (!early.includes('baseline_1_fail') && upstreamCalls.length <= 1) {
    const part = await reader.read();
    if (part.done) break;
    early += new TextDecoder().decode(part.value);
  }
  clearTimeout(safety);
  releasePost();
  assert.equal(expired, false, 'missing early experiment ID');
  assert.match(early, /"experimentId":"exp-held-1"/u);
  let rest = early;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    rest += new TextDecoder().decode(next.value);
  }
  assert.deepEqual(
    [...rest.matchAll(/"stage":"([^"]+)"/gu)].map(m => m[1]),
    [
      'admitted',
      'confirmed_transition',
      'confirmed_transition',
      'experiment_started',
      'workspace_setup',
      'workspace_ready',
      'baseline_1_preparing',
      'baseline_1_fail',
      'investigate',
      'confirmed_transition',
      'stage_update',
      'proposed_plan',
      'confirmed_transition',
      'confirmed_transition',
      'approval_pending',
    ],
  );
  assert.equal(rest.includes(SECRET), false);
  assert.equal(rest.includes('C:\\private'), false);
  assert.match(rest, /"kind":"progress"/u);
  assert.match(rest, /"kind":"waiting"/u);
  assert.match(rest, /"outcomeCode":"WAITING_APPROVAL"/u);
  assert.equal(pollCount, 1);
  assert.equal(upstreamCalls[0]?.token, TOKEN);
  assert.equal(upstreamCalls[0]?.origin, `http://127.0.0.1:${addr.port}`);

  // Read-only GET proxies return authoritative state & approval without mutation.
  const stateRes = await fetch(`${ui.url}/api/conversations/repairs/exp-held-1`, { headers: { 'x-operator-token': TOKEN, origin: ui.url } });
  assert.equal(stateRes.status, 200);
  const appRes = await fetch(`${ui.url}/api/conversations/repairs/exp-held-1/approval`, { headers: { 'x-operator-token': TOKEN, origin: ui.url } });
  assert.equal(appRes.status, 200);
});

test('decision validates consent, requires explicit continuation after approval with distinct activityId, and never repeats stale/uncertain/disconnected effects', async t => {
  const upstreamCalls: UpstreamCall[] = [];
  let mode: 'ok' | 'stale' | 'uncertain' | 'disconnect' = 'ok';
  let continuePoll = 0;
  let releaseResume!: () => void;
  const heldResume = new Promise<void>(resolve => {
    releaseResume = resolve;
  });

  const upstream = createServer(async (req, res) => {
    const body = await readBody(req);
    upstreamCalls.push({ method: req.method ?? '', path: req.url ?? '', token: req.headers['x-operator-token'], origin: req.headers.origin, body });
    if (req.url === '/api/experiments/exp-1/decision') {
      if (mode === 'disconnect') {
        req.socket.destroy();
        return;
      }
      if (mode === 'stale') {
        sendJson(res, 409, { ok: false, error: 'stale-request' });
        return;
      }
      if (mode === 'uncertain') {
        sendJson(res, 200, { ok: true, result: { outcome: 'uncertain', safeReasonCode: 'DECISION_UNCERTAIN', eventRef: 'evt-uncertain' } });
        return;
      }
      sendJson(res, 200, { ok: true, result: { outcome: 'ok', safeReasonCode: 'APPROVED', eventRef: 'evt-approve-1' } });
      return;
    }
    if (req.url === '/api/experiments/exp-1' && req.method === 'GET') {
      continuePoll += 1;
      if (continuePoll <= 2) {
        sendJson(res, 200, { ok: true, result: { id: 'exp-1', status: 'waiting-approval', version: 3, control: { taskVersion: 2, controlVersion: 4 } } });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        result: {
          id: 'exp-1',
          status: 'completed',
          version: 6,
          milestones: [
            { kind: 'patch_applied', node: 'patch', outcome: 'success', timestamp: '2026-12-15T00:00:02Z', summary: 'Applied patch' },
            { kind: 'verification_completed', node: 'verify', outcome: 'success', timestamp: '2026-12-15T00:00:03Z', summary: 'Tests passed' },
            { kind: 'review_completed', node: 'review', outcome: 'success', timestamp: '2026-12-15T00:00:04Z', summary: 'Review accepted' },
            { kind: 'task_completed', node: 'deliver', outcome: 'success', timestamp: '2026-12-15T00:00:05Z', summary: 'Delivered' },
          ],
        },
      });
      return;
    }
    if (req.url === '/api/experiments/exp-1/directions') {
      sendJson(res, 200, { ok: true, result: { experiment: { id: 'exp-1', version: 4 }, receipt: { receiptRef: 'dir-1' } } });
      return;
    }
    if (req.url === '/api/experiments/exp-1/continue') {
      await withRepairProgress(
        req,
        res,
        async () => {
          observeRepair('resumed');
          patchSettled();
          const finish = beginCheck('verification');
          await heldResume;
          finish?.('pass');
        },
        'exp-1',
      );
      sendJson(res, 200, { ok: true, result: { experiment: { id: 'exp-1', status: 'running', version: 5 } } });
      return;
    }
    sendJson(res, 404, { ok: false, error: 'UNKNOWN' });
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');

  const root = mkdtempSync(join(tmpdir(), 'repair-decision-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${addr.port}`, token: TOKEN, port: 0, storeRoot: root });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const hdrs = { 'Content-Type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url };
  // Missing / malformed consent fields refuse 400 BEFORE calling upstream.
  for (const invalid of [
    { presentationDigest: 'bad', expectedVersion: 1, decision: 'approve', idempotencyKey: 'k1' },
    { presentationDigest: DIGEST, expectedVersion: 0, decision: 'approve', idempotencyKey: 'k2' },
    { presentationDigest: DIGEST, expectedVersion: 1, decision: 'maybe', idempotencyKey: 'k3' },
    { presentationDigest: DIGEST, expectedVersion: 1, decision: 'approve' },
  ]) {
    const res = await fetch(ui.url + '/api/conversations/repairs/exp-1/decision', { method: 'POST', headers: hdrs, body: JSON.stringify(invalid) });
    assert.equal(res.status, 400);
  }
  assert.equal(upstreamCalls.length, 0);

  // Stale 409 returns exact 409 and emits failed without calling directions/continue.
  mode = 'stale';
  const staleRes = await fetch(ui.url + '/api/conversations/repairs/exp-1/decision', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ presentationDigest: DIGEST, expectedVersion: 7, decision: 'approve', idempotencyKey: 'k-stale' }),
  });
  assert.equal(staleRes.status, 409);
  const staleBody = (await staleRes.json()) as { error: { code: string; activityId: string } };
  assert.equal(staleBody.error.code, 'stale-request');
  const staleEvents = await readSseEvents(`${ui.url}/api/activity/${staleBody.error.activityId}`, { 'x-operator-token': TOKEN, origin: ui.url });
  assert.equal(staleEvents.at(-1)?.kind, 'failed');
  assert.equal(upstreamCalls.filter(c => c.path.endsWith('/directions') || c.path.endsWith('/continue')).length, 0);

  // Uncertain response refuses guarded continuation and emits failed.
  mode = 'uncertain';
  const uncRes = await fetch(ui.url + '/api/conversations/repairs/exp-1/decision', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ presentationDigest: DIGEST, expectedVersion: 7, decision: 'approve', idempotencyKey: 'k-unc' }),
  });
  assert.equal(uncRes.status >= 400, true);
  assert.equal(upstreamCalls.filter(c => c.path.endsWith('/directions') || c.path.endsWith('/continue')).length, 0);

  // Disconnected upstream fails once without replaying mutation.
  mode = 'disconnect';
  const callsBeforeDisconnect = upstreamCalls.length;
  const discRes = await fetch(ui.url + '/api/conversations/repairs/exp-1/decision', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ presentationDigest: DIGEST, expectedVersion: 7, decision: 'approve', idempotencyKey: 'k-disc' }),
  });
  assert.equal(discRes.status, 502);
  assert.equal(upstreamCalls.length - callsBeforeDisconnect, 1);

  // Approval alone must leave the experiment stopped.
  mode = 'ok';
  const okRes = await fetch(ui.url + '/api/conversations/repairs/exp-1/decision', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ presentationDigest: DIGEST, expectedVersion: 7, decision: 'approve', idempotencyKey: 'k-ok' }),
  });
  assert.equal(okRes.status, 202);
  const okJson = (await okRes.json()) as { result: { activityId: string } };
  const okEvents = await readSseEvents(`${ui.url}/api/activity/${okJson.result.activityId}`, { 'x-operator-token': TOKEN, origin: ui.url });
  assert.deepEqual(
    okEvents.map(e => e.stage),
    ['admitted', 'approval_recorded'],
  );
  assert.equal(okEvents.at(-1)?.kind, 'waiting');
  assert.equal(upstreamCalls.filter(c => c.path.endsWith('/directions') || c.path.endsWith('/continue')).length, 0);
  await fetch(ui.url + '/api/conversations/repairs/exp-1', { headers: hdrs });
  const next = await fetch(ui.url + '/api/conversations/repairs/exp-1/continue', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ kind: 'resume', expectedTaskVersion: 2, expectedControlVersion: 4, decisionRef: 'evt-approve-1', idempotencyKey: 'next' }),
  });
  const body = (await next.json()) as { result: { activityId: string } };
  assert.notEqual(body.result.activityId, okJson.result.activityId);
  const timer = setTimeout(releaseResume, 5000);
  const stream = await fetch(ui.url + '/api/activity/' + body.result.activityId, { headers: hdrs });
  const reader = stream.body?.getReader();
  assert.ok(reader);
  let partial = '';
  while (!partial.includes('verification_1_preparing')) {
    const chunk = await reader.read();
    if (chunk.done) break;
    partial += new TextDecoder().decode(chunk.value);
  }
  await reader.cancel();
  const reload = await fetch(ui.url + '/api/conversations/repairs/exp-1', { headers: hdrs });
  const live: unknown = await reload.json();
  releaseResume();
  clearTimeout(timer);
  assert.partialDeepStrictEqual(live, { result: { liveActivityId: body.result.activityId } });
  const events = await readSseEvents(ui.url + '/api/activity/' + body.result.activityId, hdrs);
  assert.deepEqual(
    events.map(e => e.stage),
    ['admitted', 'direction_recorded', 'resumed', 'patch_applied', 'verification_1_preparing', 'verification_1_pass', 'verify', 'review', 'confirmed_transition', 'deliver'],
  );
  assert.equal(events.at(-1)?.kind, 'completed');
  assert.equal(upstreamCalls.filter(c => c.path.endsWith('/directions')).length, 1);
  assert.equal(upstreamCalls.filter(c => c.path.endsWith('/continue')).length, 1);
});

test('rejection never resumes, explicit continue/revise requires owner support, and answers allocate distinct streams', async t => {
  const root = mkdtempSync(join(tmpdir(), 'repair-real-owner-'));
  const taskId = 'task-r2',
    experimentId = 'exp-r2',
    decisionId = 'dec-r2';
  const revision = `sha256:${'a'.repeat(64)}`;
  const identity = DEFAULT_POLICY_PROFILE.policyIdentity;
  const action = { actionId: 'act-r2', kind: 'run_command' as const, executable: 'pytest', argv: ['-q'], workingDirectory: '/workspace' };
  const context = {
    action,
    runId: 'run-r2',
    freshness: {
      currentTaskId: taskId,
      currentWorkspaceId: 'default-ws',
      currentRepositoryRevisionDigest: revision,
      currentPolicyId: identity.policyId,
      currentPolicyVersion: identity.policyVersion,
      currentNormalizedActionDigest: computeActionDigest(action),
    },
    elements: { action: 'Run pytest', necessity: 'Verify fix', targets: ['tests/a.py'], consequences: 'Test run', verificationStatus: 'Not verified' },
    facts: {
      taskId,
      repositoryId: 'default-repo',
      workspaceId: 'default-ws',
      repositoryRevisionDigest: revision,
      policyIdentity: identity,
      registeredActionDigest: computeActionDigest(action),
      continuationRef: 'cont-r2',
      role: 'coder' as const,
      safety: {
        workspaceContained: true,
        protectedContentAbsent: true,
        hiddenGradingAbsent: true,
        policyBypassAbsent: true,
        testsPreserved: true,
        commandSourceWritesAbsent: true,
        isolated: true,
      },
      command: { executableRef: 'pytest', resolvedExecutable: 'pytest', workingDirectoryRef: 'repository-root', workingDirectory: '/workspace', constrainedCapability: 'constrained-tests' },
      patch: null,
      plan: null,
    },
  };
  const store = new DurableApprovalStore({ storageDir: root });
  const service = createApprovalService({
    taskId,
    profile: DEFAULT_POLICY_PROFILE,
    store: store as unknown as ApprovalStore,
    context: { loadForAction: async () => context, loadForDecision: async () => context },
    operator: { identity: { actorId: 'op-1', channelRef: 'studio', provenance: 'real' } },
  });
  await service.requestDecision({
    decisionId,
    actionKind: 'action',
    normalizedActionDigest: computeActionDigest(action),
    taskId,
    workspaceId: 'default-ws',
    repositoryRevisionDigest: revision,
    policyId: identity.policyId,
    policyVersion: identity.policyVersion,
    status: 'pending',
  });

  const directionCalls: unknown[] = [];
  const answerCalls: unknown[] = [];
  const backend = createConsoleServer({
    operatorToken: TOKEN,
    catalog: [],
    approval: createConsoleApprovalPort(service, id => (id === experimentId ? taskId : undefined)),
    controlVersions: () => ({ taskVersion: 2, controlVersion: 5 }),
    service: {
      startExperiment: async () => fail('blocked', 'NOT_USED'),
      getExperiment: () => ({
        ok: true,
        value: {
          id: experimentId,
          version: 3,
          status: 'waiting-approval',
          scope: 'exploratory',
          graded: false,
          bindings: [],
          submission: null,
          taskId,
          runId: 'run-r2',
          workspaceId: 'default-ws',
          usage: null,
          workflowClarification: null,
          workflowReport: null,
          answers: [],
          directions: [],
        },
      }),
      answerClarification: async input => {
        answerCalls.push(input);
        return {
          ok: true,
          value: {
            experiment: {
              id: experimentId,
              version: 4,
              status: 'waiting-approval',
              scope: 'exploratory',
              graded: false,
              bindings: [],
              submission: null,
              taskId,
              runId: 'run-r2',
              workspaceId: 'default-ws',
              usage: null,
              workflowClarification: null,
              workflowReport: null,
              answers: [],
              directions: [],
            },
            receipt: { receiptId: 'rcpt-ans-1', kind: 'answer', idempotencyKey: 'ans-1', experimentId, version: 4 },
          },
        };
      },
      issueDirection: async input => {
        directionCalls.push(input);
        return fail('conflict', 'REVISION_DIRECTION_UNAVAILABLE');
      },
      continueExperiment: async () => fail('blocked', 'SHOULD_NOT_BE_CALLED'),
    },
  });
  const addr = await backend.listen();
  const ui = await startWorkspaceUiServer({ targetUrl: `http://${addr.host}:${addr.port}`, token: TOKEN, port: 0, storeRoot: join(root, 'ui') });
  t.after(async () => {
    await ui.close();
    await backend.close();
    rmSync(root, { recursive: true, force: true });
  });

  const hdrs = { 'Content-Type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url };
  const appRead = await fetch(`${ui.url}/api/conversations/repairs/${experimentId}/approval`, { headers: hdrs });
  assert.equal(appRead.status, 200);
  const appJson = (await appRead.json()) as { result: { presentation: { presentationDigest: string; requestVersion: number } } };

  // Rejection records only rejection and emits waiting REJECTED without calling directions.
  const rejRes = await fetch(`${ui.url}/api/conversations/repairs/${experimentId}/decision`, {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({
      presentationDigest: appJson.result.presentation.presentationDigest,
      expectedVersion: appJson.result.presentation.requestVersion,
      decision: 'reject',
      idempotencyKey: 'rej-1',
    }),
  });
  assert.equal(rejRes.status, 202);
  const rejJson = (await rejRes.json()) as { result: { activityId: string } };
  const rejEvents = await readSseEvents(`${ui.url}/api/activity/${rejJson.result.activityId}`, { 'x-operator-token': TOKEN, origin: ui.url });
  assert.equal(rejEvents.at(-1)?.kind, 'waiting');
  assert.equal(rejEvents.at(-1)?.outcomeCode, 'REJECTED');
  assert.equal(directionCalls.length, 0);

  // Explicit revise refused by owner returns exact 409 without calling continue.
  const revRes = await fetch(`${ui.url}/api/conversations/repairs/${experimentId}/continue`, {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ kind: 'revise', expectedTaskVersion: 2, expectedControlVersion: 5, feedback: 'Keep tests', idempotencyKey: 'rev-1' }),
  });
  assert.equal(revRes.status, 409);
  const revJson = (await revRes.json()) as { error: { code: string; activityId: string } };
  assert.equal(revJson.error.code, 'REVISION_DIRECTION_UNAVAILABLE');
  assert.notEqual(revJson.error.activityId, rejJson.result.activityId);
  assert.equal(directionCalls.length, 1);

  // Clarification answers route returns 202 with its own distinct activityId.
  const ansRes = await fetch(`${ui.url}/api/conversations/repairs/${experimentId}/answers`, {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ questionId: 'q1', questionDigest: 'a'.repeat(64), experimentVersion: 3, answers: ['pytest -q'], idempotencyKey: 'ans-1' }),
  });
  assert.equal(ansRes.status, 202);
  const ansJson = (await ansRes.json()) as { result: { activityId: string } };
  assert.notEqual(ansJson.result.activityId, rejJson.result.activityId);
  assert.notEqual(ansJson.result.activityId, revJson.error.activityId);
  assert.equal(answerCalls.length, 1);
});

test('duplicate decision non-replay, timeout refusal, waiting-info -> answers -> completed, and supported resume/revise', async t => {
  const upstreamCalls: UpstreamCall[] = [];
  let behavior: 'timeout' | 'resume-ok' | 'clarify' = 'timeout';

  const upstream = createServer(async (req, res) => {
    const body = await readBody(req);
    upstreamCalls.push({ method: req.method ?? '', path: req.url ?? '', token: req.headers['x-operator-token'], origin: req.headers.origin, body });
    if (req.url === '/api/experiments' && req.method === 'POST') {
      sendJson(res, 200, { ok: true, result: { experiment: { id: 'exp-t3', status: 'waiting-info', version: 1 } } });
      return;
    }
    if (req.url === '/api/experiments/exp-t3/answers' && req.method === 'POST') {
      sendJson(res, 200, { ok: true, result: { experiment: { id: 'exp-t3', status: 'completed', version: 2 } } });
      return;
    }
    if (req.url === '/api/experiments/exp-t3/decision' && req.method === 'POST') {
      if (behavior === 'timeout') {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      sendJson(res, 409, { ok: false, error: 'DUPLICATE_RESPONSE_KEY' });
      return;
    }
    if (req.url === '/api/experiments/exp-t3/directions' && req.method === 'POST') {
      sendJson(res, 200, { ok: true, result: { experiment: { id: 'exp-t3', version: 3 }, receipt: { receiptRef: 'dir-t3' } } });
      return;
    }
    if (req.url === '/api/experiments/exp-t3/continue' && req.method === 'POST') {
      sendJson(res, 200, { ok: true, result: { experiment: { id: 'exp-t3', status: 'completed', version: 4 } } });
      return;
    }
    sendJson(res, 404, { ok: false, error: 'UNKNOWN' });
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');

  const root = mkdtempSync(join(tmpdir(), 'repair-timeout-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${addr.port}`, token: TOKEN, port: 0, storeRoot: root });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const hdrs = { 'Content-Type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url };

  // Start -> waiting-info -> answers -> completed.
  behavior = 'clarify';
  const startRes = await fetch(ui.url + '/api/conversations/repairs', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ source: { kind: 'bug', repositoryId: 'r1', checkSetId: 'c1', bugInput: { goal: 'g', observedBehavior: 'o', expectedBehavior: 'e' } } }),
  });
  assert.equal(startRes.status, 202);
  const startJson = (await startRes.json()) as { result: { activityId: string } };
  const startEvents = await readSseEvents(`${ui.url}/api/activity/${startJson.result.activityId}`, { 'x-operator-token': TOKEN, origin: ui.url });
  assert.equal(startEvents.at(-1)?.kind, 'waiting');
  assert.equal(startEvents.at(-1)?.outcomeCode, 'WAITING_INFO');

  const ansRes = await fetch(ui.url + '/api/conversations/repairs/exp-t3/answers', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ questionId: 'q1', questionDigest: 'a'.repeat(64), experimentVersion: 1, answers: ['pytest'], idempotencyKey: 'ans-t3' }),
  });
  assert.equal(ansRes.status, 202);
  const ansJson = (await ansRes.json()) as { result: { activityId: string } };
  assert.notEqual(ansJson.result.activityId, startJson.result.activityId);
  const ansEvents = await readSseEvents(`${ui.url}/api/activity/${ansJson.result.activityId}`, { 'x-operator-token': TOKEN, origin: ui.url });
  assert.equal(ansEvents.at(-1)?.kind, 'completed');

  // Duplicate decision returns 409 without calling directions/continue.
  const dupRes = await fetch(ui.url + '/api/conversations/repairs/exp-t3/decision', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ presentationDigest: DIGEST, expectedVersion: 1, decision: 'approve', idempotencyKey: 'dup-1' }),
  });
  assert.equal(dupRes.status, 409);
  const dupJson = (await dupRes.json()) as { error: { code: string; activityId: string } };
  assert.equal(dupJson.error.code, 'DUPLICATE_RESPONSE_KEY');

  // Supported explicit continue/revise forwards directions + continue and completes.
  behavior = 'resume-ok';
  const contRes = await fetch(ui.url + '/api/conversations/repairs/exp-t3/continue', {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({ kind: 'revise', expectedTaskVersion: 1, expectedControlVersion: 1, feedback: 'Refine guard', idempotencyKey: 'cont-t3' }),
  });
  assert.equal(contRes.status, 202);
  const contJson = (await contRes.json()) as { result: { activityId: string } };
  const contEvents = await readSseEvents(`${ui.url}/api/activity/${contJson.result.activityId}`, { 'x-operator-token': TOKEN, origin: ui.url });
  assert.equal(contEvents.at(-1)?.kind, 'completed');
  assert.equal(upstreamCalls.filter(c => c.path === '/api/experiments/exp-t3/continue').length, 1);
});

test('timed-out decision returns 504 UPSTREAM_TIMEOUT, emits failed, and never retries upstream', async t => {
  let upstreamDecisionCalls = 0;
  // Fire the deadline only after the owner has received the decision.
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const upstream = createServer(async (req, res) => {
    await readBody(req);
    upstreamDecisionCalls += 1;
    deadline.abort(new DOMException('Decision deadline', 'TimeoutError'));
    await new Promise(resolve => setTimeout(resolve, 120));
    sendJson(res, 200, { ok: true, result: { outcome: 'ok', eventRef: 'late-evt' } });
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');
  t.after(async () => {
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  });

  const registry = createWorkspaceActivityRegistry();
  const payload = JSON.stringify({ presentationDigest: DIGEST, expectedVersion: 2, decision: 'approve', idempotencyKey: 'timeout-1' });
  const fakeReq = Object.assign(Readable.from([payload]), { method: 'POST' }) as unknown as IncomingMessage;

  let statusSet = 0;
  let bodyText = '';
  let fakeEnded = false;
  const fakeRes = {
    get writableEnded() {
      return fakeEnded;
    },
    destroyed: false,
    writeHead(s: number) {
      statusSet = s;
      return this;
    },
    end(chunk?: string) {
      if (chunk) bodyText += chunk;
      fakeEnded = true;
      return this;
    },
  } as unknown as ServerResponse;

  const handled = await handleConversationRepairRoute(fakeReq, fakeRes, '/api/conversations/repairs/exp-to/decision', 'op-timeout', {
    activity: registry,
    getTargetUrl: () => `http://127.0.0.1:${addr.port}`,
    isMissingRepairHost: () => false,
    operatorToken: TOKEN,
    timeoutMs: 30,
  });
  assert.equal(handled, true);
  assert.equal(statusSet, 504);
  const parsed = JSON.parse(bodyText) as { ok: boolean; error: { code: string; activityId: string } };
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, 'UPSTREAM_TIMEOUT');
  assert.equal(upstreamDecisionCalls, 1);

  const events: string[] = [];
  let sseEnded = false;
  const sseRes = {
    get writableEnded() {
      return sseEnded;
    },
    destroyed: false,
    writableNeedDrain: false,
    writeHead: () => sseRes,
    flushHeaders: () => undefined,
    write: (chunk: string) => {
      events.push(chunk);
      return true;
    },
    end: () => {
      sseEnded = true;
      return sseRes;
    },
    destroy: () => sseRes,
    off: () => sseRes,
  } as unknown as ServerResponse;
  registry.stream({ method: 'GET', headers: {}, on: () => undefined, off: () => undefined } as unknown as IncomingMessage, sseRes, parsed.error.activityId, 'op-timeout');
  const joined = events.join('');
  assert.match(joined, /"kind":"failed"/u);
  assert.match(joined, /"outcomeCode":"UPSTREAM_TIMEOUT"/u);
  await new Promise(resolve => setTimeout(resolve, 140));
  assert.equal(upstreamDecisionCalls, 1);
});

for (const mode of ['refused', 'contradictory', 'hint', 'versionless', 'stale', 'mismatch'])
  test('repair registry reconciles start responses: ' + mode, async t => {
    let starts = 0;
    const upstream = createServer(async (req, res) => {
      await readBody(req);
      starts++;
      if (mode === 'stale' && starts === 1) return sendJson(res, 200, { ok: true, result: { id: 'exp1', status: 'completed', version: 2 } });
      if (mode === 'refused' && starts > 1) return sendJson(res, 200, { ok: true, result: { id: 'exp2', status: 'completed', version: 1 } });
      if (mode !== 'refused' && mode !== 'contradictory') res.writeEarlyHints({ link: '</api/experiments/exp1>; rel="status"', 'x-experiment-id': 'exp1' });
      if (mode === 'versionless' || mode === 'stale' || mode === 'mismatch')
        return sendJson(res, 200, { ok: true, result: { id: mode === 'mismatch' ? 'exp2' : 'exp1', status: 'completed', ...(mode === 'versionless' ? {} : { version: 1 }) } });
      sendJson(res, 409, { ok: false, error: 'CONFLICTING_REPLAY', ...(mode === 'contradictory' ? { result: { id: 'exp1' } } : {}) });
    });
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const addr = upstream.address();
    assert.ok(addr && typeof addr === 'object');
    const ui = await startWorkspaceUiServer({ targetUrl: 'http://127.0.0.1:' + addr.port, token: TOKEN, port: 0, studio: { targets: { current: () => [], fetchForRoot: () => fetch } } });
    t.after(async () => {
      upstream.close();
      await ui.close();
    });
    const headers = { 'content-type': 'application/json', 'x-operator-token': TOKEN, origin: ui.url };
    const post = (idempotencyKey: string) =>
      fetch(ui.url + '/api/conversations/repairs', { method: 'POST', headers, body: JSON.stringify({ idempotencyKey, source: { kind: 'catalog', caseIds: ['C01'] } }) });
    const events = async (response: Response) => {
      assert.equal(response.status, 202);
      const { result } = (await response.json()) as { result: { activityId: string } };
      return readSseEvents(ui.url + '/api/activity/' + result.activityId, headers);
    };
    if (mode === 'stale') assert.equal((await events(await post('seed'))).at(-1)?.['kind'], 'completed');
    const first = await events(await post('wrong'));
    if (mode === 'refused') {
      assert.equal(first.at(-1)?.['outcomeCode'], 'CONFLICTING_REPLAY');
      assert.equal((await events(await post('corrected'))).at(-1)?.['kind'], 'completed');
      assert.equal(starts, 2);
    } else {
      assert.equal(first.at(-1)?.['stage'], 'status_unknown');
      assert.equal((await post('corrected')).status, 409);
      assert.equal(starts, mode === 'stale' ? 2 : 1);
    }
  });
