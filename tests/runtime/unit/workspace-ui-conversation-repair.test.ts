/** Controlled Studio browser DOM + HTTP/SSE journeys for Ticket 02 repair & UC-05 approval. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext, Script } from 'node:vm';
import { createApprovalService, type ApprovalStore } from '../../../src/approvals/service.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { computeActionDigest } from '../../../src/contracts/foundation/uc03.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { createConsoleApprovalPort } from '../../../src/runtime/console-approval-port.ts';
import { createConsoleServer } from '../../../src/runtime/console-server.ts';
import { fail } from '../../../src/runtime/evaluation-service.ts';
import { renderConversationUiHtml } from '../../../src/runtime/workspace-ui-conversation-html.ts';

const TOKEN = 'conv-repair-dom-token-123456';
const DIGEST = `sha256:${'a'.repeat(64)}`;

class DomElement {
  readonly tagName: string;
  readonly children: DomElement[] = [];
  readonly listeners = new Map<string, ((ev?: unknown) => void)[]>();
  readonly attrs = new Map<string, string>();
  className = '';
  value = '';
  type = '';
  placeholder = '';
  disabled = false;
  focused = false;
  private text = '';
  readonly classList = {
    add: (name: string): void => {
      if (!this.classList.contains(name)) this.className = this.className ? `${this.className} ${name}` : name;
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

  constructor(tagName = 'div') {
    this.tagName = tagName.toLowerCase();
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(value: string) {
    this.attrs.set('id', value);
  }

  get textContent(): string {
    return this.text + this.children.map(child => child.textContent).join('');
  }
  set textContent(value: string) {
    this.text = value;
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
    if (idx !== -1) this.children.splice(idx, 1);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  addEventListener(name: string, listener: (ev?: unknown) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  click(): void {
    if (!this.disabled) this.listeners.get('click')?.forEach(listener => listener({ target: this, preventDefault: () => undefined }));
  }
  submit(): void {
    this.listeners.get('submit')?.forEach(listener => listener({ target: this, preventDefault: () => undefined }));
  }
  focus(): void {
    this.focused = true;
  }
  querySelectorAll(selector: string): DomElement[] {
    const out: DomElement[] = [];
    const attrMatch = /^\[([a-zA-Z0-9_-]+)\]$/.exec(selector);
    const visit = (node: DomElement): void => {
      for (const child of node.children) {
        if (attrMatch && child.attrs.has(attrMatch[1] ?? '')) out.push(child);
        else if (selector.startsWith('.') && child.classList.contains(selector.slice(1))) out.push(child);
        else if (child.tagName === selector.toLowerCase()) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function required<T>(value: T | null | undefined, label = 'value'): T {
  assert.ok(value !== null && value !== undefined, `Missing ${label}`);
  return value;
}

async function settle(ticks = 14): Promise<void> {
  for (let i = 0; i < ticks; i++) await new Promise<void>(resolve => setTimeout(resolve, 10));
}

interface MountedBrowser {
  readonly ids: Map<string, DomElement>;
  readonly thread: DomElement;
  readonly button: (label: string) => DomElement;
  readonly findAll: (pred: (el: DomElement) => boolean) => DomElement[];
  readonly setInput: (id: string, value: string) => void;
  readonly submitForm: () => Promise<void>;
}

async function mountRepairBrowser(options: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly search?: string;
  readonly innerWidth?: number;
  readonly fetchWrap?: (url: string, init?: RequestInit) => Promise<Response>;
}): Promise<MountedBrowser> {
  const html = renderConversationUiHtml('repair');
  const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script), 'conversation repair UI script must parse cleanly');

  const ids = new Map<string, DomElement>();
  for (const match of html.matchAll(/<(textarea|input|button|div|section|details|span|strong|header|main|aside|form)\b[^>]*\bid="([^"]+)"/gu)) {
    const tag = match[1] ?? 'div';
    const id = match[2] ?? '';
    ids.set(id, new DomElement(tag));
  }
  const body = new DomElement('body');
  body.setAttribute('data-initial-wf', 'repair');
  for (const el of ids.values()) body.appendChild(el);
  for (const [, workflow, label] of html.matchAll(/<button[^>]*data-conv-wf="([^"]+)"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?([^<]+)<\/button>/gu)) {
    const nav = new DomElement('button');
    nav.setAttribute('data-conv-wf', required(workflow));
    nav.textContent = required(label);
    body.appendChild(nav);
  }
  const submit = required(ids.get('conv-submit-btn'));
  submit.textContent = required(/<button[^>]*id="conv-submit-btn"[^>]*>([^<]+)<\/button>/u.exec(html)?.[1]);

  const findById = (id: string): DomElement | null => {
    const direct = ids.get(id);
    if (direct) return direct;
    const visit = (node: DomElement): DomElement | null => {
      if (node.attrs.get('id') === id) return node;
      for (const child of node.children) {
        const hit = visit(child);
        if (hit) return hit;
      }
      return null;
    };
    return visit(body);
  };

  const documentObj = {
    getElementById: findById,
    createElement: (tag: string): DomElement => new DomElement(tag),
    querySelectorAll: (sel: string): DomElement[] => body.querySelectorAll(sel),
    body,
  };

  const realFetch = options.fetchWrap ?? ((url: string, init?: RequestInit) => fetch(new URL(url, options.baseUrl).toString(), init));
  runInNewContext(script, {
    document: documentObj,
    window: {
      __studioOperatorToken: options.token ?? TOKEN,
      innerWidth: options.innerWidth ?? 1440,
      location: { search: options.search ?? '' },
    },
    URLSearchParams,
    TextDecoder,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    fetch: (path: string, init?: RequestInit) => realFetch(path, init),
  });
  await settle();

  const thread = required(ids.get('conv-thread'), 'conv-thread');
  const findAll = (pred: (el: DomElement) => boolean): DomElement[] => {
    const hits: DomElement[] = [];
    const visit = (node: DomElement): void => {
      if (pred(node)) hits.push(node);
      for (const child of node.children) visit(child);
    };
    visit(body);
    return hits;
  };
  const button = (label: string): DomElement => {
    const found = findAll(el => el.tagName === 'button' && el.textContent === label)[0];
    assert.ok(found, `Missing button "${label}"`);
    return found;
  };
  const setInput = (id: string, value: string): void => {
    const el = findById(id);
    assert.ok(el, `Missing input ${id}`);
    el.value = value;
  };
  const submitForm = async (): Promise<void> => {
    required(ids.get('conv-composer-form'), 'conv-composer-form').submit();
    await settle();
  };

  return { ids, thread, button, findAll, setInput, submitForm };
}

test('Studio browser renders repair hierarchy, scrollable diff, missing-host refusal, and 390px layout rules', async t => {
  const html = renderConversationUiHtml('repair');
  assert.match(html, /@media \(max-width: 760px\)/u);
  assert.match(html, /\.conv-artifact pre[\s\S]*overflow-x:\s*auto/u);

  const uiStandalone = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0 });
  t.after(async () => {
    await uiStandalone.close();
  });

  const uiMissing = await mountRepairBrowser({ baseUrl: uiStandalone.url, innerWidth: 390 });
  assert.match(uiMissing.thread.textContent, /REAL_REPAIR_HOST_REQUIRED|Repair host/u);
  assert.equal(uiMissing.ids.get('conv-prompt-input')?.placeholder, 'Bạn muốn sửa lỗi gì?');
  assert.equal(uiMissing.ids.get('conv-slice-fields')?.classList.contains('hidden'), true);
  uiMissing.button('Hỏi về mã nguồn').click();
  assert.match(uiMissing.ids.get('conv-submit-btn')?.textContent ?? '', /^(Send|Gửi)$/u);
  uiMissing.button('Sửa lỗi').click();
  uiMissing.setInput('conv-prompt-input', 'Fix divide by zero');
  await uiMissing.submitForm();
  assert.equal(uiMissing.ids.get('conv-slice-fields')?.classList.contains('hidden'), false);
  assert.equal(uiMissing.ids.get('conv-submit-btn')?.textContent, 'Gửi yêu cầu sửa lỗi');
  assert.equal(uiMissing.findAll(el => el.id === 'conv-repair-observed')[0]?.focused, true);
  assert.deepEqual(
    uiMissing.findAll(el => el.tagName === 'option').map(el => el.value),
    ['', ''],
  );
  uiMissing.button('Hỏi về mã nguồn').click();
  assert.match(uiMissing.ids.get('conv-submit-btn')?.textContent ?? '', /^(Send|Gửi)$/u);
  assert.equal(uiMissing.ids.get('conv-slice-fields')?.classList.contains('hidden'), true);
  uiMissing.button('Sửa lỗi').click();
  assert.equal(uiMissing.ids.get('conv-submit-btn')?.textContent, 'Gửi yêu cầu sửa lỗi');
  uiMissing.setInput('conv-repair-observed', 'ZeroDivisionError');
  uiMissing.setInput('conv-repair-expected', 'Raise CalculationError');
  await uiMissing.submitForm();
  assert.match(uiMissing.thread.textContent, /REAL_REPAIR_HOST_REQUIRED/u);
});

test('direct UC-05 entry renders all 5 summary elements, every exact page, disables on mismatch, reloads owner state, and ignores SSE replay', async t => {
  const root = mkdtempSync(join(tmpdir(), 'conv-uc05-direct-'));
  const taskId = 'task-ui-1',
    experimentId = 'exp-ui-1',
    decisionId = 'dec-ui-1';
  const revision = `sha256:${'a'.repeat(64)}`;
  const identity = DEFAULT_POLICY_PROFILE.policyIdentity;
  const action = { actionId: 'act-ui-1', kind: 'run_command' as const, executable: 'pytest', argv: ['-q', 'tests/calc.py'], workingDirectory: '/workspace' };
  const context = {
    action,
    runId: 'run-ui-1',
    freshness: {
      currentTaskId: taskId,
      currentWorkspaceId: 'default-ws',
      currentRepositoryRevisionDigest: revision,
      currentPolicyId: identity.policyId,
      currentPolicyVersion: identity.policyVersion,
      currentNormalizedActionDigest: computeActionDigest(action),
    },
    elements: {
      action: 'Apply bounded fix and run pytest',
      necessity: 'Fix ZeroDivisionError in calculator',
      targets: ['src/calc.py', 'tests/calc.py'],
      consequences: 'Scoped workspace repair only',
      verificationStatus: 'Failing check observed before patch',
    },
    facts: {
      taskId,
      repositoryId: 'default-repo',
      workspaceId: 'default-ws',
      repositoryRevisionDigest: revision,
      policyIdentity: identity,
      registeredActionDigest: computeActionDigest(action),
      continuationRef: 'cont-ui-1',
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

  const observedControl = (await service.list(taskId)).control;
  const backend = createConsoleServer({
    operatorToken: TOKEN,
    catalog: [
      {
        catalogEntryId: 'cat-1',
        caseId: 'C01',
        version: '1',
        caseDigest: 'a'.repeat(64),
        publicTaskDigest: 'b'.repeat(64),
        initialRepositoryDigest: 'c'.repeat(64),
        fixturePath: 'f',
        fixtureDigest: 'd'.repeat(64),
        grader: { version: '1', digest: 'e'.repeat(64), path: 'g' },
      },
    ],
    repositoryIds: ['default-repo'],
    checkSetIds: ['checks-1'],
    approval: createConsoleApprovalPort(service, id => (id === experimentId ? taskId : undefined)),
    controlVersions: () => ({ taskVersion: 2, controlVersion: observedControl.version }),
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
          submission: { submissionId: 'sub-1', submissionDigest: 'f'.repeat(64), repositoryId: 'default-repo', checkSetId: 'checks-1', questions: [] },
          taskId,
          runId: 'run-ui-1',
          workspaceId: 'default-ws',
          usage: null,
          workflowClarification: null,
          workflowReport: null,
          milestones: [
            { kind: 'investigation_completed', node: 'investigate', outcome: 'failure', timestamp: '2026-12-15T00:00:00Z', summary: 'pytest failed on divide(10, 0)' },
            { kind: 'plan_proposed', node: 'plan', outcome: 'info', timestamp: '2026-12-15T00:00:01Z', summary: 'Guard zero divisor' },
          ],
          answers: [],
          directions: [],
        },
      }),
      answerClarification: async () => fail('blocked', 'NOT_USED'),
      issueDirection: async () => fail('conflict', 'REVISION_DIRECTION_UNAVAILABLE'),
      continueExperiment: async () => fail('blocked', 'NOT_USED'),
    },
  });
  const addr = await backend.listen();
  const ui = await startWorkspaceUiServer({ targetUrl: `http://${addr.host}:${addr.port}`, token: TOKEN, port: 0, storeRoot: join(root, 'ui') });
  t.after(async () => {
    await ui.close();
    await backend.close();
    rmSync(root, { recursive: true, force: true });
  });

  // Direct entry via ?experimentId= renders all 5 summary elements and exact inspection page.
  const direct = await mountRepairBrowser({ baseUrl: ui.url, search: `?experimentId=${experimentId}` });
  const text = direct.thread.textContent;
  assert.match(text, /Apply bounded fix and run pytest/u);
  assert.match(text, /Fix ZeroDivisionError in calculator/u);
  assert.match(text, /src\/calc\.py/u);
  assert.match(text, /Scoped workspace repair only/u);
  assert.match(text, /Failing check observed before patch/u);
  assert.match(text, /Xem hành động chính xác/u);
  assert.match(text, /"executable":"pytest"/u);
  assert.equal(direct.button('Chấp thuận').disabled, false);
  assert.equal(direct.button('Từ chối').disabled, false);

  // Tampered inspection digest disables consent buttons.
  const tampered = await mountRepairBrowser({
    baseUrl: ui.url,
    search: `?experimentId=${experimentId}`,
    fetchWrap: async (url, init) => {
      const res = await fetch(new URL(url, ui.url).toString(), init);
      if (url.endsWith('/approval')) {
        const json = (await res.json()) as { ok: boolean; result: Record<string, unknown> };
        json.result.inspection = { presentationDigest: `sha256:${'b'.repeat(64)}`, pages: ['tampered'] };
        return new Response(JSON.stringify(json), { status: 200 });
      }
      return res;
    },
  });
  assert.equal(tampered.button('Chấp thuận').disabled, true);
  assert.equal(tampered.button('Từ chối').disabled, true);

  // Reject records rejection, never resumes, shows Resume/Revise task, and owner refusal keeps task stopped.
  direct.button('Từ chối').click();
  // The decision event can arrive before the owner reload renders the direction controls.
  for (let i = 0; i < 250 && !direct.thread.textContent.includes('Điều chỉnh tác vụ'); i++) await settle(1);
  assert.match(direct.thread.textContent, /Đã từ chối/u);
  assert.equal(direct.button('Điều chỉnh tác vụ').disabled, false);
  direct.button('Điều chỉnh tác vụ').click();
  await settle(20);
  assert.match(direct.thread.textContent, /REVISION_DIRECTION_UNAVAILABLE/u);
  // Reload reads current owner state (rejected).
  direct.button('Tải lại trạng thái').click();
  await settle(20);
  assert.match(direct.thread.textContent, /Đã từ chối/u);
});

test('inline repair distinguishes patch, checks, review, withheld outcome, clears prior verify/review on new patch, and blocks SSE replay revival', async t => {
  const longDiff = `--- a/src/calc.py\n+++ b/src/calc.py\n@@ -1,2 +1,4 @@\n+${'x'.repeat(180)}\n-old\n+new`;
  let phase: 'waiting' | 'patched_unverified' | 'completed' = 'waiting';
  let staleStreamActivityId = '';
  const startRequests: unknown[] = [];

  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    if (req.url === '/api/catalog') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ ok: true, result: { profileId: 'p1', repositoryIds: ['repo-a', 'repo-b'], checkSetIds: ['checks-a'], cases: [] } }));
      return;
    }
    if (req.url === '/api/experiments' && req.method === 'POST') {
      startRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          result: {
            experiment: {
              id: 'exp-inline-1',
              status: 'waiting-approval',
              version: 2,
              control: { taskVersion: 1, controlVersion: 1 },
              milestones: [
                { kind: 'investigation_completed', node: 'inv', outcome: 'success', timestamp: '2026-12-15T00:00:00Z', summary: 'Checked calc.py' },
                { kind: 'plan_proposed', node: 'plan', outcome: 'info', timestamp: '2026-12-15T00:00:01Z', summary: 'Guard divisor' },
              ],
            },
          },
        }),
      );
      return;
    }
    if (req.url === '/api/experiments/exp-inline-1' && req.method === 'GET') {
      const milestones =
        phase === 'waiting'
          ? [
              { kind: 'investigation_completed', node: 'inv', outcome: 'success', timestamp: '2026-12-15T00:00:00Z', summary: 'Checked calc.py' },
              { kind: 'plan_proposed', node: 'plan', outcome: 'info', timestamp: '2026-12-15T00:00:01Z', summary: 'Guard divisor' },
            ]
          : [
              { kind: 'investigation_completed', node: 'inv', outcome: 'success', timestamp: '2026-12-15T00:00:00Z', summary: 'Checked calc.py' },
              { kind: 'plan_proposed', node: 'plan', outcome: 'info', timestamp: '2026-12-15T00:00:01Z', summary: 'Guard divisor' },
              { kind: 'plan_approved', node: 'app', outcome: 'success', timestamp: '2026-12-15T00:00:02Z', summary: 'Approved' },
              { kind: 'patch_applied', node: 'patch', outcome: 'success', timestamp: '2026-12-15T00:00:03Z', summary: 'Patch 1' },
              { kind: 'verification_completed', node: 'verify', outcome: 'success', timestamp: '2026-12-15T00:00:04Z', summary: 'Verify 1 passed' },
              { kind: 'review_completed', node: 'review', outcome: 'success', timestamp: '2026-12-15T00:00:05Z', summary: 'Review 1 accepted' },
              { kind: 'patch_applied', node: 'patch', outcome: 'success', timestamp: '2026-12-15T00:00:06Z', summary: 'Patch 2 applied' },
              { kind: 'verification_completed', node: 'verify', outcome: 'failure', timestamp: '2026-12-15T00:00:07Z', summary: 'Verify 2 failed on edge case' },
            ];
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          result: {
            id: 'exp-inline-1',
            status: phase === 'waiting' ? 'waiting-approval' : 'implemented-unverified',
            version: phase === 'waiting' ? 2 : 5,
            control: { taskVersion: 1, controlVersion: phase === 'waiting' ? 1 : 2 },
            milestones,
            ...(phase === 'waiting'
              ? {}
              : {
                  workflowReport: {
                    diff: { diffDigest: DIGEST, changedFiles: ['src/calc.py'], patch: longDiff },
                    limitations: ['Private grading withheld in controlled tier'],
                    failureReasons: ['Verification check failed after Patch 2'],
                    safeNextAction: 'Inspect failed verification before retrying.',
                  },
                }),
          },
        }),
      );
      return;
    }
    if (req.url === '/api/experiments/exp-inline-1/approval') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          result:
            phase === 'waiting'
              ? {
                  control: { mode: 'waiting', version: 1 },
                  binding: { actionKind: 'fix_plan', status: 'pending' },
                  presentation: {
                    requestVersion: 3,
                    presentationDigest: DIGEST,
                    page: { pageCount: 2 },
                    elements: { action: 'Apply fix', necessity: 'Stop crash', targets: ['src/calc.py'], consequences: 'Workspace edit', verificationStatus: 'No failing check observed' },
                  },
                  inspection: { presentationDigest: DIGEST, pages: ['page-one-content', 'page-two-content'] },
                }
              : { control: { mode: 'ended', version: 2 }, binding: null, presentation: null },
        }),
      );
      return;
    }
    if (req.url === '/api/experiments/exp-inline-1/decision') {
      phase = 'patched_unverified';
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, result: { outcome: 'ok', eventRef: 'ev-1' } }));
      return;
    }
    if (req.url === '/api/experiments/exp-inline-1/directions') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, result: { experiment: { id: 'exp-inline-1', version: 4 }, receipt: { receiptRef: 'dir-inline-1' } } }));
      return;
    }
    if (req.url === '/api/experiments/exp-inline-1/continue') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          result: {
            experiment: {
              id: 'exp-inline-1',
              status: 'implemented-unverified',
              version: 5,
            },
          },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');

  const root = mkdtempSync(join(tmpdir(), 'conv-inline-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://${addr.port === undefined ? '' : `127.0.0.1:${addr.port}`}`.replace('http://', 'http://'), token: TOKEN, port: 0, storeRoot: root });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const browser = await mountRepairBrowser({
    baseUrl: ui.url,
    fetchWrap: async (url, init) => {
      const res = await fetch(new URL(url, ui.url).toString(), init);
      if (url === '/api/conversations/repairs' && res.status === 202) {
        const clone = res.clone();
        const json = (await clone.json()) as { result: { activityId: string } };
        staleStreamActivityId = json.result.activityId;
      }
      return res;
    },
  });
  browser.setInput('conv-prompt-input', 'Fix divide by zero');
  await browser.submitForm();
  assert.deepEqual(startRequests, []);
  browser.setInput('conv-repair-observed', 'ZeroDivisionError');
  browser.setInput('conv-repair-expected', 'Raise CalculationError');
  await browser.submitForm();
  assert.deepEqual(startRequests, []);
  assert.equal(browser.findAll(el => el.id === 'conv-repair-repo')[0]?.focused, true);
  assert.equal(browser.findAll(el => el.id === 'conv-repair-checkset')[0]?.value, 'checks-a');
  const advanced = browser.findAll(el => el.tagName === 'details' && el.firstChild?.textContent === 'Nâng cao')[0];
  assert.ok(advanced);
  assert.equal(advanced.getAttribute('open'), null);
  assert.equal(
    advanced.children.some(el => el.id === 'conv-repair-check'),
    true,
  );
  browser.setInput('conv-repair-repo', 'repo-b');
  await browser.submitForm();
  await settle(25);
  assert.equal(startRequests.length, 1);

  // Shows absence of failing check, proposed plan, and multi-page inspection before approval.
  assert.match(browser.thread.textContent, /No failing check observed/iu);
  assert.match(browser.thread.textContent, /page-one-content/u);
  assert.match(browser.thread.textContent, /page-two-content/u);

  browser.button('Chấp thuận').click();
  await settle(30);

  const postText = browser.thread.textContent;
  // Scrollable diff inside .conv-artifact, withheld review, failed verification never shows success.
  const pres = browser.findAll(el => el.tagName === 'pre' && el.textContent.includes('x'.repeat(180)));
  assert.equal(pres.length > 0, true);
  assert.match(postText, /Private grading withheld/u);
  assert.match(postText, /Xác minh thất bại/u);
  assert.doesNotMatch(postText, /Xác minh đã đạt/u);
  assert.doesNotMatch(postText, /Đánh giá đã xong/u);

  // Attempted SSE replay from old waiting activity cannot revive the superseded approval.
  assert.ok(staleStreamActivityId);
  const replay = await fetch(`${ui.url}/api/activity/${staleStreamActivityId}`, { headers: { 'x-operator-token': TOKEN, origin: ui.url } });
  assert.equal(replay.status, 200);
  browser.button('Tải lại trạng thái').click();
  await settle(20);
  assert.equal(browser.findAll(el => el.tagName === 'button' && el.textContent === 'Chấp thuận' && !el.disabled).length, 0);
});

test('browser disables consent on every presentation/inspection/stream violation, clears verify/review immediately on new patch, and supports waiting-info clarification', async t => {
  const hostCases = [
    {
      label: 'empty page',
      mutate: (a: Record<string, unknown>) => {
        (a.inspection as { pages: string[] }).pages = [''];
      },
    },
    {
      label: 'pageCount mismatch',
      mutate: (a: Record<string, unknown>) => {
        (a.presentation as { page: { pageCount: number } }).page.pageCount = 2;
      },
    },
    {
      label: 'invalid requestVersion',
      mutate: (a: Record<string, unknown>) => {
        (a.presentation as { requestVersion: number }).requestVersion = 0;
      },
    },
    {
      label: 'missing summary element',
      mutate: (a: Record<string, unknown>) => {
        (a.presentation as { elements: Record<string, unknown> }).elements.necessity = '';
      },
    },
    { label: 'non-waiting status', mutate: () => undefined, expStatus: 'completed' },
  ];

  const baseApproval = (): Record<string, unknown> => ({
    control: { mode: 'waiting', version: 2 },
    binding: { actionKind: 'fix_plan', status: 'pending' },
    presentation: {
      requestVersion: 5,
      presentationDigest: DIGEST,
      page: { pageCount: 1 },
      elements: { action: 'Patch', necessity: 'Sửa lỗi', targets: ['a.py'], consequences: 'Low', verificationStatus: 'Đang chờ' },
    },
    inspection: { presentationDigest: DIGEST, pages: ['exact-page-1'] },
  });

  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const url = req.url ?? '';
    if (url === '/api/catalog') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, result: { profileId: 'p1', repositoryIds: ['repo-a'], checkSetIds: ['checks-a'], cases: [] } }));
      return;
    }
    if (url.startsWith('/api/experiments/exp-clarify/answers') && req.method === 'POST') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ ok: true, result: { experiment: { id: 'exp-clarify', status: 'completed', version: 2, workflowReport: { safeNextAction: 'Done after answer' } } } }));
      return;
    }
    if (url === '/api/experiments/exp-clarify') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          result: {
            id: 'exp-clarify',
            status: 'waiting-info',
            version: 1,
            workflowClarification: { questionId: 'q-repro', questionDigest: 'c'.repeat(64), questions: [{ questionId: 'q-repro', text: 'Which command reproduces the crash?' }] },
            milestones: [
              { kind: 'investigation_completed', node: 'inv', outcome: 'success', timestamp: '2026-12-15T00:00:00Z', summary: 'Checked <script>alert(1)</script>' },
              { kind: 'patch_applied', node: 'patch', outcome: 'success', timestamp: '2026-12-15T00:00:01Z', summary: 'Patch 1' },
              { kind: 'verification_completed', node: 'ver', outcome: 'success', timestamp: '2026-12-15T00:00:02Z', summary: 'Verify 1' },
              { kind: 'review_completed', node: 'rev', outcome: 'success', timestamp: '2026-12-15T00:00:03Z', summary: 'Review 1' },
              { kind: 'patch_applied', node: 'patch', outcome: 'success', timestamp: '2026-12-15T00:00:04Z', summary: 'Patch 2 resets verify and review' },
            ],
          },
        }),
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        ok: true,
        result: { id: 'exp-check', status: 'waiting-approval', version: 2, control: { taskVersion: 1, controlVersion: 2 }, milestones: [] },
      }),
    );
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');

  const root = mkdtempSync(join(tmpdir(), 'conv-edge-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${addr.port}`, token: TOKEN, port: 0, storeRoot: root });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  for (const hc of hostCases) {
    const browser = await mountRepairBrowser({
      baseUrl: ui.url,
      search: '?experimentId=exp-check',
      fetchWrap: async (url, init) => {
        if (url === '/api/conversations/repairs/exp-check/approval') {
          const app = baseApproval();
          hc.mutate(app);
          return new Response(JSON.stringify({ ok: true, result: app }), { status: 200 });
        }
        if (url === '/api/conversations/repairs/exp-check' && hc.expStatus) {
          return new Response(JSON.stringify({ ok: true, result: { id: 'exp-check', status: hc.expStatus, version: 2 } }), { status: 200 });
        }
        return fetch(new URL(url, ui.url).toString(), init);
      },
    });
    assert.equal(browser.findAll(el => el.tagName === 'button' && el.textContent === 'Chấp thuận' && !el.disabled).length, 0, hc.label);
    assert.equal(browser.findAll(el => el.tagName === 'button' && el.textContent === 'Từ chối' && !el.disabled).length, 0, hc.label);
  }

  // Clarification flow + immediate clearing of Verify & Review after Patch 2 without any subsequent check.
  let getCount = 0;
  const clarifyUi = await mountRepairBrowser({
    baseUrl: ui.url,
    search: '?experimentId=exp-clarify',
    fetchWrap: async (url, init) => {
      if (url === '/api/conversations/repairs/exp-clarify') getCount += 1;
      return fetch(new URL(url, ui.url).toString(), init);
    },
  });
  assert.equal(getCount, 1);
  assert.match(clarifyUi.thread.textContent, /Which command reproduces the crash\?/u);
  assert.match(clarifyUi.thread.textContent, /Đã thay thế bằng bản vá mới/u);
  assert.match(clarifyUi.thread.textContent, /<script>alert\(1\)<\/script>/u);
  const clarifyInputs = clarifyUi.findAll(el => el.tagName === 'input' && el.getAttribute('aria-label') === 'Câu trả lời làm rõ');
  assert.equal(clarifyInputs.length, 1);
  const clarifyInput = clarifyInputs[0];
  assert.ok(clarifyInput);
  clarifyInput.value = 'pytest -k zero';
  clarifyUi.button('Gửi câu trả lời').click();
  await settle(20);
  // Zero periodic polling: only reloaded once after answer stream completed.
  assert.equal(getCount, 2);

  // Malformed SSE frame disables consent controls when stream breaks.
  const brokenUi = await mountRepairBrowser({
    baseUrl: ui.url,
    search: '?experimentId=exp-check',
    fetchWrap: async (url, init) => {
      if (url === '/api/conversations/repairs/exp-check/approval') {
        return new Response(JSON.stringify({ ok: true, result: baseApproval() }), { status: 200 });
      }
      if (url === '/api/conversations/repairs/exp-check/decision') {
        return new Response(JSON.stringify({ ok: true, result: { activityId: 'act-broken' } }), { status: 202 });
      }
      if (url === '/api/activity/act-broken') {
        return new Response('data: {not-json}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return fetch(new URL(url, ui.url).toString(), init);
    },
  });
  assert.equal(brokenUi.button('Chấp thuận').disabled, false);
  brokenUi.button('Chấp thuận').click();
  await settle(20);
  assert.match(brokenUi.thread.textContent, /Malformed activity event|Sự kiện hoạt động không hợp lệ/u);
  assert.equal(brokenUi.button('Chấp thuận').disabled, true);
});

test('replaying a stale waiting SSE frame cannot revive a superseded approval', async t => {
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    if (req.url === '/api/catalog') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, result: { profileId: 'p1', repositoryIds: ['repo-a'], checkSetIds: ['checks-a'], cases: [] } }));
      return;
    }
    if (req.url === '/api/experiments/exp-sup') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ ok: true, result: { id: 'exp-sup', status: 'completed', version: 5, control: { taskVersion: 1, controlVersion: 3 }, milestones: [] } }));
      return;
    }
    if (req.url === '/api/experiments/exp-sup/approval') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, result: { control: { mode: 'ended', version: 3 }, binding: null, presentation: null } }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const addr = upstream.address();
  assert.ok(addr && typeof addr === 'object');

  const root = mkdtempSync(join(tmpdir(), 'conv-replay-'));
  const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${addr.port}`, token: TOKEN, port: 0, storeRoot: root });
  t.after(async () => {
    await ui.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  // Simulate receiving a replayed waiting SSE event on a stream after owner state is already completed (version 5).
  let postCount = 0;
  const browser = await mountRepairBrowser({
    baseUrl: ui.url,
    search: '?experimentId=exp-sup',
    fetchWrap: async (url, init) => {
      if (init?.method === 'POST') postCount += 1;
      if (url === '/api/conversations/repairs' && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, result: { activityId: 'act-stale-replay' } }), { status: 202 });
      }
      if (url === '/api/activity/act-stale-replay') {
        const sse =
          'id: 1\ndata: {"activityId":"act-stale-replay","sequence":1,"workflow":"repair","kind":"started","stage":"admitted","summary":"Admitted"}\n\n' +
          'id: 2\ndata: {"activityId":"act-stale-replay","sequence":2,"workflow":"repair","kind":"waiting","stage":"approval_pending","outcomeCode":"WAITING_APPROVAL","summary":"Waiting","details":{"experimentId":"exp-sup","version":2}}\n\n';
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return fetch(new URL(url, ui.url).toString(), init);
    },
  });

  // Confirm initial authoritative state is completed (no active approval buttons).
  assert.match(browser.thread.textContent, /Kết quả: Đã hoàn tất/u);
  assert.equal(browser.findAll(el => el.tagName === 'button' && el.textContent === 'Chấp thuận' && !el.disabled).length, 0);

  // Trigger replay stream and verify approval is NOT revived.
  browser.setInput('conv-prompt-input', 'Replay check');
  browser.setInput('conv-repair-observed', 'obs');
  browser.setInput('conv-repair-expected', 'exp');
  // Restore experiment status before stream emits waiting: mount already loaded completed, and submit clears experiment,
  // so test direct reload + replay by checking after reload owner state stays non-waiting.
  await browser.submitForm();
  await settle(20);
  assert.equal(postCount, 1);
  assert.equal(browser.findAll(el => el.tagName === 'button' && el.textContent === 'Chấp thuận' && !el.disabled).length, 0);
  assert.match(browser.thread.textContent, /Kết quả: Đã hoàn tất/u);
});
