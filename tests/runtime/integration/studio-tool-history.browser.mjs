import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture, token, text } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const { ui, starts, options } = await fixture();
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => console.error(e));
    options.phase = 1;
    try {
      // Keep the real admission and owner reload. Control only the delivery of SSE frames.
      await page.addInitScript(() => {
        const original = window.fetch;
        window.reads = [];
        window.fetch = async (url, init) => {
          if (!String(url).includes('/api/activity/')) return original(url, init);
          const activityId = String(url).split('/').pop();
          window.reads.push([activityId, init.headers['Last-Event-ID']]);
          return new Response(
            new ReadableStream({
              start(controller) {
                window.sendStep = (sequence, stage, summary, kind = 'progress', outcome = 'success', id = activityId) => {
                  const event = { activityId: id, sequence, workflow: 'repair', stage, kind, summary, details: { experimentId: window.experimentId || 'exp1', outcome } };
                  controller.enqueue(new TextEncoder().encode('id: ' + sequence + '\ndata: ' + JSON.stringify(event) + '\n\n'));
                };
                window.heartbeat = () => controller.enqueue(new TextEncoder().encode(': beat\n\n'));
                let seq = 1;
                window.emit = (stage, details, kind = 'progress') => {
                  const event = { activityId, sequence: ++seq, workflow: 'repair', stage, kind, summary: 'Update', details: { experimentId: 'exp1', ...details } };
                  controller.enqueue(new TextEncoder().encode('id: ' + seq + '\ndata: ' + JSON.stringify(event) + '\n\n'));
                };
                window.tool = (invocation, operation, phase, at = Date.now()) => window.emit('tool', { invocation, operation, phase, at, role: operation === 'read-file' ? 'coder' : 'runtime' });
              },
            }),
          );
        };
      });
      await page.clock.install();
      async function admit() {
        await page.goto(ui.url + '/conversation/repair');
        if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
        await page.fill('#conv-token-input', token);
        await page.click('#conv-btn-token');
        await page.selectOption('#python-target', { label: 'Calculator' });
        await page.fill('#conv-prompt-input', text);
        await page.click('#conv-submit-btn');
        await page.waitForFunction(() => window.sendStep !== undefined);
      }
      await admit();
      await page.evaluate(() => window.sendStep(1, 'admitted', '<img src=x>', 'started'));

      await page.clock.pauseAt(new Date(Date.now() + 3000));
      await page.evaluate(() => {
        for (let i = 1; i <= 20; i++) {
          window.tool(i, 'read-file', 'start');
          window.tool(i, 'read-file', 'end');
        }
        window.tool(21, 'run-command', 'start');
      });
      const row = page.locator('.tool-history summary'),
        list = page.locator('.tool-history ol');
      const advance = ms => page.clock.fastForward(ms);
      const activity = page.locator('.repair-toggle').last();
      await activity.press('Enter');
      await row.waitFor();
      assert.match(await row.innerText(), /Running command.*21 calls/);
      assert.equal(await list.isVisible(), false);
      await row.press('Enter');
      assert.ok(await list.evaluate(el => el.scrollHeight > el.clientHeight));
      await advance(10000);
      await page.evaluate(() => window.tool(22, 'read-file', 'start'));
      assert.match(await row.innerText(), /Reading file.*1 other.*22 calls/);
      assert.ok(await row.evaluate(el => document.activeElement === el && el.parentElement.open));
      assert.match(await list.locator('li').first().innerText(), /Coder.*Reading file/);
      await page.evaluate(() => {
        window.emit('tool', { invocation: 22, operation: 'read-file', phase: 'end', role: 'runtime' });
        window.emit('tool', { invocation: 99, operation: 'read-file', phase: 'start', role: 'unknown' });
      });
      assert.match(await row.innerText(), /Reading file.*1 other.*22 calls/);
      await page.evaluate(() => {
        window.tool(22, 'read-file', 'end');
        window.tool(22, 'read-file', 'end');
        window.tool(22, 'read-file', 'start');
      });
      await advance(30000);
      await page.evaluate(() => window.emit('verification_1_validating'));
      await advance(8000);
      assert.match(await row.innerText(), /Running command.*48s.*22 calls/);
      assert.equal(await page.locator('.repair-wait').count(), 0);
      await page.evaluate(() => window.tool(21, 'run-command', 'end'));
      await advance(6000);
      await page.evaluate(() => {
        window.tool(21, 'run-command', 'end');
        window.tool(21, 'run-command', 'start');
      });
      await advance(6000);
      assert.match(await row.innerText(), /Waiting.*12s/);
      await row.press('Space');
      await advance(3000);
      await page.evaluate(() => window.heartbeat());
      await advance(1000);
      assert.match(await row.innerText(), /Waiting.*16s/);
      await page.evaluate(() => window.tool(23, 'run-command', 'start', null));
      assert.doesNotMatch(await row.innerText(), /\d+s\b/);
      options.mode = 'approved';
      await activity.press('Space');
      await page.evaluate(() => window.emit('approval_recorded', {}, 'waiting'));
      const resume = page.getByRole('button', { name: 'Resume task' });
      await resume.waitFor();
      await advance(5000);
      assert.doesNotMatch(await row.innerText(), /\d+s\b|Waiting|Running command/);
      await resume.press('Enter');
      await page.waitForFunction(() => window.reads.length > 1, null, { polling: 100 });
      await page.evaluate(() => {
        window.sendStep(1, 'resumed', 'Resume', 'started');
        window.tool(1, 'read-file', 'start');
      });
      await page.locator('.repair-step summary').filter({ hasText: 'Approval recorded' }).waitFor();
      assert.match(await row.innerText(), /Reading file.*24 calls/);
      await page.evaluate(() => window.emit('tool_partial'));
      assert.match(await row.innerText(), /· Partial history/);
      assert.doesNotMatch(await row.innerText(), /Reading file/);
      await page.evaluate(() => window.emit('deliver', {}, 'completed'));
      if (!(await row.isVisible())) await activity.press('Enter');
      await row.click();
      assert.equal(await list.locator('li').count(), 24);
      assert.ok(await list.isVisible());
      assert.doesNotMatch(await row.innerText(), /\d+s\b|Waiting|Running command/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(starts.length, 1);
      console.log(width, 'tool history, overlap, heartbeat, single clock, completion passed');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
