import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { WORKSPACE_UI_TRIAGE_SCRIPT } from '../../../src/runtime/workspace-ui-triage.ts';
import { WORKSPACE_UI_WIDGETS_SCRIPT } from '../../../src/runtime/workspace-ui-widgets.ts';

class ElementStub {
  children: ElementStub[] = [];
  onclick?: () => void;
  value = '';
  focused = false;
  readonly tag: string;
  readonly css: string;
  readonly text: string;
  constructor(tag: string, css = '', text = '') {
    this.tag = tag;
    this.css = css;
    this.text = text;
  }
  appendChild(child: ElementStub) {
    this.children.push(child);
  }
  get innerHTML(): never {
    throw Error('HTML rendering is forbidden');
  }
  attributes = new Map<string, string>();
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  focus() {
    this.focused = true;
  }
  scrollIntoView() {
    assert.ok(this.focused);
  }
  all(): ElementStub[] {
    return [this, ...this.children.flatMap(c => c.all())];
  }
}

function render(res: { status?: string; [key: string]: unknown }, loading = false) {
  const root = new ElementStub('div');
  const requests: unknown[][] = [];
  const state = { workflow: 'triage', uc01LastIssue: 'Lỗi tìm kiếm', uc01Result: res, uc01Loading: loading, uc01Seq: 0 };
  runInNewContext(WORKSPACE_UI_WIDGETS_SCRIPT + WORKSPACE_UI_TRIAGE_SCRIPT + '\nrenderUc01Section(root);', {
    root,
    state,
    el: (...args: ConstructorParameters<typeof ElementStub>) => new ElementStub(...args),
    navigator: {},
    crypto: { randomUUID: () => 'controlled' },
    triageTarget: { name: 'Flight Agent', id: 'repo-1' },
    renderAll: () => undefined,
    setStatus: () => undefined,
    recordUcHistory: () => undefined,
    routeApi: async (...args: unknown[]) => {
      requests.push(args);
      return { status: 'assessed' };
    },
  });
  const nodes = root.all();
  const find = (text: string) => {
    const node = nodes.find(n => n.text === text);
    assert.ok(node, text);
    return node;
  };
  return { nodes, find, requests, text: nodes.map(n => n.text).join('\n'), state };
}

test('renders an assessment from supplied data with numbered, inert, exact evidence', () => {
  const payload = '<img src=x onerror=alert(1)>';
  const dimension = { known: true, summary: 'Tiếng Việt', evidenceIds: ['code'] };
  const { nodes, find, requests } = render({
    status: 'assessed',
    triageId: 'stored',
    version: 2,
    citations: [
      { id: 'report', kind: 'reporter' },
      { id: 'code', kind: 'repository', repository: { path: 'flight/tools.py', startLine: 11, endLine: 12 }, preview: payload + '\nnext' },
      { id: 'answer', kind: 'answer', questionId: 'q' },
    ],
    outcome: {
      assessment: {
        classification: { value: 'defect' },
        severity: { value: 'P2', functionality: dimension, affectedUsers: dimension, workaround: { known: false } },
        destination: { value: 'uc03-repair', assertionIds: ['inference'] },
        assertions: ['fact', 'inference', 'unknown'].map(basis => ({ basis, id: basis, text: payload, evidenceIds: ['report'] })),
        uncertainties: ['Not confirmed'],
      },
    },
  });
  for (const text of [
    'Flight Agent',
    'Assessed',
    'Software defect',
    'P2',
    'UC-03 code repair',
    'Affected functionality',
    'Affected users',
    'Workaround',
    'Insufficient information',
    'Fact',
    'Inference',
    'Unknown',
    'Not confirmed',
    'Raw Triage JSON',
    'Technical details',
    '[1]  Issue report',
    '[3]  Follow-up answer',
  ])
    find(text);
  assert.equal(nodes.filter(x => x.css === 'triage-stat').length, 3);
  assert.equal(nodes.filter(x => x.css === 'triage-impact').length, 3);
  assert.equal(nodes.filter(x => x.text === 'Inference').length, 2);
  find('[2]').onclick?.();
  assert.equal(nodes.filter(n => n.css === 'triage-source')[1]?.focused, true);
  assert.equal(find('flight/tools.py:11-12').tag, 'summary');
  assert.equal(find('11  ' + payload + '\n12  next').tag, 'pre');
  assert.equal(find(payload).tag, 'p');
  assert.equal(requests.length, 0);
});

test('needs-info submits a bound answer and session reload uses the existing GET route', async () => {
  const result = {
    status: 'needs-info',
    version: 3,
    triageId: 'saved',
    assessment: { classification: { value: 'ambiguous' }, questions: [{ id: 'q1', text: 'Which OS?', reason: 'Missing environment' }] },
  };
  const view = render(result);
  view.find('Needs information');
  view.find('Missing environment');
  const input = view.nodes.find(n => n.tag === 'textarea');
  assert.ok(input);
  assert.equal(input.attributes.get('aria-label'), 'Which OS?');
  input.value = ' Windows ';
  view.find('Submit answer').onclick?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(view.requests)), [
    ['triageAnswers', { id: 'saved' }, { idempotencyKey: 'ui-answer-controlled', expectedVersion: 3, questionId: 'q1', answers: ['Windows'] }],
  ]);
  assert.equal(view.state.uc01Result.status, 'assessed');
  const reload = render(result);
  reload.find('Reload session').onclick?.();
  assert.equal(reload.requests.length, 1);
  assert.equal(reload.requests[0]?.[0], 'triageSession');
});

test('keeps loading, failures and undecided outcomes distinct', () => {
  render({}, true).find('Assessing…');
  for (const status of ['invalid-input', 'denied', 'pending-approval', 'conflict', 'exhausted', 'timeout', 'uncertain', 'error']) {
    const view = render({ status, outcome: { reasonCode: status } });
    assert.ok(view.nodes.some(n => n.css === 'pill err'));
    assert.doesNotMatch(view.text, /Assessed/);
  }
  assert.match(render({ status: 'error', reasonCode: 'INVALID_EVIDENCE' }).text, /could not be verified/);
  assert.match(render({ status: 'error', reasonCode: 'provider-error' }).text, /model provider/);
  for (const [code, label] of [
    ['feature', 'Feature request'],
    ['ambiguous', 'Unclear issue'],
    ['irrelevant', 'Out of scope'],
    ['malicious', 'Malicious input'],
    ['undetermined', 'Undetermined'],
  ] as const) {
    const view = render({ status: 'assessed', assessment: { classification: { value: code }, destination: { value: 'backlog-feature' } } });
    view.find(label);
    view.find('Feature backlog');
  }
});

test('malformed stored lists leave valid evidence and reload available', () => {
  const view = render({
    status: 'assessed',
    triageId: 'old',
    version: 1,
    citations: [null, { id: 'report', kind: 'reporter' }],
    assessment: { questions: {}, assertions: 'bad', uncertainties: 'unknown', severity: { workaround: { evidenceIds: 3 } } },
  });
  view.find('Reload session');
  view.find('[1]  Issue report');
  view.find('Raw Triage JSON');
});
