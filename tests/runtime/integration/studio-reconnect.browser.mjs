import { createServer } from 'node:http';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture, token, text } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    assert.deepEqual(await controlledCheck(width, true), await controlledCheck(width, false));
    const { ui, starts, options, actions } = await fixture();
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(5000);
    options.phase = 1;
    try {
      await page.addInitScript(() => {
        const original = window.fetch;
        window.reads = [];
        window.fetch = async (url, init) => {
          if (!String(url).includes('/api/activity/')) return original(url, init);
          const activityId = String(url).split('/').pop();
          window.reads.push(init.headers['Last-Event-ID']);
          return new Response(
            new ReadableStream({
              start(controller) {
                window.sendFrame = (sequence, stage, summary, details = {}, kind = 'progress', observedAt) => {
                  const event = { activityId, sequence, workflow: 'repair', observedAt, kind, stage, summary, details: { experimentId: 'exp1', ...details } };
                  controller.enqueue(new TextEncoder().encode('id: ' + sequence + '\ndata: ' + JSON.stringify(event) + '\n\n'));
                };
                window.disconnect = () => controller.close();
              },
            }),
          );
        };
      });
      await page.goto(ui.url + '/conversation/repair');
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
      await page.selectOption('#python-target', { label: 'Calculator' });
      await page.fill('#conv-prompt-input', text);
      await page.click('#conv-submit-btn');
      await page.waitForFunction(() => window.reads.length === 1);
      await page.evaluate(() => {
        window.check = { operation: 'run-check', role: 'runtime', invocation: 1, at: Date.now() - 48000, phase: 'start' };
        window.sendFrame(1, 'experiment_started', 'Started', {}, 'started');
        window.sendFrame(2, 'tool', 'Check', window.check);
        window.disconnect();
      });
      await page.waitForFunction(() => window.reads.length === 2);
      assert.equal(await page.evaluate(() => window.reads[1]), '2');
      await page.evaluate(() => {
        for (let n = 0; n < 2; n++) {
          window.sendFrame(6, 'commentary', 'Changing hands', { role: 'coder', eventId: 'handoff' });
          window.sendFrame(4, 'tool', 'Done', { ...window.check, phase: 'end', at: Date.now() });
          window.sendFrame(5, 'commentary', 'Correction requested', { role: 'runtime', fallback: true, eventId: 'fallback' });
          window.sendFrame(3, 'confirmed_transition', 'Rejected', { role: 'runtime', confirmedOutcome: true, eventId: 'review' });
          window.sendFrame(2, 'tool', 'Check', window.check);
        }
      });
      await page.getByText('Changing hands', { exact: true }).waitFor();
      assert.deepEqual(await page.locator('.conv-commentary-text').allTextContents(), ['Rejected', 'Correction requested', 'Changing hands']);
      const row = page.locator('.tool-history summary');
      assert.match(await row.innerText(), /Waiting.*1 call/);
      assert.doesNotMatch(await row.innerText(), /\d+s\b/);
      await page.evaluate(() => {
        window.sendFrame(7, 'verify', 'Verified', {}, 'progress', Date.now() - 16000);
        window.sendFrame(8, 'commentary', 'Stale handoff', { role: 'coder', eventId: 'handoff' }, 'progress', Date.now());
        window.sendFrame(9, 'tool', 'Old start', window.check, 'progress', Date.now());
      });
      assert.match(await row.innerText(), /Waiting.*1[67]s.*1 call/);
      await page.evaluate(() => window.sendFrame(11, 'commentary', 'Out of order', { role: 'coder', eventId: 'later' }));
      await page.getByText('Partial history', { exact: true }).waitFor();
      await page.evaluate(() => window.sendFrame(10, 'tool', 'Unknown start', { ...window.check, invocation: 2, at: null }));
      await page.getByText('Out of order', { exact: true }).waitFor();
      assert.equal(await row.innerText(), 'Running check · 2 calls');
      assert.equal(await page.getByText('Partial history', { exact: true }).count(), 0);
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', 'different-operator');
      await page.click('#conv-btn-token');
      await page.evaluate(() => window.sendFrame(12, 'commentary', 'Old operator', { role: 'coder', eventId: 'late' }));
      assert.equal(await page.locator('.tool-history,.conv-commentary-text,.repair-wait,.approval').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(starts.length, 1);
      assert.deepEqual(actions, []);
      console.log(width, 'repair replay passed');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}

async function controlledCheck(width, disconnect) {
  const gate = Promise.withResolvers();
  const mutations = [];
  let completed = false;
  const owner = createServer(async (req, res) => {
    const result = data => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: data }));
    if (req.url === '/api/catalog') return result({ profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] });
    if (req.method === 'POST') {
      mutations.push(req.url);
      req.resume();
      const hints = { link: '</api/experiments/exp1>; rel="status"', 'x-experiment-id': 'exp1' };
      res.writeEarlyHints(hints);
      res.writeEarlyHints({ ...hints, 'x-repair-tool': '1:runtime:run-check:start:' + (Date.now() - 48000) });
      await gate.promise;
      completed = true;
      res.writeEarlyHints({ ...hints, 'x-repair-tool': '1:runtime:run-check:end:' + Date.now() });
    }
    const id = req.url.endsWith('/other') ? 'other' : 'exp1';
    return result({ id, status: completed ? 'completed' : 'running', version: completed ? 2 : 1 });
  });
  await new Promise(resolve => owner.listen(0, '127.0.0.1', resolve));
  const ui = await startWorkspaceUiServer({ token, port: 0, targetUrl: 'http://127.0.0.1:' + owner.address().port, studio: {} });
  const headers = { 'x-operator-token': token, origin: ui.url, 'content-type': 'application/json' };
  const page = await browser.newPage({ viewport: { width, height: 850 } });
  page.setDefaultTimeout(5000);
  async function reopen(id) {
    await page.goto(ui.url + '/conversation/repair?experimentId=' + id);
    if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page
      .getByText(/Repair Pipeline/)
      .first()
      .waitFor();
  }
  try {
    const response = await fetch(ui.url + '/api/conversations/repairs', { headers, method: 'POST', body: JSON.stringify({ source: { kind: 'catalog', caseIds: ['C01'] } }) });
    assert.equal(response.status, 202);
    const {
      result: { activityId },
    } = await response.json();
    const stream = ui.url + '/api/activity/' + activityId;
    const reader = (await fetch(stream, { headers })).body.getReader();
    let raw = '';
    while (!raw.includes('run-check')) {
      const next = await reader.read();
      assert.equal(next.done, false);
      raw += new TextDecoder().decode(next.value);
    }
    await reader.cancel();
    const check = raw
      .split('\n')
      .filter(l => l.startsWith('data:'))
      .map(l => JSON.parse(l.slice(5)))
      .find(e => e.stage === 'tool');
    assert.ok(Number.isSafeInteger(check.observedAt));
    assert.equal((await fetch(stream, { headers: { ...headers, 'x-studio-caller': 'foreign', 'Last-Event-ID': '1' } })).status, 403);
    await reopen('exp1');
    const row = page.locator('.tool-history summary');
    await row.waitFor();
    assert.match(await row.innerText(), /Running check · (4[89]|5\d)s · 1 call/);
    if (disconnect) {
      await reopen('other');
      assert.equal(await row.count(), 0);
      assert.equal(await page.locator('.conv-commentary-text').count(), 0);
      assert.doesNotMatch(await page.locator('body').innerText(), /Confirmed outcome|Waiting for an update/);
      await reopen('exp1');
      await row.waitFor();
      assert.match(await row.innerText(), /Running check · (4[89]|5\d)s · 1 call/);
    }
    gate.resolve();
    await page.getByText('Confirmed outcome: completed.', { exact: true }).waitFor();
    assert.doesNotMatch(await row.innerText(), /\d+s\b|Running/);
    assert.deepEqual(mutations, ['/api/experiments']);
    return { mutations, completed };
  } finally {
    gate.resolve();
    await page.close();
    owner.closeAllConnections();
    owner.close();
    await ui.close();
  }
}
