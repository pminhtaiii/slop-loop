/** Controlled browser checks exercise the shipped Studio script through its DOM and HTTP boundary. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { renderWorkspaceUiHtml } from '../../../src/runtime/workspace-ui-html.ts';

class Element {
  readonly children: Element[] = [];
  readonly listeners = new Map<string, (() => void)[]>();
  readonly attrs = new Map<string, string>();
  readonly properties = new Map<string, string>();
  readonly style = {
    setProperty: (key: string, value: string): void => {
      this.properties.set(key, value);
    },
  };
  className = '';
  value = '';
  disabled = false;
  focused = false;
  private text = '';
  readonly classList = {
    add: (name: string): void => {
      this.className += ' ' + name;
    },
    remove: (name: string): void => {
      this.className = this.className
        .split(' ')
        .filter(part => part !== name)
        .join(' ');
    },
    contains: (name: string): boolean => this.className.split(' ').includes(name),
    toggle: (name: string, force?: boolean): boolean => {
      const enabled = force ?? !this.classList.contains(name);
      this.classList.remove(name);
      if (enabled) this.classList.add(name);
      return enabled;
    },
  };
  get textContent(): string {
    return this.text + this.children.map(child => child.textContent).join('');
  }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
  }
  get firstChild(): Element | undefined {
    return this.children[0];
  }
  appendChild(child: Element): Element {
    this.children.push(child);
    return child;
  }
  removeChild(child: Element): void {
    this.children.splice(this.children.indexOf(child), 1);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  addEventListener(name: string, listener: () => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  click(): void {
    if (!this.disabled) this.listeners.get('click')?.forEach(listener => listener());
  }
  focus(): void {
    this.focused = true;
  }
  cloneNode(): Element {
    const copy = new Element();
    copy.value = this.value;
    copy.textContent = this.textContent;
    return copy;
  }
}

function required<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined);
  return value;
}

interface Request {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}
interface ResponseBody {
  readonly status?: number;
  readonly result: unknown;
}
type Reply = (request: Request) => ResponseBody | Promise<ResponseBody>;
async function browser(
  reply: Reply,
  restore: boolean | readonly string[] = true,
  now: () => number = Date.now,
): Promise<{
  readonly ids: Map<string, Element>;
  readonly requests: Request[];
  readonly stored: ReadonlyMap<string, string>;
  readonly button: (label: string) => Element;
  readonly advance: (ms: number) => Promise<void>;
  readonly escape: () => void;
}> {
  const documentEvents = new Map<string, ((event: { readonly key: string }) => void)[]>();
  const html = renderWorkspaceUiHtml();
  const ids = new Map([...html.matchAll(/id="([^"]+)"/gu)].map(match => [required(match[1]), new Element()]));
  const requests: Request[] = [];
  let timerMs = 0;
  let nextTimerId = 0;
  const timers = new Map<number, { readonly at: number; readonly callback: () => void }>();
  const stored = new Map<string, string>([['slop_workspace_token', 'controlled-ui-token']]);
  if (restore) {
    const runIds = typeof restore === 'boolean' ? ['exp-1'] : restore;
    stored.set('slop_workspace_runs', JSON.stringify({ ids: runIds, activeId: runIds[0] }));
  }
  const storage = {
    getItem: (key: string): string | null => stored.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      stored.set(key, value);
    },
    removeItem: (key: string): void => {
      stored.delete(key);
    },
  };
  const document = {
    getElementById: (id: string): Element | null => ids.get(id) ?? null,
    createElement: (): Element => new Element(),
    createTextNode: (text: string): Element => {
      const element = new Element();
      element.textContent = text;
      return element;
    },
    querySelector: (): null => null,
    querySelectorAll: (): readonly Element[] => [],
    addEventListener: (name: string, listener: (event: { readonly key: string }) => void): void => {
      documentEvents.set(name, [...(documentEvents.get(name) ?? []), listener]);
    },
    documentElement: new Element(),
    body: new Element(),
  };
  const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(script);
  runInNewContext(script, {
    document,
    window: { innerWidth: 1440, addEventListener: (): undefined => undefined },
    navigator: { platform: 'Windows' },
    localStorage: storage,
    sessionStorage: storage,
    setTimeout: (callback: () => void, delay: number): number => {
      const id = ++nextTimerId;
      timers.set(id, { at: timerMs + delay, callback });
      return id;
    },
    clearTimeout: (id: number): void => {
      timers.delete(id);
    },
    Date: class extends Date {
      static override now(): number {
        return now();
      }
    },
    console,
    fetch: async (path: string, init: { readonly method: string; readonly body?: string }): Promise<Response> => {
      const request = { path, method: init.method, body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined };
      requests.push(request);
      const response =
        path === '/api/catalog'
          ? { result: { profileId: 'profile-1', repositoryIds: ['repo-admitted-only'], checkSetIds: ['checks-admitted-only'], cases: [] } }
          : path === '/api/uc04/status'
            ? { result: {} }
            : await reply(request);
      return new Response(JSON.stringify({ ok: (response.status ?? 200) < 400, ...(response.status && response.status >= 400 ? { error: response.result } : { result: response.result }) }), {
        status: response.status ?? 200,
      });
    },
  });
  await settle();
  const button = (label: string): Element => {
    const visit = (element: Element): Element | undefined => (element.textContent === label && element.listeners.has('click') ? element : element.children.map(visit).find(Boolean));
    const found = [...ids.values()].map(visit).find(Boolean);
    assert.ok(found, `Missing button ${label}`);
    return found;
  };
  const advance = async (ms: number): Promise<void> => {
    timerMs += ms;
    const due = [...timers].filter(([, timer]) => timer.at <= timerMs);
    for (const [id, timer] of due) {
      timers.delete(id);
      timer.callback();
    }
    await settle();
  };
  return { ids, requests, stored, button, advance, escape: () => documentEvents.get('keydown')?.forEach(listener => listener({ key: 'Escape' })) };
}
async function settle(): Promise<void> {
  for (let index = 0; index < 6; index++) await new Promise<void>(resolve => setImmediate(resolve));
}

test('Studio submits explicit bug fields as canonical intake without rewriting user intent', async () => {
  const ui = await browser(() => ({ result: { experiment: { experimentId: 'exp-new', status: 'incomplete', milestones: [] } } }), false);
  const fields: Record<string, string> = {
    'main-prompt': 'Handle division by zero',
    'bug-observed': 'ZeroDivisionError',
    'bug-expected': 'Raise CalculationError',
    'bug-acceptance': 'divide(10, 0) raises CalculationError\ndivide(10, 2) returns 5',
    'bug-cmd': 'pytest',
    'bug-constraints': 'Preserve tests',
    'bug-repo': 'https://example.invalid/issues/24',
  };
  for (const [id, value] of Object.entries(fields)) {
    assert.ok(ui.ids.has(id), `Missing form field ${id}`);
    required(ui.ids.get(id)).value = value;
  }
  required(ui.ids.get('btn-send')).click();
  await settle();
  const posted = ui.requests.find(request => request.method === 'POST' && request.path === '/api/experiments');
  assert.ok(posted);
  assert.deepEqual(posted.body?.source, {
    kind: 'bug',
    repositoryId: 'repo-admitted-only',
    checkSetId: 'checks-admitted-only',
    bugInput: {
      goal: fields['main-prompt'],
      observedBehavior: fields['bug-observed'],
      expectedBehavior: fields['bug-expected'],
      reproduction: 'pytest',
      acceptanceCriteria: ['divide(10, 0) raises CalculationError', 'divide(10, 2) returns 5'],
      constraints: ['Preserve tests', 'User reference (context only): https://example.invalid/issues/24'],
    },
  });
  assert.match(renderWorkspaceUiHtml(), /Reference URL or path \(context only/);
});

test('Missing expected behavior opens the required options and focuses the field without starting a run', async () => {
  const ui = await browser(() => ({ result: {} }), false);
  required(ui.ids.get('main-prompt')).value = 'Handle division by zero';
  required(ui.ids.get('bug-observed')).value = 'ZeroDivisionError';
  required(ui.ids.get('bug-cmd')).value = 'pytest';
  required(ui.ids.get('bug-acceptance')).value = 'Raise CalculationError';
  assert.equal(required(ui.ids.get('bug-cmd-row')).classList.contains('hidden'), true);
  required(ui.ids.get('btn-send')).click();
  await settle();
  assert.equal(required(ui.ids.get('bug-cmd-row')).classList.contains('hidden'), false);
  assert.equal(required(ui.ids.get('bug-expected')).focused, true);
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );
});

test('Studio run latency includes time spent creating the experiment', async () => {
  let nowMs = 1000;
  const ui = await browser(
    request => {
      if (request.method === 'POST' && request.path === '/api/experiments') {
        nowMs += 80_000;
        return { result: { experiment: { experimentId: 'exp-slow-create', status: 'running', milestones: [] } } };
      }
      nowMs += 250;
      return { result: { experimentId: 'exp-slow-create', status: 'completed', milestones: [] } };
    },
    false,
    () => nowMs,
  );
  for (const [id, value] of Object.entries({
    'main-prompt': 'Handle division by zero',
    'bug-observed': 'ZeroDivisionError',
    'bug-expected': 'Raise CalculationError',
    'bug-acceptance': 'divide(10, 0) raises CalculationError',
    'bug-cmd': 'pytest',
  }))
    required(ui.ids.get(id)).value = value;

  required(ui.ids.get('btn-send')).click();
  await settle();

  assert.equal(required(ui.ids.get('m-latency')).textContent, '80.25s');
});

const DIGEST = 'sha256:' + 'a'.repeat(64);
function approval(mode = 'waiting'): unknown {
  return {
    control: { mode, version: 4 },
    binding: { actionKind: 'fix_plan', status: 'pending' },
    presentation: {
      requestVersion: 7,
      presentationDigest: DIGEST,
      page: { pageCount: 1 },
      elements: { action: 'Add a divisor guard', necessity: 'Prevent ZeroDivisionError', targets: ['src/calculator.py'], consequences: 'Scoped repair only', verificationStatus: 'Not verified' },
    },
    inspection: { presentationDigest: DIGEST, pages: ['{"kind":"run_command","argv":["--exact-action=visible"]}'] },
  };
}
const waiting = {
  id: 'exp-1',
  status: 'waiting-approval',
  version: 3,
  control: { taskVersion: 2, controlVersion: 4 },
  milestones: [
    { kind: 'investigation_completed', outcome: 'success' },
    { kind: 'plan_proposed', outcome: 'info' },
  ],
};

test('A late failed read withdraws its own consent without disturbing another selected run', async () => {
  let deferA = false;
  const pendingA: ((response: ResponseBody) => void)[] = [];
  const ui = await browser(
    request => {
      if (request.path.endsWith('/approval')) return { result: approval() };
      if (request.path === '/api/experiments/exp-1' && deferA) return new Promise<ResponseBody>(resolve => pendingA.push(resolve));
      return { result: { ...waiting, id: request.path.endsWith('/exp-2') ? 'exp-2' : 'exp-1' } };
    },
    ['exp-1', 'exp-2'],
  );
  deferA = true;
  await ui.advance(1500);
  ui.button('exp-2loading').click();
  await settle();
  assert.equal(ui.button('Approve Action').disabled, false);
  await ui.advance(500);
  required(pendingA.shift())({ status: 503, result: 'A_READ_FAILED' });
  await settle();
  assert.equal(ui.button('Approve Action').disabled, false);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('A_READ_FAILED'), false);
  const beforePoll = ui.requests.length;
  await ui.advance(999);
  assert.equal(ui.requests.length, beforePoll);
  await ui.advance(1);
  assert.equal(ui.requests.length - beforePoll, 2);
  assert.equal(ui.requests.at(-1)?.path, '/api/experiments/exp-2/approval');

  ui.button('exp-1waiting-approval').click();
  await settle();
  required(ui.ids.get('btn-open-theme')).click();
  ui.escape();
  assert.equal(ui.button('Approve Action').disabled, true);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes(DIGEST), false);
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );
  required(pendingA.shift())({ result: waiting });
  await settle();
});

test('Returning to a run preserves its newer approval when an older read finishes', async () => {
  for (const stage of ['experiment', 'approval']) {
    for (const outcome of ['success', 'failure']) {
      let deferOnce = false;
      let freshA = false;
      let finishOldRead: ((response: ResponseBody) => void) | undefined;
      const freshDigest = 'sha256:' + 'b'.repeat(64);
      const freshOwner = {
        ...(approval() as Record<string, unknown>),
        presentation: { requestVersion: 8, presentationDigest: freshDigest, page: { pageCount: 1 }, elements: { action: 'Fresh A action' } },
        inspection: { presentationDigest: freshDigest, pages: ['fresh A exact action'] },
      };
      const ui = await browser(
        request => {
          const deferredPath = '/api/experiments/exp-1' + (stage === 'approval' ? '/approval' : '');
          if (deferOnce && request.path === deferredPath) {
            deferOnce = false;
            return new Promise<ResponseBody>(resolve => {
              finishOldRead = resolve;
            });
          }
          if (request.path.endsWith('/approval')) return { result: freshA && request.path.includes('/exp-1/') ? freshOwner : approval() };
          return { result: { ...waiting, id: request.path.endsWith('/exp-2') ? 'exp-2' : 'exp-1' } };
        },
        ['exp-1', 'exp-2'],
      );
      deferOnce = true;
      await ui.advance(1500);
      ui.button('exp-2loading').click();
      await settle();
      freshA = true;
      ui.button('exp-1waiting-approval').click();
      await settle();
      assert.match(required(ui.ids.get('chat-feed')).textContent, /Fresh A action/);
      required(finishOldRead)(outcome === 'failure' ? { status: 503, result: 'OLD_A_READ_FAILED' } : { result: stage === 'approval' ? approval() : { ...waiting, status: 'completed' } });
      await settle();
      assert.match(required(ui.ids.get('chat-feed')).textContent, /Fresh A action/);
      assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('OLD_A_READ_FAILED'), false);
      assert.equal(ui.button('Approve Action').disabled, false);
      assert.equal(required(ui.ids.get('conn-pill')).textContent, 'Live Host');
      assert.equal(
        ui.requests.some(request => request.method === 'POST'),
        false,
      );
    }
  }
});

test('A late successful read cannot fetch another run approval or replace its display and poll', async () => {
  for (const stage of ['experiment', 'approval']) {
    let deferOnce = false;
    let finishOldRead: ((response: ResponseBody) => void) | undefined;
    const bDigest = 'sha256:' + 'b'.repeat(64);
    const bOwner = {
      ...(approval() as Record<string, unknown>),
      presentation: { requestVersion: 8, presentationDigest: bDigest, page: { pageCount: 1 }, elements: { action: 'Current B action' } },
      inspection: { presentationDigest: bDigest, pages: ['B exact action'] },
    };
    const ui = await browser(
      request => {
        const deferredPath = '/api/experiments/exp-1' + (stage === 'approval' ? '/approval' : '');
        if (deferOnce && request.path === deferredPath) {
          deferOnce = false;
          return new Promise<ResponseBody>(resolve => {
            finishOldRead = resolve;
          });
        }
        if (request.path.endsWith('/approval')) return { result: request.path.includes('/exp-2/') ? bOwner : approval() };
        return { result: { ...waiting, id: request.path.endsWith('/exp-2') ? 'exp-2' : 'exp-1' } };
      },
      ['exp-1', 'exp-2'],
    );
    deferOnce = true;
    await ui.advance(1500);
    ui.button('exp-2loading').click();
    await settle();
    await ui.advance(500);
    const beforeOldResponse = ui.requests.length;
    required(finishOldRead)({ result: stage === 'approval' ? approval() : waiting });
    await settle();
    assert.equal(ui.requests.length, beforeOldResponse);
    assert.match(required(ui.ids.get('chat-feed')).textContent, /Current B action/);
    assert.equal(required(ui.ids.get('chat-feed')).textContent.includes(DIGEST), false);
    assert.equal(ui.button('Approve Action').disabled, false);
    await ui.advance(999);
    assert.equal(ui.requests.length, beforeOldResponse);
    await ui.advance(1);
    assert.equal(ui.requests.length - beforeOldResponse, 2);
    assert.equal(ui.requests.at(-1)?.path, '/api/experiments/exp-2/approval');
    assert.equal(
      ui.requests.some(request => request.method === 'POST'),
      false,
    );
  }
});

test('A late failed read cannot replace another run failure notice or recovery timer', async () => {
  let deferA = false;
  let failB = false;
  let finishA: ((response: ResponseBody) => void) | undefined;
  const ui = await browser(
    request => {
      if (request.path === '/api/experiments/exp-1' && deferA)
        return new Promise<ResponseBody>(resolve => {
          finishA = resolve;
        });
      if (request.path === '/api/experiments/exp-2' && failB) return { status: 503, result: 'B_READ_FAILED' };
      if (request.path.endsWith('/approval')) return { result: approval() };
      return { result: { ...waiting, id: request.path.endsWith('/exp-2') ? 'exp-2' : 'exp-1' } };
    },
    ['exp-1', 'exp-2'],
  );
  deferA = true;
  await ui.advance(1500);
  failB = true;
  ui.button('exp-2loading').click();
  await settle();
  await ui.advance(500);
  required(finishA)({ status: 503, result: 'A_READ_FAILED' });
  await settle();
  assert.match(required(ui.ids.get('chat-feed')).textContent, /B_READ_FAILED/);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('A_READ_FAILED'), false);
  const beforeRecovery = ui.requests.length;
  failB = false;
  await ui.advance(999);
  assert.equal(ui.requests.length, beforeRecovery);
  await ui.advance(1);
  assert.equal(ui.requests.length - beforeRecovery, 2);
  assert.equal(ui.button('Approve Action').disabled, false);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('B_READ_FAILED'), false);
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );
});

test('A transient experiment read failure withdraws consent and recovers on normal polling', async () => {
  let unavailable = false;
  const freshDigest = 'sha256:' + 'b'.repeat(64);
  let owner = approval();
  const ui = await browser(request => {
    if (request.path.endsWith('/approval')) return { result: owner };
    return unavailable ? { status: 500, result: 'SERVICE_ERROR' } : { result: waiting };
  });
  assert.equal(ui.button('Approve Action').disabled, false);

  unavailable = true;
  await ui.advance(1500);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /SERVICE_ERROR/);
  assert.equal(ui.button('Approve Action').disabled, true);
  ui.button('Approve Action').click();
  ui.button('Reject').click();
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );

  unavailable = false;
  const current = approval() as Record<string, unknown>;
  owner = {
    ...current,
    presentation: { requestVersion: 8, presentationDigest: freshDigest, page: { pageCount: 1 }, elements: { action: 'Fresh owner plan' } },
    inspection: { presentationDigest: freshDigest, pages: ['fresh exact action'] },
  };
  const beforeRecovery = ui.requests.length;
  await ui.advance(1499);
  assert.equal(ui.requests.length, beforeRecovery);
  await ui.advance(1);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /Fresh owner plan/);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('SERVICE_ERROR'), false);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes(DIGEST), false);
  assert.equal(ui.button('Approve Action').disabled, false);
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );
});

test('Transient experiment and approval read failures keep one normal recovery poll without mutations', async () => {
  for (const endpoint of ['/api/experiments/exp-1', '/api/experiments/exp-1/approval']) {
    for (const failure of [500, 503, 'network'] as const) {
      let unavailable = false;
      const ui = await browser(request => {
        if (unavailable && request.path === endpoint) {
          if (failure === 'network') throw new TypeError('Network read unavailable');
          return { status: failure, result: 'SERVICE_ERROR' };
        }
        return { result: request.path.endsWith('/approval') ? approval() : waiting };
      });
      unavailable = true;
      await ui.advance(1500);
      assert.equal(ui.button('Approve Action').disabled, true);
      assert.match(required(ui.ids.get('chat-feed')).textContent, /SERVICE_ERROR|Network read unavailable/);
      const afterFailure = ui.requests.length;
      await ui.advance(1499);
      assert.equal(ui.requests.length, afterFailure);
      await ui.advance(1);
      assert.equal(ui.requests.length - afterFailure, endpoint.endsWith('/approval') ? 2 : 1);
      assert.equal(ui.button('Approve Action').disabled, true);

      unavailable = false;
      await ui.advance(1500);
      assert.equal(ui.button('Approve Action').disabled, false);
      assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('SERVICE_ERROR'), false);
      assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('Network read unavailable'), false);
      assert.equal(
        ui.requests.some(request => request.method === 'POST'),
        false,
      );
    }
  }
});

test('Forbidden experiment and approval reads withdraw consent and stop automatic retries', async () => {
  for (const endpoint of ['/api/experiments/exp-1', '/api/experiments/exp-1/approval']) {
    for (const status of [401, 403]) {
      let unavailable = false;
      const ui = await browser(request => (unavailable && request.path === endpoint ? { status, result: 'ACCESS_DENIED' } : { result: request.path.endsWith('/approval') ? approval() : waiting }));
      unavailable = true;
      await ui.advance(1500);
      assert.equal(ui.button('Approve Action').disabled, true);
      assert.match(required(ui.ids.get('chat-feed')).textContent, /ACCESS_DENIED/);
      ui.button('Approve Action').click();
      ui.button('Reject').click();
      const stoppedAt = ui.requests.length;
      await ui.advance(15_000);
      assert.equal(ui.requests.length, stoppedAt);
      assert.equal(
        ui.requests.some(request => request.method === 'POST'),
        false,
      );
    }
  }
});

test('Polling recovery retains an unrelated decision failure notice', async () => {
  let unavailable = false;
  const ui = await browser(request => {
    if (request.path.endsWith('/decision')) return { status: 409, result: 'DECISION_NOT_RECORDED' };
    if (unavailable) return { status: 503, result: 'SERVICE_ERROR' };
    return { result: request.path.endsWith('/approval') ? approval() : waiting };
  });
  ui.button('Approve Action').click();
  await settle();
  assert.match(required(ui.ids.get('chat-feed')).textContent, /DECISION_NOT_RECORDED/);

  unavailable = true;
  await ui.advance(1500);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /SERVICE_ERROR/);
  unavailable = false;
  await ui.advance(1500);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /DECISION_NOT_RECORDED/);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('SERVICE_ERROR'), false);
  assert.equal(ui.requests.filter(request => request.method === 'POST').length, 1);
});

test('A pending decision failure remains visible when it matches a recovered poll notice', async () => {
  let unavailable = false;
  let finishDecision: ((response: ResponseBody) => void) | undefined;
  const decisionResponse = new Promise<ResponseBody>(resolve => {
    finishDecision = resolve;
  });
  const ui = await browser(request => {
    if (request.path.endsWith('/decision')) return decisionResponse;
    if (unavailable) return { status: 500, result: 'SERVICE_ERROR' };
    return { result: request.path.endsWith('/approval') ? approval() : waiting };
  });
  ui.button('Approve Action').click();
  await settle();
  unavailable = true;
  await ui.advance(1500);
  assert.equal(ui.button('Approve Action').disabled, true);

  unavailable = false;
  required(finishDecision)({ status: 503, result: 'SERVICE_ERROR' });
  await settle();
  await ui.advance(1500);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /SERVICE_ERROR/);
  assert.equal(ui.requests.filter(request => request.method === 'POST').length, 1);
});

test('A missing experiment withdraws saved consent and stops polling without recreating a run', async () => {
  let missing = false;
  const ui = await browser(request => (missing ? { status: 404, result: 'UNKNOWN_EXPERIMENT' } : { result: request.path.endsWith('/approval') ? approval() : waiting }));
  missing = true;
  await ui.advance(1500);
  const saved = JSON.parse(required(ui.stored.get('slop_workspace_runs'))) as { readonly ids: readonly string[]; readonly activeId: string | null };
  assert.deepEqual(saved.ids, []);
  assert.equal(saved.activeId, null);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes(DIGEST), false);
  const stoppedAt = ui.requests.length;
  await ui.advance(15_000);
  assert.equal(ui.requests.length, stoppedAt);
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );
});

test('A missing approval read stops polling without removing its existing experiment', async () => {
  let unavailable = false;
  const ui = await browser(request =>
    unavailable && request.path.endsWith('/approval') ? { status: 404, result: 'APPROVAL_UNAVAILABLE' } : { result: request.path.endsWith('/approval') ? approval() : waiting },
  );
  unavailable = true;
  await ui.advance(1500);
  const saved = JSON.parse(required(ui.stored.get('slop_workspace_runs'))) as { readonly ids: readonly string[]; readonly activeId: string | null };
  assert.deepEqual(saved.ids, ['exp-1']);
  assert.equal(saved.activeId, 'exp-1');
  assert.equal(ui.button('Approve Action').disabled, true);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /APPROVAL_UNAVAILABLE/);
  const stoppedAt = ui.requests.length;
  await ui.advance(15_000);
  assert.equal(ui.requests.length, stoppedAt);
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );
});

test('Studio renders canonical approval and sends its exact version/digest before continuation', async () => {
  const ui = await browser(request => {
    if (request.path.endsWith('/approval')) return { result: approval() };
    if (request.path.endsWith('/decision')) return { result: { outcome: 'ok', eventRef: 'decision-event-1' } };
    if (request.path.endsWith('/directions')) return { result: { experiment: { ...waiting, version: 4 }, receipt: { receiptRef: 'direction-1' } } };
    if (request.path.endsWith('/continue')) return { result: { experiment: { ...waiting, status: 'completed' } } };
    return { result: waiting };
  });
  assert.match(required(ui.ids.get('chat-feed')).textContent, /Add a divisor guard/);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /src\/calculator.py/);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /Inspect exact action/);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /--exact-action=visible/);
  ui.button('Approve Action').click();
  await settle();
  const decision = ui.requests.find(request => request.path.endsWith('/decision'));
  assert.equal(decision?.body?.presentationDigest, DIGEST);
  assert.equal(decision?.body?.expectedVersion, 7);
  assert.equal(decision?.body?.decision, 'approve');
  assert.equal(ui.requests.filter(request => request.method === 'POST' && request.path.endsWith('/continue')).length, 1);
});

test('Studio disables consent when exact inspection is missing or bound to another presentation', async () => {
  for (const inspection of [undefined, { presentationDigest: 'sha256:' + 'b'.repeat(64), pages: ['unrelated command'] }]) {
    const owner = approval() as Record<string, unknown>;
    const ui = await browser(request => ({ result: request.path.endsWith('/approval') ? { ...owner, inspection } : waiting }));
    assert.equal(ui.button('Approve Action').disabled, true);
    ui.button('Approve Action').click();
    await settle();
    assert.equal(
      ui.requests.some(request => request.path.endsWith('/decision')),
      false,
    );
  }
});

test('Repeated investigation milestones cannot mark patch or verification complete', async () => {
  const ui = await browser(request => ({
    result: request.path.endsWith('/approval')
      ? approval()
      : { ...waiting, milestones: [...Array.from({ length: 6 }, () => ({ kind: 'investigation_completed', outcome: 'success' })), { kind: 'plan_proposed', outcome: 'info' }] },
  }));
  const steps = required(ui.ids.get('pipeline-stepper')).children;
  assert.equal(required(steps.find(step => step.textContent === '1. Investigate')).classList.contains('done'), true);
  assert.equal(required(steps.find(step => step.textContent === '3. Approve')).classList.contains('active'), true);
  for (const label of ['4. Patch', '5. Verify', '6. Review', '7. Deliver']) assert.equal(required(steps.find(step => step.textContent === label)).classList.contains('done'), false, label);
});

test('A new patch requires fresh verification and review instead of retaining earlier successful stages', async () => {
  const ui = await browser(request => ({
    result: request.path.endsWith('/approval')
      ? approval()
      : {
          ...waiting,
          milestones: [
            ...waiting.milestones,
            { kind: 'plan_approved', outcome: 'success' },
            { kind: 'patch_applied', outcome: 'success' },
            { kind: 'verification_completed', outcome: 'success' },
            { kind: 'review_completed', outcome: 'success' },
            { kind: 'patch_applied', outcome: 'success' },
          ],
        },
  }));
  const steps = required(ui.ids.get('pipeline-stepper')).children;
  assert.equal(required(steps.find(step => step.textContent === '4. Patch')).classList.contains('done'), true);
  assert.equal(required(steps.find(step => step.textContent === '5. Verify')).classList.contains('active'), true);
  for (const label of ['5. Verify', '6. Review', '7. Deliver']) assert.equal(required(steps.find(step => step.textContent === label)).classList.contains('done'), false, label);
});

test('Reject records only the rejection, preserves the hold and offers explicit directions after reload', async () => {
  let rejected = false;
  const reply: Reply = request => {
    if (request.path.endsWith('/decision')) {
      rejected = true;
      return { result: { outcome: 'paused', eventRef: 'reject-1' } };
    }
    return { result: request.path.endsWith('/approval') ? (rejected ? { control: { mode: 'rejected', version: 5 }, binding: null, presentation: null } : approval()) : waiting };
  };
  const ui = await browser(reply);
  ui.button('Reject').click();
  await settle();
  assert.deepEqual(
    ui.requests.filter(request => request.method === 'POST').map(request => request.path),
    ['/api/experiments/exp-1/decision'],
  );
  assert.match(required(ui.ids.get('chat-feed')).textContent, /Rejected/);
  assert.ok(ui.button('Resume task'));
  assert.ok(ui.button('Revise task'));
  const reloaded = await browser(reply);
  assert.ok(reloaded.button('Resume task'));
  assert.equal(
    reloaded.requests.some(request => request.method === 'POST'),
    false,
  );
});

test('A stale decision refreshes the presentation without silently retrying or continuing', async () => {
  let stale = false;
  const freshDigest = 'sha256:' + 'b'.repeat(64);
  const ui = await browser(request => {
    if (request.path.endsWith('/decision')) {
      stale = true;
      return { status: 409, result: 'stale-request' };
    }
    if (request.path.endsWith('/approval'))
      return { result: stale ? { ...(approval() as object), presentation: { requestVersion: 8, presentationDigest: freshDigest, elements: { action: 'Revised plan' } } } : approval() };
    return { result: waiting };
  });
  ui.button('Approve Action').click();
  await settle();
  assert.equal(ui.requests.filter(request => request.method === 'POST').length, 1);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /Revised plan/);
  assert.match(required(ui.ids.get('chat-feed')).textContent, /stale-request/);
  assert.match(required(ui.ids.get('chat-feed')).textContent, new RegExp(freshDigest));
});

test('A successful HTTP response carrying uncertain approval never issues a direction', async () => {
  const ui = await browser(request => ({
    result: request.path.endsWith('/decision') ? { outcome: 'uncertain', eventRef: 'uncertain-event' } : request.path.endsWith('/approval') ? approval() : waiting,
  }));
  ui.button('Approve Action').click();
  await settle();
  assert.equal(ui.requests.filter(request => request.method === 'POST').length, 1);
});

test('Losing the approval read clears old consent controls instead of reusing a stale presentation', async () => {
  let unavailable = false;
  const ui = await browser(request => {
    if (request.path.endsWith('/decision')) {
      unavailable = true;
      return { status: 409, result: 'stale-request' };
    }
    if (request.path.endsWith('/approval')) return unavailable ? { status: 503, result: 'APPROVAL_UNAVAILABLE' } : { result: approval() };
    return { result: waiting };
  });
  ui.button('Approve Action').click();
  await settle();
  assert.equal(ui.button('Approve Action').disabled, true);
  ui.button('Approve Action').click();
  assert.equal(ui.requests.filter(request => request.method === 'POST').length, 1);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes(DIGEST), false);
});

test('Explicit revise forwards owner versions and feedback; refusal keeps the task stopped', async () => {
  const ui = await browser(request => {
    if (request.path.endsWith('/directions')) return { status: 409, result: 'REVISION_DIRECTION_UNAVAILABLE' };
    return {
      result: request.path.endsWith('/approval') ? { control: { mode: 'rejected', version: 5 }, binding: null, presentation: null } : { ...waiting, control: { taskVersion: 8, controlVersion: 5 } },
    };
  });
  ui.button('Revise task').click();
  await settle();
  const post = ui.requests.find(request => request.method === 'POST');
  assert.equal(post?.path, '/api/experiments/exp-1/directions');
  assert.equal(post?.body?.kind, 'revise');
  assert.equal(post?.body?.expectedTaskVersion, 8);
  assert.equal(post?.body?.expectedControlVersion, 5);
  assert.equal(
    ui.requests.some(request => request.path.endsWith('/continue')),
    false,
  );
  assert.match(required(ui.ids.get('chat-feed')).textContent, /REVISION_DIRECTION_UNAVAILABLE/);
});

test('An unavailable experiment clears its saved browser entry without starting another task', async () => {
  const ui = await browser(() => ({ status: 404, result: 'UNKNOWN_EXPERIMENT' }));
  const saved = JSON.parse(required(ui.stored.get('slop_workspace_runs'))) as { readonly ids: readonly string[]; readonly activeId: string | null };
  assert.deepEqual(saved.ids, []);
  assert.equal(saved.activeId, null);
  assert.equal(required(ui.ids.get('chat-feed')).textContent.includes('exp-1'), false);
  assert.equal(
    ui.requests.some(request => request.method === 'POST'),
    false,
  );
});
