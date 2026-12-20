import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

import { runInNewContext } from 'node:vm';
import { TASK_CONVERSATION_SCRIPT } from '../../../src/runtime/studio-conversation.ts';

const headers = { 'x-operator-token': 'controlled-token', 'content-type': 'application/json' };
const inspect = { workflow: 'UC-04', taskId: 'task-a', action: 'inspect' };
test('recovery renders checkpoint, task references, budget and compaction using owner values', () => {
  const { recoverySummaryText, recoveryDetailText } = runInNewContext(`${TASK_CONVERSATION_SCRIPT}\n({ recoverySummaryText, recoveryDetailText })`, {}) as {
    recoverySummaryText: (summary: string) => string;
    recoveryDetailText: (detail: string) => readonly [string, string];
  };
  assert.equal(recoverySummaryText('Checkpoint only. Last state was waiting_approval.'), 'Chỉ có checkpoint. Trạng thái gần nhất: đang chờ phê duyệt.');
  assert.equal(recoverySummaryText('Task is pending.'), 'Tác vụ đang chờ xử lý.');
  assert.deepEqual(Array.from(recoveryDetailText('Task task-49 · Run run_007')), ['Tác vụ', 'task-49 · Lượt chạy run_007']);
  assert.deepEqual(Array.from(recoveryDetailText('run tokens used 93 of 100')), ['Ngân sách', 'Lượt chạy · token đã dùng 93 / 100']);
  assert.deepEqual(Array.from(recoveryDetailText('task cost used 0.4 of 2.5')), ['Ngân sách', 'Tác vụ · chi phí đã dùng 0.4 / 2.5']);
  assert.deepEqual(Array.from(recoveryDetailText('2 of 7 steps done · 3 open risks · 0 constraints')), ['Rút gọn ngữ cảnh', '2 / 7 bước đã xong · 3 rủi ro còn mở · 0 ràng buộc']);
  assert.deepEqual(Array.from(recoveryDetailText('Report used upstream figures')), ['Chi tiết', 'Report used upstream figures']);
});

test('recent task selection fills the form without dispatching and keeps workflow histories separate', () => {
  class Element {
    children: Element[] = [];
    readonly attributes = new Map<string, string>();
    value = '';
    textContent = '';
    focused = false;
    isConnected = true;
    parentElement?: Element;
    onclick?: () => void;
    readonly tag: string;
    constructor(tag = '') {
      this.tag = tag;
    }
    append(node: Element) {
      this.children.push(node);
    }
    insertBefore(node: Element, reference: Element) {
      this.children = this.children.filter(child => child !== node);
      const position = this.children.indexOf(reference);
      this.children.splice(position === -1 ? this.children.length : position, 0, node);
    }
    replaceChildren() {
      this.children = [];
    }
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    }
    focus() {
      this.focused = true;
    }
    reportValidity() {
      return true;
    }
  }
  const ids = new Map<string, Element>();
  function element(id: string): Element {
    const node = ids.get(id) ?? new Element();
    ids.set(id, node);
    return node;
  }
  element('version').parentElement = new Element();
  const state = { workflow: 'review', review: { recent: [{ id: 'demo-review', version: 'v1' }] }, recovery: { recent: [{ id: 'demo-recovery', version: '' }] } };
  let fetches = 0;
  const view = runInNewContext(`${TASK_CONVERSATION_SCRIPT}\nbindTasks(form)`, {
    state,
    form: new Element(),
    byId: element,
    document: { createElement: (tag: string) => new Element(tag) },
    memToken: 'controlled-operator',
    AbortController,
    fetch: () => {
      fetches++;
    },
  }) as { select(name: string): void };
  view.select('review');
  assert.equal(element('task-submit').textContent, 'Xem đánh giá');
  element('task-history')
    .children.find(node => node.tag === 'button')
    ?.onclick?.();
  assert.equal(element('task').value, 'demo-review');
  assert.equal(element('version').value, 'v1');
  assert.equal(element('task-submit').focused, true);
  assert.equal(
    element('task-history')
      .children.find(node => node.tag === 'button')
      ?.attributes.get('aria-current'),
    'true',
  );
  assert.equal(fetches, 0);
  state.workflow = 'recovery';
  view.select('recovery');
  assert.equal(element('task-submit').textContent, 'Tra cứu tác vụ');
  assert.deepEqual(
    element('task-history')
      .children.filter(node => node.tag === 'button')
      .map(node => node.textContent),
    ['demo-recovery'],
  );
});
test('Studio detaches and replays completion without repeating the task operation', async t => {
  const gate = Promise.withResolvers<undefined>();
  let calls = 0;
  const server = await startWorkspaceUiServer({
    port: 0,
    token: headers['x-operator-token'],
    standalone: true,
    studio: {
      recovery: async input => {
        calls++;
        await gate.promise;
        return { summary: 'Paused', details: [input.taskId], actions: ['resume'], version: '1' };
      },
    },
  });
  t.after(() => server.close());
  const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify(inspect) });
  assert.equal(start.status, 202);
  const { activityId } = (await start.json()) as { activityId: string };
  const url = new URL('/api/activity/' + activityId, server.url);
  for (const bad of [{}, { ...headers, origin: 'https://example.org' }]) assert.ok((await fetch(url, { headers: bad })).status >= 400);
  const response = await fetch(url, { headers });
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  assert.ok(response.body);
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('progress')) text += new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /id: 1/);
  assert.ok(!text.includes('task-a'));
  await reader.cancel();
  gate.resolve(undefined);
  const replay = await fetch(url, { headers: { ...headers, 'Last-Event-ID': '2' } });
  const last = await replay.text();
  assert.match(last, /id: 3/);
  assert.doesNotMatch(last, /id: [12]/);
  assert.equal((await fetch(url, { headers: { ...headers, 'Last-Event-ID': '4' } })).status, 400);
  assert.equal(((await (await fetch(url + '/result', { headers })).json()) as { summary: string; failed?: boolean }).summary, 'Paused');
  assert.equal(calls, 2, 'one admitted inspection and one authorized result read');
});
test('the conversation keeps credentials out of the document and reports the absent host', async t => {
  const server = await startWorkspaceUiServer({ port: 0, token: headers['x-operator-token'], standalone: true });
  t.after(() => server.close());
  const doc = await fetch(new URL('/conversation', server.url));
  assert.equal(doc.status, 200);
  const html = await doc.text();
  assert.match(html, /Đánh giá mã nguồn/);
  assert.ok(!html.includes(headers['x-operator-token']));
  const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify({ workflow: 'UC-06', taskId: 'task-a', version: 'v1', action: 'review' }) });
  const { activityId } = (await start.json()) as { activityId: string };
  const url = new URL('/api/activity/' + activityId, server.url);
  assert.match(await (await fetch(url, { headers })).text(), /failed/);
  assert.equal(((await (await fetch(url + '/result', { headers })).json()) as { summary: string; failed?: boolean }).summary, 'Review unavailable');
});
test('review result rechecks current authority after replay and withholds revoked evidence', async t => {
  const held = Promise.withResolvers<undefined>();
  let verified = true,
    access = true,
    version = 'v1';
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: headers['x-operator-token'],
    studio: {
      reviewHost: {
        async current(taskId) {
          await held.promise;
          if (taskId !== 'task-a') return null;
          return { taskId, version, verified, authorizedRefs: access ? ['evidence-9'] : [], review: { taskId, version, status: 'accepted', findings: [], evidenceRefs: ['evidence-9'] } };
        },
      },
    },
  });
  t.after(() => server.close());
  const operation = async (taskId: string) => {
    const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify({ workflow: 'UC-06', taskId, version: 'v1', action: 'review' }) });
    const { activityId } = (await start.json()) as { activityId: string };
    const url = new URL('/api/activity/' + activityId, server.url);
    const stream = await fetch(url, { headers });
    assert.ok(stream.body);
    const reader = stream.body.getReader();
    let first = '';
    while (!first.includes('progress')) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      first += new TextDecoder().decode(chunk.value);
    }
    await reader.cancel();
    held.resolve(undefined);
    const history = await (await fetch(url, { headers: { ...headers, 'last-event-id': '2' } })).text();
    assert.match(history, /id: 3/);
    assert.doesNotMatch(history, /id: [12]/);
    assert.doesNotMatch(history, /evidence-9|accepted/);
    return async () => (await (await fetch(url + '/result', { headers })).json()) as { summary: string; failed?: boolean };
  };
  const result = await operation('task-a');
  assert.equal((await result()).summary, 'Review accepted');
  access = false;
  assert.equal((await result()).summary, 'Review evidence unavailable');
  access = true;
  version = 'v2';
  assert.equal((await result()).summary, 'Review unavailable');
  version = 'v1';
  verified = false;
  assert.equal((await (await operation('task-a'))()).failed, true);
  assert.equal((await (await operation('foreign'))()).failed, true);
});

test('an interrupted task command stays unknown and a later inspection never repeats it', async t => {
  const calls: string[] = [];
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: headers['x-operator-token'],
    studio: {
      recovery: async input => {
        calls.push(input.action);
        if (input.action === 'resume') throw Error('SECRET');
        return { summary: 'Mapping unavailable', failed: true, details: [], version: '', actions: [] };
      },
    },
  });
  t.after(() => server.close());
  const post = (body: unknown) => fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await post({ ...inspect, action: 'resume' })).status, 400);
  for (const body of [{ ...inspect, action: 'resume', version: 'v1' }, inspect]) {
    const { activityId } = (await (await post(body)).json()) as { activityId: string };
    const url = new URL('/api/activity/' + activityId, server.url);
    assert.match(await (await fetch(url, { headers })).text(), /failed/);
    for (let i = 0; i < 2; i++) {
      const result = await (await fetch(url + '/result', { headers })).text();
      assert.doesNotMatch(result, /SECRET/);
      assert.match(result, /Outcome unknown|Mapping unavailable/);
    }
  }
  assert.deepEqual(calls, ['resume', 'inspect']);
});

test('a stalled owner ends observation with unknown outcome, permitting a fresh inspection only on request', async t => {
  const calls: string[] = [];
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: headers['x-operator-token'],
    proxyTimeoutMs: 50,
    studio: {
      recovery: async input => {
        calls.push(input.action);
        if (input.action === 'pause') await Promise.withResolvers<undefined>().promise;
        return { summary: 'Current state', details: [], actions: [], version: '2' };
      },
    },
  });
  t.after(() => server.close());
  for (const command of [{ ...inspect, action: 'pause', version: '1' }, inspect]) {
    const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify(command) });
    assert.equal(start.status, 202);
    const { activityId } = (await start.json()) as { activityId: string };
    const url = new URL('/api/activity/' + activityId, server.url);
    const stream = await fetch(url, { headers, signal: AbortSignal.timeout(3000) });
    assert.match(await stream.text(), command.action === 'pause' ? /failed/ : /completed/);
    const result = await fetch(url + '/result', { headers });
    assert.match(await result.text(), command.action === 'pause' ? /Outcome unknown/ : /Current state/);
  }
  assert.deepEqual(calls, ['pause', 'inspect', 'inspect']);
});
