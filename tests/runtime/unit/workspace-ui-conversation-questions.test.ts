/** Studio browser DOM + HTTP journeys for Ticket 01 Questions slice (`CONVERSATION_QUESTIONS_SCRIPT`). */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { runInNewContext, Script } from 'node:vm';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { renderConversationUiHtml } from '../../../src/runtime/workspace-ui-conversation-html.ts';
import { CONVERSATION_QUESTIONS_SCRIPT } from '../../../src/runtime/workspace-ui-conversation-questions.ts';

class DomElement {
  readonly tagName: string;
  readonly children: DomElement[] = [];
  readonly listeners = new Map<string, ((ev?: unknown) => void)[]>();
  readonly attrs = new Map<string, string>();
  className = '';
  value = '';
  disabled = false;
  focused = false;
  type = '';
  placeholder = '';
  private text = '';

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  readonly classList = {
    add: (name: string): void => {
      const parts = new Set(this.className.split(/\s+/u).filter(Boolean));
      parts.add(name);
      this.className = [...parts].join(' ');
    },
    remove: (name: string): void => {
      this.className = this.className
        .split(/\s+/u)
        .filter(part => part && part !== name)
        .join(' ');
    },
    contains: (name: string): boolean => this.className.split(/\s+/u).includes(name),
    toggle: (name: string, force?: boolean): boolean => {
      const enabled = force ?? !this.classList.contains(name);
      this.classList.remove(name);
      if (enabled) this.classList.add(name);
      return enabled;
    },
  };

  get innerHTML(): string {
    throw new Error('innerHTML access forbidden in safe DOM tests');
  }
  set innerHTML(_v: string) {
    throw new Error('innerHTML assignment forbidden in safe DOM tests');
  }
  get textContent(): string {
    return this.text + this.children.map(child => child.textContent).join('');
  }
  set textContent(value: string) {
    this.text = String(value);
    this.children.length = 0;
  }
  get firstChild(): DomElement | undefined {
    return this.children[0];
  }
  appendChild(child: DomElement): DomElement {
    this.children.push(child);
    return child;
  }
  removeChild(child: DomElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  addEventListener(name: string, listener: (ev?: unknown) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  click(): void {
    if (!this.disabled) {
      for (const listener of this.listeners.get('click') ?? []) listener({});
    }
  }
  submit(): void {
    for (const listener of this.listeners.get('submit') ?? []) listener({ preventDefault: () => undefined });
  }
  focus(): void {
    this.focused = true;
  }
  findAll(predicate: (el: DomElement) => boolean): DomElement[] {
    const out: DomElement[] = [];
    const visit = (el: DomElement): void => {
      if (predicate(el)) out.push(el);
      for (const child of el.children) visit(child);
    };
    visit(this);
    return out;
  }
}

function required<T>(value: T | null | undefined, label = 'value'): T {
  assert.ok(value !== null && value !== undefined, `Missing ${label}`);
  return value;
}

async function settle(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>(resolve => setTimeout(resolve, 10));
  }
}

interface MountedStudioDom {
  readonly html: string;
  readonly ids: Map<string, DomElement>;
  readonly requests: { method: string; path: string }[];
  readonly intervalCalls: number;
  readonly stored: Map<string, string>;
  readonly button: (label: string) => DomElement;
  readonly allButtons: () => DomElement[];
  readonly thread: () => DomElement;
}

function mountStudioDom(options: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly innerWidth?: number;
  readonly customFetch?: typeof globalThis.fetch;
  readonly timerHook?: {
    setTimeout: (cb: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  };
}): MountedStudioDom {
  const html = renderConversationUiHtml('questions');
  const ids = new Map<string, DomElement>();
  for (const match of html.matchAll(/<([a-z0-9]+)[^>]*\sid="([^"]+)"/giu)) {
    const tag = match[1] ?? 'div';
    const id = match[2] ?? '';
    if (id) ids.set(id, new DomElement(tag));
  }
  const navBtns = [new DomElement('button'), new DomElement('button')];
  navBtns[0]?.setAttribute('data-conv-wf', 'questions');
  navBtns[1]?.setAttribute('data-conv-wf', 'repair');
  const bodyEl = new DomElement('body');
  bodyEl.setAttribute('data-initial-wf', 'questions');

  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string): string | null => stored.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      stored.set(key, value);
    },
    removeItem: (key: string): void => {
      stored.delete(key);
    },
  };

  const requests: { method: string; path: string }[] = [];
  let intervalCalls = 0;

  const documentObj = {
    getElementById: (id: string): DomElement | null => ids.get(id) ?? null,
    createElement: (tag: string): DomElement => new DomElement(tag),
    createTextNode: (text: string): DomElement => {
      const node = new DomElement('#text');
      node.textContent = text;
      return node;
    },
    querySelectorAll: (selector: string): readonly DomElement[] => (selector === '[data-conv-wf]' ? navBtns : []),
    body: bodyEl,
  };

  const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script), 'CONVERSATION_UI_SCRIPT must parse cleanly');

  const wrappedFetch: typeof globalThis.fetch = async (input, init) => {
    const rawPath = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    requests.push({ method, path: rawPath });
    if (options.customFetch) return options.customFetch(input, init);
    const fullUrl = rawPath.startsWith('http') ? rawPath : `${options.baseUrl}${rawPath}`;
    const headers = new Headers(init?.headers);
    if (!headers.has('origin')) headers.set('origin', options.baseUrl);
    return globalThis.fetch(fullUrl, { ...init, headers });
  };

  runInNewContext(script, {
    document: documentObj,
    window: {
      innerWidth: options.innerWidth ?? 1280,
      __studioOperatorToken: options.token ?? '',
      addEventListener: () => undefined,
    },
    navigator: { platform: 'Windows' },
    localStorage: storage,
    sessionStorage: storage,
    fetch: wrappedFetch,
    TextDecoder,
    AbortController,
    ReadableStream,
    setTimeout: options.timerHook ? options.timerHook.setTimeout : setTimeout,
    clearTimeout: options.timerHook ? options.timerHook.clearTimeout : clearTimeout,
    setInterval: () => {
      intervalCalls += 1;
      return 1;
    },
    clearInterval: () => undefined,
    console,
  });

  const thread = (): DomElement => required(ids.get('conv-thread'), 'conv-thread');
  const allButtons = (): DomElement[] => {
    const list: DomElement[] = [];
    for (const root of ids.values()) list.push(...root.findAll(el => el.tagName === 'button'));
    return list;
  };
  const button = (label: string): DomElement => {
    const found = allButtons().find(btn => btn.textContent === label);
    assert.ok(
      found,
      `Missing button "${label}". Found: ${allButtons()
        .map(b => b.textContent)
        .join(', ')}`,
    );
    return found;
  };

  return {
    html,
    ids,
    requests,
    get intervalCalls() {
      return intervalCalls;
    },
    stored,
    button,
    allButtons,
    thread,
  };
}

async function startFixtureUc02Server(behavior: {
  holdOperation?: boolean;
  mode?: 'answered' | 'insufficient' | 'clarification' | 'xss-and-secret';
  expired?: boolean;
}): Promise<{ origin: string; enteredOp: Promise<undefined>; releaseOp(): void; setExpired(v: boolean): void; close(): Promise<void> }> {
  let hold = Boolean(behavior.holdOperation);
  let expired = Boolean(behavior.expired);
  let turn = 0;
  const gate = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<undefined>();

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const method = req.method ?? 'GET';
      const send = (status: number, body: unknown): void => {
        const text = JSON.stringify(body);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
        res.end(text);
      };
      if (method === 'GET' && url.pathname === '/api/uc02/capabilities') {
        send(200, { ok: true, result: { repositoryIds: ['repo-demo'] } });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/uc02/sessions') {
        send(201, { ok: true, result: { sessionId: 's_dom_1', sessionVersion: 1 } });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/uc02/sessions/s_dom_1/tasks') {
        send(202, { ok: true, result: { stage: 'retrieval-started', operationId: 'op_dom_1', sessionId: 's_dom_1', taskId: 't_dom_1', sessionVersion: 2, status: 'accepted' } });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/uc02/sessions/s_dom_1/tasks/t_dom_1/turns') {
        if (expired) {
          send(410, { ok: false, error: 'SESSION_EXPIRED' });
          return;
        }
        turn += 1;
        send(202, { ok: true, result: { operationId: `op_dom_${turn + 1}`, sessionId: 's_dom_1', taskId: 't_dom_1', sessionVersion: 2 + turn, status: 'accepted' } });
        return;
      }
      if (method === 'GET' && url.pathname.startsWith('/api/uc02/operations/')) {
        entered.resolve(undefined);
        if (hold) await gate.promise;
        const result =
          behavior.mode === 'insufficient'
            ? {
                kind: 'insufficient-evidence',
                explanation: 'Cannot confirm branch retry behavior without test fixture.',
                claims: [],
                citations: [],
                limitations: ['Fixture tests are excluded from index.', 'No runtime trace available.'],
              }
            : behavior.mode === 'xss-and-secret'
              ? {
                  kind: 'answered',
                  rawPayload: 'SENTINEL_SECRET_KEY',
                  claims: [{ claimId: 'c1', text: 'Unsafe <script>alert(1)</script> token=SENTINEL_SECRET_KEY', kind: 'observation', evidence: [] }],
                  citations: [{ path: 'src/a.ts', range: { startLine: 3, endLine: 5 }, excerpt: '<img src=x onerror=alert(1)> secret=SENTINEL_SECRET_KEY' }],
                  limitations: ['<svg onload=alert(1)>'],
                }
              : behavior.mode === 'clarification' && turn === 0
                ? {
                    kind: 'awaiting-clarification',
                    clarification: { clarificationId: 'clar-1', round: 1, question: 'Which endpoint in booking?' },
                  }
                : {
                    kind: 'answered',
                    claims: [{ claimId: 'c1', text: `Overlap fails on boundary equality (turn ${turn + 1}).`, kind: 'observation', evidence: [] }],
                    citations: [{ path: 'src/booking/overlap.ts', range: { startLine: 12, endLine: 18 }, excerpt: 'return a.start <= b.end && b.start <= a.end;' }],
                    limitations: [],
                  };
        send(200, {
          ok: true,
          result: { operationId: url.pathname.split('/').at(-1), sessionId: 's_dom_1', taskId: 't_dom_1', status: 'completed', sessionVersion: 2 + turn, turnId: `turn:${turn + 1}`, result },
        });
        return;
      }
      if (method === 'GET' && url.pathname === '/api/uc02/sessions/s_dom_1') {
        if (expired) {
          send(410, { ok: false, error: 'SESSION_EXPIRED' });
          return;
        }
        send(200, { ok: true, result: { sessionId: 's_dom_1', sessionVersion: 2 + turn, closed: false, taskId: 't_dom_1', turnId: `turn:${turn + 1}` } });
        return;
      }
      send(404, { ok: false, error: 'NOT_FOUND' });
    })();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    enteredOp: entered.promise,
    releaseOp() {
      hold = false;
      gate.resolve(undefined);
    },
    setExpired(v: boolean) {
      expired = v;
    },
    async close() {
      hold = false;
      gate.resolve(undefined);
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test('Studio Questions DOM shows live progress before held answer, then cited spans, zero polling, and zero credentials in HTML/storage', async () => {
  const token = 'SENTINEL_SECRET_KEY';
  const uc02 = await startFixtureUc02Server({ holdOperation: true, mode: 'answered' });
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0, uc02TargetUrl: uc02.origin });
  try {
    const dom = mountStudioDom({ baseUrl: ui.url, token });
    assert.equal(dom.html.includes(token), false);
    assert.equal(CONVERSATION_QUESTIONS_SCRIPT.includes('innerHTML'), false);
    assert.equal(CONVERSATION_QUESTIONS_SCRIPT.includes('setInterval'), false);

    const input = required(dom.ids.get('conv-prompt-input'));
    const submitBtn = required(dom.ids.get('conv-submit-btn'));
    const form = required(dom.ids.get('conv-composer-form'));

    input.value = 'Why does booking overlap fail?';
    form.submit();
    assert.equal(submitBtn.disabled, true, 'Duplicate submit must be disabled while pending');

    await uc02.enteredOp;
    await settle(6);

    // While downstream is STILL held, question bubble + live <details class="conv-activity"> progress must already be visible!
    const threadTextWhileHeld = dom.thread().textContent;
    assert.match(threadTextWhileHeld, /Why does booking overlap fail\?/u);
    assert.match(threadTextWhileHeld, /retrieval-started/u);
    const activityDetails = dom.thread().findAll(el => el.tagName === 'details' && el.classList.contains('conv-activity'));
    assert.equal(activityDetails.length, 1);
    assert.equal(activityDetails[0]?.getAttribute('open'), '');

    // Release held answer and wait for single authorized GET refresh.
    uc02.releaseOp();
    await settle(15);

    const finalText = dom.thread().textContent;
    assert.match(finalText, /Overlap fails on boundary equality/u);
    assert.match(finalText, /src\/booking\/overlap\.ts:12-18/u);
    assert.match(finalText, /a\.start <= b\.end/u);
    const citationDetails = dom.thread().findAll(el => el.tagName === 'details' && el.classList.contains('conv-artifact'));
    assert.equal(citationDetails.length, 1);
    assert.equal(submitBtn.disabled, false);

    // Verify zero periodic polling or direct /api/uc02/* requests from client and zero tokens in storage.
    assert.equal(dom.intervalCalls, 0);
    assert.equal(dom.stored.size, 0);
    assert.equal(
      dom.requests.some(r => r.path.includes('/api/uc02/')),
      false,
    );
    assert.equal(dom.requests.filter(r => r.path.startsWith('/api/conversations/questions/') && r.method === 'GET').length, 1);
  } finally {
    await ui.close();
    await uc02.close();
  }
});

test('Unsupported answers show limitations, follow-up opens distinct stream, expired session offers fresh draft without sending, and 390px/XSS checks hold', async () => {
  const token = 'test-dom-token-123456';
  const uc02Insuff = await startFixtureUc02Server({ mode: 'insufficient' });
  const uiInsuff = await startWorkspaceUiServer({ standalone: true, token, port: 0, uc02TargetUrl: uc02Insuff.origin });
  try {
    const dom = mountStudioDom({ baseUrl: uiInsuff.url, token, innerWidth: 390 });
    assert.match(dom.html, /@media \(max-width: 840px\)/u);
    assert.match(dom.html, /overflow-x: auto/u);

    required(dom.ids.get('conv-prompt-input')).value = 'Are retries tested?';
    required(dom.ids.get('conv-composer-form')).submit();
    await settle(15);
    assert.match(dom.thread().textContent, /Giới hạn/u);
    assert.match(dom.thread().textContent, /Fixture tests are excluded from index/u);
  } finally {
    await uiInsuff.close();
    await uc02Insuff.close();
  }

  // Follow-up & expired session journey.
  const uc02Clar = await startFixtureUc02Server({ mode: 'clarification' });
  const uiClar = await startWorkspaceUiServer({ standalone: true, token, port: 0, uc02TargetUrl: uc02Clar.origin });
  try {
    const dom = mountStudioDom({ baseUrl: uiClar.url, token });
    required(dom.ids.get('conv-prompt-input')).value = 'Check booking';
    required(dom.ids.get('conv-composer-form')).submit();
    await settle(15);
    assert.match(dom.thread().textContent, /Which endpoint in booking\?/u);

    // Follow-up turn in same session opens a distinct activity stream and keeps turn 1 visible.
    required(dom.ids.get('conv-prompt-input')).value = 'The calendar overlap endpoint';
    required(dom.ids.get('conv-composer-form')).submit();
    await settle(15);
    const streamPaths = dom.requests.filter(r => r.path.startsWith('/api/activity/')).map(r => r.path);
    assert.equal(new Set(streamPaths).size, 2, 'Follow-up must open a distinct activity stream');
    assert.match(dom.thread().textContent, /Check booking/u);
    assert.match(dom.thread().textContent, /The calendar overlap endpoint/u);

    // Expired session on third turn offers fresh question WITHOUT sending it automatically.
    uc02Clar.setExpired(true);
    required(dom.ids.get('conv-prompt-input')).value = 'Third question after expiry';
    required(dom.ids.get('conv-composer-form')).submit();
    await settle(15);
    assert.match(dom.thread().textContent, /Phiên đã hết hạn/u);
    const postsBeforeFreshClick = dom.requests.filter(r => r.method === 'POST').length;
    dom.button('Tạo câu hỏi mới').click();
    await settle(4);
    assert.equal(dom.requests.filter(r => r.method === 'POST').length, postsBeforeFreshClick, 'Must not auto-submit fresh question');
    assert.equal(required(dom.ids.get('conv-prompt-input')).value, 'Third question after expiry');
    assert.equal(required(dom.ids.get('conv-submit-btn')).disabled, false);
  } finally {
    await uiClar.close();
    await uc02Clar.close();
  }

  // XSS & secret sentinel neutralization.
  const uc02Xss = await startFixtureUc02Server({ mode: 'xss-and-secret' });
  const uiXss = await startWorkspaceUiServer({ standalone: true, token: 'SENTINEL_SECRET_KEY', port: 0, uc02TargetUrl: uc02Xss.origin });
  try {
    const dom = mountStudioDom({ baseUrl: uiXss.url, token: 'SENTINEL_SECRET_KEY' });
    required(dom.ids.get('conv-prompt-input')).value = '<script>alert(1)</script>';
    required(dom.ids.get('conv-composer-form')).submit();
    await settle(15);
    assert.equal(dom.thread().findAll(el => el.tagName === 'script' || el.tagName === 'img' || el.tagName === 'svg').length, 0);
    assert.equal(dom.thread().textContent.includes('SENTINEL_SECRET_KEY'), false);
    assert.match(dom.thread().textContent, /<script>alert\(1\)<\/script>/u);
  } finally {
    await uiXss.close();
    await uc02Xss.close();
  }
});

test('Malformed SSE frame disables actions pending authorized refresh, and shared SSE client handles split frames, duplicates, gaps, 45s silence, and 1s/2s/4s retries', async () => {
  // Malformed SSE frame stops reader and disables submit until authorized refresh.
  let refreshCount = 0;
  const malformedDom = mountStudioDom({
    baseUrl: 'http://127.0.0.1:0',
    token: 'tok',
    customFetch: async (input, init) => {
      const url = String(input);
      if (url === '/api/conversations/questions' && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, result: { activityId: 'act-bad', sessionId: 's-bad', taskId: 't-bad' } }), { status: 202 });
      }
      if (url === '/api/activity/act-bad') {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('id: 1\ndata: {not-valid-json\n\n'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (url === '/api/conversations/questions/s-bad') {
        refreshCount += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              sessionId: 's-bad',
              sessionVersion: 2,
              expired: false,
              taskId: 't-bad',
              turnId: 'turn:1',
              status: 'completed',
              kind: 'answered',
              answer: 'Recovered after refresh',
              claims: [],
              citations: [],
              limitations: [],
              clarification: null,
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    },
  });

  required(malformedDom.ids.get('conv-prompt-input')).value = 'Trigger malformed';
  required(malformedDom.ids.get('conv-composer-form')).submit();
  await settle(10);
  assert.equal(required(malformedDom.ids.get('conv-submit-btn')).disabled, true, 'Malformed SSE must disable submit');
  assert.match(malformedDom.thread().textContent, /Sự kiện hoạt động không hợp lệ/u);
  malformedDom.button('Làm mới trạng thái phiên').click();
  await settle(10);
  assert.equal(refreshCount, 1);
  assert.equal(required(malformedDom.ids.get('conv-submit-btn')).disabled, false);

  // Fragmented frames, duplicates, gap recovery, 45s silence trigger, and 1s/2s/4s bounded retries.
  const scheduledDelays: number[] = [];
  const pendingTimers = new Map<number, () => void>();
  let nextTimerId = 1;
  let sseAttempt = 0;
  const lastEventHeaders: (string | null)[] = [];

  const sseDom = mountStudioDom({
    baseUrl: 'http://127.0.0.1:0',
    token: 'tok',
    timerHook: {
      setTimeout: (cb, ms) => {
        const id = nextTimerId++;
        scheduledDelays.push(ms);
        pendingTimers.set(id, cb);
        return id;
      },
      clearTimeout: handle => {
        if (typeof handle === 'number') pendingTimers.delete(handle);
      },
    },
    customFetch: async (input, init) => {
      const url = String(input);
      if (url === '/api/conversations/questions' && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, result: { activityId: 'act-sse', sessionId: 's-sse', taskId: 't-sse' } }), { status: 202 });
      }
      if (url === '/api/activity/act-sse') {
        sseAttempt += 1;
        const hdrs = new Headers(init?.headers);
        lastEventHeaders.push(hdrs.get('Last-Event-ID'));
        if (sseAttempt === 1) {
          // Split JSON across chunks, send duplicate id:1, then send gap id:3 (should trigger reconnect!).
          const stream = new ReadableStream({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode('id: 1\ndata: {"activityId":"act-sse","sequence":1,'));
              controller.enqueue(enc.encode('"workflow":"questions","kind":"started","stage":"admitted","summary":"Admitted"}\n\n'));
              controller.enqueue(enc.encode('id: 1\ndata: {"activityId":"act-sse","sequence":1,"workflow":"questions","kind":"started","stage":"admitted","summary":"Admitted"}\n\n'));
              controller.enqueue(enc.encode('id: 3\ndata: {"activityId":"act-sse","sequence":3,"workflow":"questions","kind":"progress","stage":"gap","summary":"Gap"}\n\n'));
            },
          });
          return new Response(stream, { status: 200 });
        }
        // Subsequent reconnect attempts fail with 503 to verify bounded 1s/2s/4s retries.
        return new Response(JSON.stringify({ error: { code: 'RETRY' } }), { status: 503 });
      }
      return new Response('{}', { status: 404 });
    },
  });

  required(sseDom.ids.get('conv-prompt-input')).value = 'Test reconnect timing';
  required(sseDom.ids.get('conv-composer-form')).submit();
  // Drain stream/microtask ticks so attempt 1 processes fragmented + duplicate + gap and schedules retry 1 (1000ms).
  for (let i = 0; i < 20; i++) await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(scheduledDelays.includes(45000), true, 'Must arm 45s silence timer');
  assert.equal(scheduledDelays.includes(1000), true, 'Retry 1 delay must be 1000ms');

  // Fire retry timers 1000ms -> 2000ms -> 4000ms -> exhausted.
  for (const expectedDelay of [1000, 2000, 4000]) {
    const entry = [...pendingTimers.entries()].find(([, fn]) => fn !== undefined);
    // Find the retry timer (non-silence) or latest scheduled timer for the expected delay.
    const idx = scheduledDelays.lastIndexOf(expectedDelay);
    assert.ok(idx >= 0, `Missing scheduled delay ${expectedDelay}`);
    const retryEntry = [...pendingTimers.entries()].at(-1);
    assert.ok(retryEntry && entry);
    pendingTimers.delete(retryEntry[0]);
    retryEntry[1]();
    for (let i = 0; i < 20; i++) await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.equal(lastEventHeaders[0], null);
  assert.equal(lastEventHeaders[1], '1', 'Reconnect must send Last-Event-ID: 1');
  assert.match(sseDom.thread().textContent, /Mất kết nối lịch sử hoạt động sau các lần thử lại giới hạn/u);

  // Triggering the 45s silence timer on a quiet open stream aborts and schedules reconnect (1000ms).
  const silenceDelays: number[] = [];
  const silenceTimers = new Map<number, { cb: () => void; ms: number }>();
  let silenceNextId = 1;
  let silenceAttempts = 0;
  const silenceDom = mountStudioDom({
    baseUrl: 'http://127.0.0.1:0',
    token: 'tok',
    timerHook: {
      setTimeout: (cb, ms) => {
        const id = silenceNextId++;
        silenceDelays.push(ms);
        silenceTimers.set(id, { cb, ms });
        return id;
      },
      clearTimeout: handle => {
        if (typeof handle === 'number') silenceTimers.delete(handle);
      },
    },
    customFetch: async (input, init) => {
      const url = String(input);
      if (url === '/api/conversations/questions' && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, result: { activityId: 'act-sil', sessionId: 's-sil', taskId: 't-sil' } }), { status: 202 });
      }
      if (url === '/api/activity/act-sil') {
        silenceAttempts += 1;
        const stream = new ReadableStream({
          start(controller) {
            if (silenceAttempts === 1) {
              controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"activityId":"act-sil","sequence":1,"workflow":"questions","kind":"started","stage":"admitted","summary":"Admitted"}\n\n'));
            }
            // Leave stream open without closing so silence timer fires.
          },
        });
        return new Response(stream, { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
  });

  required(silenceDom.ids.get('conv-prompt-input')).value = 'Test 45s silence';
  required(silenceDom.ids.get('conv-composer-form')).submit();
  for (let i = 0; i < 20; i++) await new Promise<void>(resolve => setImmediate(resolve));
  const activeSilence = [...silenceTimers.entries()].find(([, v]) => v.ms === 45000);
  assert.ok(activeSilence, 'Expected active 45s silence timer');
  silenceTimers.delete(activeSilence[0]);
  activeSilence[1].cb();
  for (let i = 0; i < 10; i++) await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(silenceDelays.includes(1000), true, '45s silence must schedule 1000ms reconnect');
});

test('Vietnamese questions welcome fills examples without submitting, separates outcome kinds, isolates sources across sessions, and restores focus', () => {
  class QEl {
    tagName: string;
    className = '';
    textContent = '';
    value = '';
    title = '';
    placeholder = '';
    type = '';
    hidden = false;
    disabled = false;
    focused = false;
    tabIndex = 0;
    isConnected = true;
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: QEl[] = [];
    listeners = new Map<string, ((ev?: unknown) => void)[]>();
    trigger: QEl | null = null;
    constructor(tag: string) {
      this.tagName = tag.toLowerCase();
    }
    get firstChild(): QEl | undefined {
      return this.children[0];
    }
    classList = {
      add: (n: string) => {
        if (!this.className.split(/\s+/u).includes(n)) this.className = `${this.className} ${n}`.trim();
      },
      remove: (n: string) => {
        this.className = this.className
          .split(/\s+/u)
          .filter(x => x && x !== n)
          .join(' ');
      },
      contains: (n: string) => this.className.split(/\s+/u).includes(n),
      toggle: (n: string, force?: boolean) => {
        const on = force ?? !this.classList.contains(n);
        this.classList.remove(n);
        if (on) this.classList.add(n);
        return on;
      },
    };
    appendChild(child: QEl): QEl {
      this.children.push(child);
      return child;
    }
    replaceChildren(): void {
      this.children.length = 0;
    }
    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
      if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    addEventListener(k: string, fn: (ev?: unknown) => void): void {
      this.listeners.set(k, [...(this.listeners.get(k) ?? []), fn]);
    }
    click(): void {
      if (!this.disabled) {
        for (const fn of this.listeners.get('click') ?? []) fn.call(this, { preventDefault: () => undefined });
      }
    }
    focus(): void {
      this.focused = true;
    }
    querySelector(sel: string): QEl | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel: string): QEl[] {
      const out: QEl[] = [];
      const walk = (n: QEl) => {
        for (const c of n.children) {
          if ((sel.startsWith('.') && c.classList.contains(sel.slice(1))) || (sel.startsWith('[') && c.attrs.has(sel.slice(1, -1))) || c.tagName === sel) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    allText(): string {
      return this.textContent + this.children.map(c => c.allText()).join(' ');
    }
  }
  const nodes: Record<string, QEl> = {};
  for (const id of ['conv-slice-fields', 'conv-submit-btn', 'conv-prompt-input', 'rag-panel', 'rag-history', 'rag-title', 'rag-repo', 'rag-project', 'rag-new']) {
    nodes[id] = new QEl(id === 'conv-prompt-input' ? 'textarea' : id === 'conv-submit-btn' || id === 'rag-new' ? 'button' : 'div');
  }
  required(nodes['rag-project'], 'rag-project').textContent = 'Demo Repo';
  required(nodes['rag-panel'], 'rag-panel').hidden = true;
  const thread = new QEl('section');
  const docListeners = new Map<string, ((ev: unknown) => void)[]>();
  const body = new QEl('body');
  let lastStatus = '';
  let triageHistoryCalled = false;
  const state = {
    workflow: 'questions',
    statusLabel: 'Ready',
    error: null as string | null,
    streamBroken: false,
    pendingSubmit: false,
    target: { name: 'Demo Repo', selection: 'sel-1', questions: true, repair: true },
    recent: [] as unknown[],
    questions: {
      generation: 0,
      sessionId: null as string | null,
      sessionVersion: 0,
      taskId: null as string | null,
      turnId: null as string | null,
      repositoryId: '',
      expired: false,
      draft: '',
      turns: [] as unknown[],
      pendingActivityId: null,
      lastResult: null,
      project: null,
    },
    repair: { experimentId: null },
  };
  const h = (tag: string, cls: string | null, txt?: string) => {
    const el = new QEl(tag);
    if (cls) el.className = cls;
    if (txt !== undefined) el.textContent = txt;
    return el;
  };
  const ctx = {
    state,
    h,
    byId: (id: string) => nodes[id] ?? null,
    clearEl: (el: QEl) => el.replaceChildren(),
    renderActivityDetails: () => undefined,
    setStatus: (s: string) => {
      lastStatus = s;
      state.statusLabel = s;
    },
    renderAll: () => undefined,
  };
  const result = runInNewContext(
    `var sliceHandlers = { triage: { history: function () { onTriageHistory(); } } };
     var auto = null, picker = null;
     function isTask(wf) { return wf === 'review' || wf === 'recovery'; }
     function clearAuto() {}
     function initialState() { return { questions: { generation: 0, sessionId: null, sessionVersion: 0, taskId: null, turnId: null, repositoryId: '', expired: false, draft: '', turns: [], pendingActivityId: null, lastResult: null } }; }
     function renderAll() {}
     ${CONVERSATION_QUESTIONS_SCRIPT}
     bindRagKeys();
     sliceHandlers.questions.render(thread, ctx);
     var welcomeText = thread.allText();
     var exBtn = thread.querySelector('.rag-example');
     exBtn.click();
     var filledText = nodes['conv-prompt-input'].value;
     var promptFocusedAfterExample = nodes['conv-prompt-input'].focused;
     var turnsAfterExample = state.questions.turns.length;

     // Render answered turn with citation, open via button, close via Escape -> focus restored
     state.questions.turns = [{
       question: 'Where is overlap?',
       activityId: 'a1',
       result: {
         kind: 'answered',
         status: 'completed',
         claims: [{ claimId: 'c1', text: 'Uses inclusive check', kind: 'observation', sources: [0] }],
         citations: [{ path: 'src/overlap.py', startLine: 1, endLine: 3, excerpt: 'return a <= b' }],
         limitations: [],
       },
     }];
     thread.replaceChildren();
     sliceHandlers.questions.render(thread, ctx);
     var srcBtn = thread.querySelector('.rag-sources');
     srcBtn.click();
     var panelOpen = !nodes['rag-panel'].hidden;
     // Simulate switching sessions closes the panel (no cross-session source leak)
     syncRagShell();
     var panelClosedOnSync = nodes['rag-panel'].hidden;
     // Open again and dismiss with Escape -> restores focus to trigger
     srcBtn.focused = false;
     srcBtn.click();
     escapeKey();
     var focusRestored = srcBtn.focused;

     // Outcome kinds: insufficient-evidence, budget-exhausted, blocked, failed must not report Answered
     var kinds = ['insufficient-evidence', 'budget-exhausted', 'blocked', 'failed'].map(function (k) {
       state.questions.turns = [{ question: 'Q', activityId: 'a-' + k, result: { kind: k, status: 'completed', claims: [], citations: [], limitations: [] } }];
       thread.replaceChildren();
       sliceHandlers.questions.render(thread, ctx);
       return {
         kind: k,
         text: thread.allText(),
         hasSources: Boolean(thread.querySelector('.rag-sources')),
       };
     });

     // syncRagShell preserves triage and repair history branches
     state.workflow = 'triage';
     syncRagShell();
     state.workflow = 'repair';
     syncRagShell();
     var repairTitle = nodes['rag-title'].textContent;

     ({ welcomeText, filledText, promptFocusedAfterExample, turnsAfterExample, panelOpen, panelClosedOnSync, focusRestored, kinds, repairTitle })`,
    {
      thread,
      ctx,
      nodes,
      state,
      h,
      byId: (id: string) => nodes[id] ?? null,
      clearEl: (el: QEl) => el.replaceChildren(),
      setStatus: (s: string) => {
        lastStatus = s;
        state.statusLabel = s;
      },
      document: {
        body,
        createElement: (tag: string) => new QEl(tag),
        addEventListener: (k: string, fn: (ev: unknown) => void) => {
          docListeners.set(k, [...(docListeners.get(k) ?? []), fn]);
        },
      },
      onTriageHistory: () => {
        triageHistoryCalled = true;
      },
      escapeKey: () => {
        for (const fn of docListeners.get('keydown') ?? []) fn({ key: 'Escape' });
      },
    },
  ) as {
    welcomeText: string;
    filledText: string;
    promptFocusedAfterExample: boolean;
    turnsAfterExample: number;
    panelOpen: boolean;
    panelClosedOnSync: boolean;
    focusRestored: boolean;
    kinds: { kind: string; text: string; hasSources: boolean }[];
    repairTitle: string;
  };

  assert.match(result.welcomeText, /Dự án: Demo Repo/u);
  assert.match(result.welcomeText, /Chỉ đọc/u);
  assert.ok(result.filledText.length > 0);
  assert.equal(result.promptFocusedAfterExample, true);
  assert.equal(result.turnsAfterExample, 0, 'Example button must not auto-submit');
  assert.equal(result.panelOpen, true);
  assert.equal(result.panelClosedOnSync, true, 'Switching sessions must close open source panel');
  assert.equal(result.focusRestored, true, 'Escape must restore focus to citation trigger');
  assert.equal(triageHistoryCalled, true, 'syncRagShell must preserve triage history branch');
  assert.equal(result.repairTitle, 'Sửa lỗi', 'syncRagShell must preserve repair history branch');
  assert.equal(lastStatus, '');

  for (const row of result.kinds) {
    assert.equal(row.hasSources, false, `${row.kind} must not show fake citations`);
    assert.doesNotMatch(row.text, /Đã trả lời/u, `${row.kind} must not report Answered`);
  }

  // Default static workflow heading in #rag-project must not be labeled as a project name.
  const noRepoNodes: Record<string, QEl> = {
    'conv-slice-fields': new QEl('div'),
    'conv-submit-btn': new QEl('button'),
    'conv-prompt-input': new QEl('textarea'),
    'rag-project': Object.assign(new QEl('strong'), { textContent: 'Hỏi đáp mã nguồn' }),
  };
  const noRepoThread = new QEl('section');
  const noRepoState = { ...state, target: null, questions: { ...state.questions, project: null, turns: [] } };
  runInNewContext(
    `var sliceHandlers = {};
     var auto = null, picker = null;
     function isTask() { return false; }
     function clearAuto() {}
     function initialState() { return { questions: {} }; }
     function renderAll() {}
     ${CONVERSATION_QUESTIONS_SCRIPT}
     sliceHandlers.questions.render(thread, ctx);`,
    {
      thread: noRepoThread,
      ctx: { ...ctx, state: noRepoState, byId: (id: string) => noRepoNodes[id] ?? null },
      state: noRepoState,
      h,
      byId: (id: string) => noRepoNodes[id] ?? null,
      clearEl: (el: QEl) => el.replaceChildren(),
      document: { body: new QEl('body'), createElement: (tag: string) => new QEl(tag), addEventListener: () => undefined },
    },
  );
  assert.doesNotMatch(noRepoThread.allText(), /Dự án:\s*Hỏi đáp mã nguồn/u, 'Default workflow heading must not be presented as a project name');
  assert.match(noRepoThread.allText(), /Chỉ đọc/u);
});
