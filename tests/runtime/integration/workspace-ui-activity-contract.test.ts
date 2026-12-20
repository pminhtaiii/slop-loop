/** Controlled HTTP/SSE contract tests for shared conversational activity streams (`GET /api/activity/:id`). */
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import test from 'node:test';
import { Script } from 'node:vm';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { renderConversationUiHtml } from '../../../src/runtime/workspace-ui-conversation-html.ts';

function mockReqRes(
  headers: Readonly<Record<string, string>>,
  method = 'GET',
): {
  readonly req: IncomingMessage;
  readonly res: ServerResponse & {
    readonly written: string[];
    readonly statusCodeSet: number | undefined;
    readonly headersSet: Record<string, string | number> | undefined;
    readonly ended: boolean;
    readonly destroyedFlag: boolean;
    triggerClose: () => void;
    setNeedDrain: (value: boolean) => void;
  };
} {
  const listeners = new Map<string, (() => void)[]>();
  const req = {
    method,
    headers: { ...headers },
    on(event: string, fn: () => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
      return this;
    },
    off(event: string, fn: () => void) {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter(item => item !== fn),
      );
      return this;
    },
  } as unknown as IncomingMessage;

  const written: string[] = [];
  let statusCodeSet: number | undefined;
  let headersSet: Record<string, string | number> | undefined;
  let ended = false;
  let destroyedFlag = false;
  let needDrain = false;

  const res = {
    written,
    get statusCodeSet() {
      return statusCodeSet;
    },
    get headersSet() {
      return headersSet;
    },
    get ended() {
      return ended;
    },
    get destroyedFlag() {
      return destroyedFlag;
    },
    get writableEnded() {
      return ended;
    },
    get destroyed() {
      return destroyedFlag;
    },
    get writableNeedDrain() {
      return needDrain;
    },
    writeHead(status: number, hdrs: Record<string, string | number>) {
      statusCodeSet = status;
      headersSet = hdrs;
      return this;
    },
    flushHeaders() {
      return undefined;
    },
    write(chunk: string) {
      written.push(chunk);
      return !needDrain;
    },
    end(chunk?: string) {
      if (chunk) written.push(chunk);
      ended = true;
      return this;
    },
    destroy() {
      destroyedFlag = true;
      ended = true;
      (listeners.get('close') ?? []).forEach(fn => fn());
      return this;
    },
    triggerClose() {
      (listeners.get('close') ?? []).forEach(fn => fn());
    },
    setNeedDrain(value: boolean) {
      needDrain = value;
    },
  } as unknown as ServerResponse & {
    readonly written: string[];
    readonly statusCodeSet: number | undefined;
    readonly headersSet: Record<string, string | number> | undefined;
    readonly ended: boolean;
    readonly destroyedFlag: boolean;
    triggerClose: () => void;
    setNeedDrain: (value: boolean) => void;
  };

  return { req, res };
}

test('activity registry enforces 64-op capacity, oldest-finished eviction, and 15-minute expiry', () => {
  let currentMs = 1_000_000;
  const registry = createWorkspaceActivityRegistry({ now: () => currentMs });
  const ids: string[] = [];
  for (let i = 0; i < 64; i++) {
    const slot = registry.allocate({ ownerScope: 'op-a', workflow: 'questions', bindingKey: `session-${i}` });
    assert.equal(slot.ok, true);
    if (!slot.ok) return;
    ids.push(slot.activityId);
    registry.emit(slot.activityId, { kind: 'started', stage: 'admitted', summary: 'Admitted' });
  }
  const full = registry.allocate({ ownerScope: 'op-a', workflow: 'questions', bindingKey: 'overflow' });
  assert.equal(full.ok, false);
  if (!full.ok) assert.equal(full.code, 'ACTIVITY_CAPACITY_EXHAUSTED');

  // Finishing two operations evicts the oldest finished first when a new slot arrives.
  const id0 = ids[0] ?? '';
  const id1 = ids[1] ?? '';
  assert.ok(id0 && id1);
  registry.emit(id1, { kind: 'completed', stage: 'done', summary: 'Done 1' });
  currentMs += 10;
  registry.emit(id0, { kind: 'completed', stage: 'done', summary: 'Done 0' });
  currentMs += 10;
  const replacement = registry.allocate({ ownerScope: 'op-a', workflow: 'questions', bindingKey: 'next' });
  assert.equal(replacement.ok, true);

  // id1 was finished earliest, so it was evicted before id0.
  const evicted = mockReqRes({ host: '127.0.0.1:4173' });
  registry.stream(evicted.req, evicted.res, id1, 'op-a');
  assert.equal(evicted.res.statusCodeSet, 404);

  // Advancing past 15 minutes expires finished history (410 ACTIVITY_EXPIRED).
  currentMs += 15 * 60_000 + 1;
  const expired = mockReqRes({ host: '127.0.0.1:4173' });
  registry.stream(expired.req, expired.res, id0, 'op-a');
  assert.equal(expired.res.statusCodeSet, 410);
});

test('activity registry sanitizes payloads, enforces 4 KiB event cap, 256 event cap, and foreign isolation', () => {
  const registry = createWorkspaceActivityRegistry();
  const allocated = registry.allocate({ ownerScope: 'owner-1', workflow: 'questions', bindingKey: 'session-1' });
  assert.equal(allocated.ok, true);
  if (!allocated.ok) return;
  const id = allocated.activityId;

  const secret = 'SENTINEL_TOP_SECRET_VALUE_999';
  registry.emit(id, {
    kind: 'started',
    stage: 'admitted',
    summary: `Checked C:\\secret\\path and /home/user/.env token=${secret}`,
    outcomeCode: 'OK',
    artifactRefs: ['art-1', '../escape', 'C:\\abs\\path'],
    optionalFields: { big: 'x'.repeat(5000), rawPayload: secret, providerTrace: secret },
  });

  // Foreign caller gets 403 before reading history.
  const foreign = mockReqRes({});
  registry.stream(foreign.req, foreign.res, id, 'owner-2');
  assert.equal(foreign.res.statusCodeSet, 403);

  // Invalid / future Last-Event-ID cursors are rejected before attach.
  for (const cursor of ['0', '-5', 'abc', '2']) {
    const bad = mockReqRes({ 'last-event-id': cursor });
    registry.stream(bad.req, bad.res, id, 'owner-1');
    assert.equal(bad.res.statusCodeSet, 400, `cursor=${cursor}`);
  }

  // Same-owner stream receives sanitized SSE frame < 4096 bytes with no secret sentinel.
  const own = mockReqRes({});
  registry.stream(own.req, own.res, id, 'owner-1');
  assert.equal(own.res.statusCodeSet, 200);
  assert.equal(own.res.headersSet?.['Content-Type'], 'text/event-stream; charset=utf-8');
  assert.equal(own.res.headersSet?.['Cache-Control'], 'no-store');
  const frame = own.res.written.join('');
  assert.match(frame, /^id: 1\ndata: /u);
  assert.equal(frame.includes(secret), false);
  assert.equal(frame.includes('C:\\secret'), false);
  assert.equal(frame.includes('rawPayload'), false);
  assert.equal(Buffer.byteLength(frame, 'utf8') <= 4096, true);
  own.res.triggerClose();

  // Capped at 256 events per operation.
  for (let i = 0; i < 270; i++) {
    registry.emit(id, { kind: 'progress', stage: 'step', summary: `Step ${i}` });
  }
  const replay = mockReqRes({ 'last-event-id': '250' });
  registry.stream(replay.req, replay.res, id, 'owner-1');
  assert.equal(replay.res.statusCodeSet, 200);
  const replayed = replay.res.written.join('');
  assert.match(replayed, /id: 256\n/u);
  assert.doesNotMatch(replayed, /id: 257\n/u);
  replay.res.triggerClose();
});

test('live HTTP SSE flushes started/progress before completion, emits heartbeats, and disconnects slow readers', async () => {
  const timers: { cb: () => void; ms: number; cleared: boolean }[] = [];
  const registry = createWorkspaceActivityRegistry({
    setIntervalFn: (cb, ms) => {
      const entry = { cb, ms, cleared: false };
      timers.push(entry);
      return entry as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: handle => {
      const entry = handle as unknown as { cleared: boolean } | undefined;
      if (entry) entry.cleared = true;
    },
  });

  const slot = registry.allocate({ ownerScope: 'tok-1', workflow: 'repair', bindingKey: 'exp-1' });
  assert.equal(slot.ok, true);
  if (!slot.ok) return;
  const id = slot.activityId;
  registry.emit(id, { kind: 'started', stage: 'admitted', summary: 'Operation admitted' });

  const server = createServer((req, res) => {
    registry.stream(req, res, id, 'tok-1');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  try {
    const response = await fetch(`http://127.0.0.1:${addr.port}/api/activity/${id}`);
    assert.equal(response.status, 200);
    const body = response.body;
    assert.ok(body);
    const reader = body.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    assert.match(firstText, /id: 1\ndata: .*"kind":"started"/u);

    // Emit heartbeat before completion and progress frame.
    const firstTimer = timers[0];
    assert.ok(firstTimer);
    assert.equal(firstTimer.ms, 15_000);
    firstTimer.cb();
    registry.emit(id, { kind: 'progress', stage: 'investigating', summary: 'Running check' });
    registry.emit(id, { kind: 'waiting', stage: 'approval', summary: 'Awaiting decision' });

    let rest = '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      rest += new TextDecoder().decode(next.value);
    }
    assert.match(rest, /: heartbeat\n\n/u);
    assert.match(rest, /id: 2\ndata: .*"kind":"progress"/u);
    assert.match(rest, /id: 3\ndata: .*"kind":"waiting"/u);

    // Slow reader disconnect check.
    const slowSlot = registry.allocate({ ownerScope: 'tok-1', workflow: 'questions', bindingKey: 'slow' });
    assert.equal(slowSlot.ok, true);
    if (!slowSlot.ok) return;
    const slow = mockReqRes({});
    slow.res.setNeedDrain(true);
    registry.stream(slow.req, slow.res, slowSlot.activityId, 'tok-1');
    registry.emit(slowSlot.activityId, { kind: 'progress', stage: 'search', summary: 'Slow chunk' });
    assert.equal(slow.res.destroyedFlag, true);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('workspace UI defaults to conversation, retains the previous workspace and enforces activity admission', async () => {
  const html = renderConversationUiHtml('questions');
  const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script), 'conversational UI inline script must parse build-free');

  const token = 'activity-ui-contract-token-123456';
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0 });
  try {
    const defaultRes = await fetch(ui.url + '/');
    assert.equal(defaultRes.status, 200);
    const defaultText = await defaultRes.text();
    assert.match(defaultText, /data-initial-wf="questions"/u);
    assert.match(defaultText, /href="\/workspace"/u);
    for (const workflow of ['questions', 'repair', 'approval', 'triage', 'review', 'recovery']) {
      assert.ok(defaultText.includes('data-conv-wf="' + workflow + '"'));
    }
    for (const path of ['/workspace', '/index.html']) {
      const previous = await fetch(ui.url + path);
      assert.equal(previous.status, 200);
      const page = await previous.text();
      assert.match(page, /slop-loop — Coding Agent Studio/u);
      assert.ok(!page.includes(token));
    }

    const convRes = await fetch(ui.url + '/conversation');
    assert.equal(convRes.status, 200);
    const convText = await convRes.text();
    assert.match(convText, /Đánh giá mã nguồn/u);
    assert.equal(convText, defaultText);
    for (const workflow of ['questions', 'repair', 'triage']) {
      const path = '/conversation/' + workflow;
      const page = await fetch(ui.url + path);
      assert.equal(page.status, 200);
      const text = await page.text();
      assert.ok(text.includes('data-initial-wf="' + workflow + '"'));
      assert.ok(!text.includes(token));
    }
    assert.equal(convText.includes(token), false);

    // Unauthenticated or wrong-origin activity reads fail before accessing history.
    const noToken = await fetch(`${ui.url}/api/activity/missing`);
    assert.equal(noToken.status, 401);
    const wrongOrigin = await fetch(`${ui.url}/api/activity/missing`, {
      headers: { 'x-operator-token': token, Origin: 'http://attacker.invalid' },
    });
    assert.equal(wrongOrigin.status, 403);
    const unknown = await fetch(`${ui.url}/api/activity/missing`, {
      headers: { 'x-operator-token': token, Origin: ui.url },
    });
    assert.equal(unknown.status, 404);
  } finally {
    await ui.close();
  }
});
