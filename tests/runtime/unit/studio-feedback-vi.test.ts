import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext, Script } from 'node:vm';
import { CONVERSATION_FEEDBACK_VI } from '../../../src/runtime/workspace-ui-03-feedback.ts';
import { CONVERSATION_UI_SCRIPT } from '../../../src/runtime/workspace-ui-conversation-script.ts';
import { CONVERSATION_COMMENTARY } from '../../../src/runtime/workspace-ui-conversation-commentary.ts';
import { CONVERSATION_PREVIEW } from '../../../src/runtime/workspace-ui-conversation-preview.ts';
import { CONVERSATION_AUTO } from '../../../src/runtime/workspace-ui-conversation-auto.ts';
import { CONVERSATION_TARGETS } from '../../../src/runtime/workspace-ui-conversation-targets.ts';
import { renderConversationUiHtml } from '../../../src/runtime/workspace-ui-conversation-html.ts';

class MockEl {
  tagName: string;
  className = '';
  textContent = '';
  value = '';
  placeholder = '';
  type = '';
  disabled = false;
  required = false;
  checked = false;
  focused = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MockEl[] = [];
  listeners = new Map<string, ((ev?: unknown) => void)[]>();
  options: MockEl[] = [];
  isConnected = true;

  constructor(tag: string) {
    this.tagName = tag.toLowerCase();
  }
  get firstChild(): MockEl | null {
    return this.children[0] ?? null;
  }
  get lastChild(): MockEl | null {
    return this.children.at(-1) ?? null;
  }
  get firstElementChild(): MockEl | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): MockEl | null {
    return this.children.at(-1) ?? null;
  }
  classList = {
    add: (n: string): void => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      set.add(n);
      this.className = [...set].join(' ');
    },
    remove: (n: string): void => {
      this.className = this.className
        .split(/\s+/u)
        .filter(p => p && p !== n)
        .join(' ');
    },
    contains: (n: string): boolean => this.className.split(/\s+/u).includes(n),
    toggle: (n: string, force?: boolean): boolean => {
      const on = force ?? !this.classList.contains(n);
      this.classList.remove(n);
      if (on) this.classList.add(n);
      return on;
    },
  };
  appendChild(el: MockEl): MockEl {
    this.children.push(el);
    if (this.tagName === 'select' && (el.tagName === 'option' || el.tagName === 'optgroup')) {
      this.options.push(el);
    }
    return el;
  }
  removeChild(el: MockEl): void {
    const idx = this.children.indexOf(el);
    if (idx >= 0) this.children.splice(idx, 1);
    if (this.tagName === 'select') this.options = this.children.filter(c => c.tagName === 'option');
  }
  replaceChildren(): void {
    this.children.length = 0;
  }
  remove(): void {
    this.isConnected = false;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  addEventListener(k: string, fn: (ev?: unknown) => void): void {
    this.listeners.set(k, [...(this.listeners.get(k) ?? []), fn]);
  }
  focus(): void {
    this.focused = true;
  }
  allText(): string {
    return this.textContent + this.children.map(c => c.allText()).join(' ');
  }
}

test('embedded conversation script parses cleanly and maps statuses without mutating machine keys', () => {
  assert.doesNotThrow(() => new Script(CONVERSATION_UI_SCRIPT));
  assert.equal(CONVERSATION_FEEDBACK_VI.includes('innerHTML'), false);
  const res = runInNewContext(
    `${CONVERSATION_FEEDBACK_VI}
     ({
       ready: displayStatus('Ready'),
       tokenSet: displayStatus('Token Set'),
       waiting: displayStatus('Waiting for approval'),
       waitingOwner: displayStatus('waiting-approval'),
       reconnecting: displayStatus('Reconnecting...'),
       interrupted: displayStatus('Stream Interrupted'),
       submitted: displayStatus('Submitted'),
       completed: displayStatus('Completed'),
       unknown: displayStatus('WEIRD_CUSTOM_STATUS_99'),
       wf: displayWorkflow('approval'),
       kind: displayKind('waiting'),
     })`,
    { memToken: 'secret-token-xyz', byId: () => null, state: { workflow: 'questions', statusLabel: 'Ready', questions: {} } },
  ) as Record<string, string>;

  assert.equal(res['ready'], 'Ready');
  assert.notEqual(res['ready'], res['tokenSet'], 'Ready must be distinct from applied/connected state');
  assert.equal(res['waiting'], 'Waiting for approval');
  assert.equal(res['waitingOwner'], 'Waiting for approval');
  assert.equal(res['reconnecting'], 'Reconnecting...');
  assert.equal(res['interrupted'], 'Stream Interrupted');
  assert.equal(res['submitted'], 'Request admitted');
  assert.notEqual(res['submitted'], res['completed'], 'Submitted must be distinct from completed');
  assert.equal(res['unknown'], 'Updating status');
  assert.equal(res['wf'], 'Inspect approval');
  assert.equal(res['kind'], 'waiting');
});

test('formatSafeError hides tokens, raw exceptions, revoked previews, and unknown codes', () => {
  const token = 'TOP_SECRET_TOK_12345';
  const evaluate = (raw: unknown, status?: number, code?: string) =>
    runInNewContext(`${CONVERSATION_FEEDBACK_VI}\nformatSafeError(raw, status, code)`, {
      memToken: token,
      raw,
      status,
      code,
      byId: () => null,
      state: { workflow: 'questions', statusLabel: 'Ready', questions: {} },
    }) as string;

  assert.match(evaluate('Unauthorized', 401, 'UNAUTHORIZED'), /Access denied/u);
  assert.match(evaluate('Expired', 410, 'ACTIVITY_EXPIRED'), /record is unavailable or the session expired/u);
  assert.match(evaluate('Down', 503, 'UPSTREAM_UNREACHABLE'), /temporarily unavailable/u);
  assert.match(evaluate('Conflict', 409, 'INTAKE_BUSY'), /Reload before continuing/u);
  assert.match(evaluate('Rate limited', 429), /Request rate limited/u);

  for (const unsafe of [
    `leak ${token}`,
    'TypeError: Cannot read properties of undefined\n    at foo (file.js:1:2)',
    'UNKNOWN_MACHINE_CODE_XYZ',
    'HTTP_500',
    'preview retracted due to mismatch',
    'Bearer abcdefgh',
  ]) {
    const out = evaluate(unsafe);
    assert.equal(out.includes(token), false);
    assert.equal(out.includes('TypeError'), false);
    assert.equal(out.includes('UNKNOWN_MACHINE_CODE_XYZ'), false);
    assert.equal(out.includes('retracted'), false);
    assert.match(out, /An unexpected error occurred/u);
  }
  const safeMessage = 'Control versions unavailable; reload first.';
  assert.equal(evaluate(safeMessage), safeMessage);
  assert.match(evaluate('REVISION_DIRECTION_UNAVAILABLE: owner cannot revise'), /REVISION_DIRECTION_UNAVAILABLE/u);
  assert.match(evaluate('Choose an admitted repository.'), /Choose an admitted repository/u);
  assert.match(evaluate('Describe bug goal.'), /Describe bug goal/u);
  assert.match(evaluate('Draft cancelled. Send a fresh description to try again.'), /Draft cancelled/u);
  assert.match(evaluate('Outcome unknown. Inspect owner state before another action. HTTP_500'), /Outcome unknown/u);
  const statusMasked = evaluate(`leak ${token}`, 403, 'FORBIDDEN_TOKEN');
  assert.equal(statusMasked.includes(token), false);
  assert.match(statusMasked, /Access denied/u);
});

test('effectiveDisplayStatus keeps waiting-approval consistent between badge and inspector summary', () => {
  const badge = new MockEl('span');
  const inspector = new MockEl('div');
  const map: Record<string, MockEl> = { 'conv-status-badge': badge, 'conv-inspector-body': inspector };
  runInNewContext(
    `${CONVERSATION_FEEDBACK_VI}
     renderInspectorSummary();
     renderApprovalNotices(thread);`,
    {
      memToken: '',
      byId: (id: string) => map[id] ?? null,
      clearEl: (el: MockEl) => el.replaceChildren(),
      h: (tag: string, cls: string | null, txt?: string) => {
        const el = new MockEl(tag);
        if (cls) el.className = cls;
        if (txt !== undefined) el.textContent = txt;
        return el;
      },
      thread: new MockEl('section'),
      sliceHandlers: {},
      state: {
        workflow: 'repair',
        statusLabel: 'Ready',
        questions: {},
        repair: { experiment: { status: 'waiting-approval' }, approval: { control: { mode: 'waiting' } } },
      },
    },
  );
  assert.equal(badge.textContent, 'Waiting for approval');
  assert.match(inspector.allText(), /Status=Waiting for approval/u);
});

test('commentary, preview draft header, auto controls, and target picker render English while keeping machine markers', () => {
  const h = (tag: string, cls: string | null, txt?: string) => {
    const el = new MockEl(tag);
    if (cls) el.className = cls;
    if (txt !== undefined) el.textContent = txt;
    return el;
  };
  const commentaryOut = runInNewContext(
    `${CONVERSATION_COMMENTARY}
     var box = h('div', null);
     renderCommentaryEntry(box, { stage: 'commentary', summary: 'Raw model summary', details: { role: 'coder', eventId: 'e1', fallback: true } }, {});
     renderCommentaryEntry(box, { stage: 'confirmed_transition', summary: 'Confirmed summary', details: { role: 'runtime', eventId: 'e2', confirmedOutcome: true } }, {});
     ({
       firstRole: box.children[0].getAttribute('data-role'),
       firstText: box.children[0].allText(),
       secondText: box.children[1].allText(),
       roles: ALLOWED_SPEAKER_ROLES,
     })`,
    { h },
  ) as { firstRole: string; firstText: string; secondText: string; roles: Record<string, string> };

  assert.equal(commentaryOut.firstRole, 'coder');
  assert.match(commentaryOut.firstText, /Coder/u);
  assert.match(commentaryOut.firstText, /Specialist note/u);
  assert.match(commentaryOut.firstText, /Update/u);
  assert.match(commentaryOut.firstText, /Raw model summary/u);
  assert.match(commentaryOut.secondText, /Confirmed/u);

  const previewOut = runInNewContext(
    `${CONVERSATION_COMMENTARY}
     ${CONVERSATION_PREVIEW}
     var rec = {
       events: [{ stage: 'confirmed_transition', details: { transition: 'assignment_start', eventId: 'exp:assign:1:investigator' } }],
       lastSeq: 1,
       experimentId: 'exp',
       partial: false,
       terminal: false,
       interrupted: false,
       reconnecting: false,
       draft: null,
     };
     var prefix = publicPhrases.investigator[0].slice(0, 6);
     receivePreview(rec, { activityId: 'a', nonce: 'n', cursor: 1, experimentId: 'exp', kind: 'specialist', role: 'investigator', runId: 'r1', assignment: 1, turn: 1, revision: 1, eventId: 'r1:preview:1:1:investigator', text: prefix }, 'a', 'n');
     var draftText = rec.draft ? rec.draft.card.allText() : '';
     var provisional = rec.draft ? rec.draft.card.dataset.provisional : null;
     receivePreview(rec, { activityId: 'a', nonce: 'n', cursor: 1, experimentId: 'exp', kind: 'specialist', role: 'investigator', runId: 'r1', assignment: 1, turn: 1, revision: 2, eventId: 'r1:preview:1:1:investigator', text: '' }, 'a', 'n');
     ({ draftText, provisional, afterRetract: rec.draft })`,
    {
      h,
      state: { workflow: 'repair', repair: { experimentId: 'exp' } },
      renderAll: () => undefined,
      byId: () => null,
    },
  ) as { draftText: string; provisional: string | null; afterRetract: unknown };

  assert.equal(previewOut.provisional, 'true');
  assert.match(previewOut.draftText, /Investigator · Draft/u);
  assert.equal(previewOut.afterRetract, null, 'Empty revision must retract provisional preview');

  // Target selector & Auto controls English checks
  const picker = new MockEl('select');
  const targetControls = new MockEl('div');
  const targetWorkflows = new MockEl('span');
  const submitBtn = new MockEl('button');
  const autoControls = new MockEl('div');
  const autoMode = new MockEl('input');
  const promptInput = new MockEl('textarea');
  const thread = new MockEl('section');
  const map: Record<string, MockEl> = {
    'python-target': picker,
    'target-controls': targetControls,
    'target-workflows': targetWorkflows,
    'conv-submit-btn': submitBtn,
    'auto-controls': autoControls,
    'auto-mode': autoMode,
    'conv-prompt-input': promptInput,
  };
  runInNewContext(
    `${CONVERSATION_TARGETS}
     ${CONVERSATION_AUTO}
     renderTargets();
     auto.checked = true;
     state.questions.autoKey = 'opaque-k';
     renderAuto(thread);`,
    {
      byId: (id: string) => map[id] ?? null,
      clearEl: (el: MockEl) => el.replaceChildren(),
      h,
      Option: function (this: MockEl, text: string, val: string) {
        const o = new MockEl('option');
        o.textContent = text;
        o.value = val;
        return o;
      },
      routes: {},
      memToken: '',
      state: { workflow: 'questions', questions: { sessionId: null, expired: false }, repair: {}, target: null, pendingSubmit: false },
      thread,
      window: { addEventListener: () => undefined },
      sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      renderAll: () => undefined,
    },
  );
  assert.match(targetWorkflows.textContent, /Apply an operator token/u);
  assert.match(thread.allText(), /Outcome unknown/u);
  assert.match(thread.allText(), /Check Auto status/u);
  assert.equal(submitBtn.disabled, true);
});

test('approval lookup info card, waiting status visibility, and error role=alert work in rendered Studio script', () => {
  const html = renderConversationUiHtml('questions');
  const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(script);
  const ids = new Map<string, MockEl>();
  for (const m of html.matchAll(/<([a-z0-9]+)[^>]*\sid="([^"]+)"/giu)) {
    if (m[2]) ids.set(m[2], new MockEl(m[1] ?? 'div'));
  }
  const navApproval = new MockEl('button');
  navApproval.setAttribute('data-conv-wf', 'approval');
  const body = new MockEl('body');
  body.setAttribute('data-initial-wf', 'questions');
  runInNewContext(script, {
    document: {
      body,
      activeElement: null,
      getElementById: (id: string) => ids.get(id) ?? null,
      createElement: (tag: string) => new MockEl(tag),
      querySelectorAll: (sel: string) => (sel === '[data-conv-wf]' ? [navApproval] : []),
      addEventListener: () => undefined,
    },
    window: { __studioOperatorToken: '', addEventListener: () => undefined },
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    setTimeout,
    clearTimeout,
    console,
  });

  // Switch to approval workflow
  for (const fn of navApproval.listeners.get('click') ?? []) fn({});
  const thread = ids.get('conv-thread');
  const badge = ids.get('conv-status-badge');
  const submit = ids.get('conv-submit-btn');
  assert.ok(thread && badge && submit);
  assert.match(thread.allText(), /Inspect a pending approval/u);
  assert.equal(badge.textContent, 'Ready');
  assert.equal(submit.textContent, 'Send');

  // Submit invalid approval lookup -> role="alert" error card + English message
  const expInput = ids.get('experiment');
  const approvalForm = ids.get('approval-form') as (MockEl & { onsubmit?: (e: { preventDefault(): void }) => void }) | undefined;
  assert.ok(expInput && approvalForm?.onsubmit);
  expInput.value = 'bad id!';
  approvalForm.onsubmit({ preventDefault: () => undefined });
  assert.equal(badge.textContent, 'Error');
  const alertEl = thread.children.find(c => c.getAttribute('role') === 'alert');
  assert.ok(alertEl, 'Error card must have role=alert');
  assert.match(alertEl.allText(), /Notice/u);
  assert.match(alertEl.allText(), /operator token/u);
});
