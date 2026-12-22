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
                window.drop = () => controller.close();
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
      const rows = page.locator('.repair-step summary');
      const status = page.locator('.repair-wait');
      const activity = page.locator('.repair-toggle');
      await activity.waitFor();
      assert.equal(await activity.getAttribute('aria-expanded'), 'false');
      assert.equal(await rows.first().isVisible(), false);
      assert.equal(await activity.innerText(), 'Preparing the workspace');
      await activity.press('Enter');
      assert.equal(await activity.innerText(), 'Hide activity');
      await rows.first().waitFor();
      assert.match(await rows.first().innerText(), /Request admitted/);
      await rows.first().press('Enter');
      assert.equal(await page.locator('.repair-step p').innerText(), '<img src=x>');
      assert.equal(await page.locator('.repair-step img').count(), 0);
      await page.clock.fastForward(3200);
      assert.match(await status.innerText(), /Waiting for an update · [3-9]s/);
      assert.equal(await rows.count(), 1);
      await page.evaluate(() => {
        window.sendStep(2, 'investigate', 'Investigation recorded');
        window.sendStep(3, 'failing_check', 'Baseline failed', 'progress', 'failure');
      });
      await rows.nth(2).waitFor();
      assert.match(await status.innerText(), /· [01]s/);
      await page.clock.fastForward(2400);
      await page.evaluate(() => {
        window.sendStep(3, 'failing_check', 'duplicate');
        window.sendStep(1, 'admitted', 'older');
        window.drop();
      });
      await page
        .getByText(/Unknown status/)
        .first()
        .waitFor();
      await page.clock.fastForward(1200);
      await page.waitForFunction(() => window.reads.length === 2);
      const reads = await page.evaluate(() => window.reads);
      assert.deepEqual(reads[1], [reads[0][0], '3']);
      await page.evaluate(() => {
        window.sendStep(4, 'proposed_plan', 'Plan recorded');
        window.sendStep(5, 'patch_applied', 'Patch recorded');
        window.sendStep(6, 'verify', 'Failed checks', 'progress', 'failure');
        window.sendStep(7, 'review', 'Review recorded');
        window.sendStep(8, 'approval_pending', 'Decision required', 'waiting');
      });
      await page
        .getByText(/Review plan|Inspect exact action/)
        .first()
        .waitFor();
      assert.equal(await rows.count(), 8);
      assert.match((await rows.allTextContents()).join(' '), /Investigating repository.*Baseline.*failed.*Plan.*Patch.*Verification.*failed.*Review/i);
      assert.ok(await rows.first().evaluate(el => document.activeElement === el && el.parentElement.open));
      assert.equal(
        await page
          .locator('.repair-step')
          .getByText(/older|duplicate/)
          .count(),
        0,
      );
      const paused = await status.innerText();
      await page.clock.fastForward(5000);
      assert.equal(await status.innerText(), paused);
      assert.equal(starts.length, 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      // Reopen a held experiment while a confirmed continuation is still streaming.
      await page.route('**/api/conversations/repairs/exp1', async route => {
        const response = await route.fetch();
        const { result } = await response.json();
        await route.fulfill({ json: { ok: true, result: { experiment: result, liveActivityId: reads[0][0] } } });
      });
      await page.goto(ui.url + '/conversation/repair?experimentId=exp1');
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
      await page.waitForFunction(() => window.sendStep !== undefined);
      await page.evaluate(() => {
        window.sendStep(1, 'resumed', 'Confirmed resume');
        window.sendStep(2, 'workspace_setup', 'Setup');
        window.sendStep(3, 'workspace_ready', 'Ready');
        window.sendStep(4, 'baseline_1_preparing', 'Preparing');
      });
      await rows.nth(3).waitFor({ state: 'attached' });
      assert.equal(await activity.innerText(), 'Waiting for an update');
      assert.match(await page.locator('body').innerText(), /Repair progress: Running/);
      await page.clock.fastForward(2200);
      await page.evaluate(() => {
        window.sendStep(4, 'baseline_1_preparing', 'Replay');
        window.sendStep(5, 'baseline_1_fail', 'Failed', 'progress', 'failure');
        window.sendStep(6, 'verification_1_pass', 'Passed');
      });
      await rows.nth(4).waitFor();
      assert.equal(await rows.first().isVisible(), false);
      await activity.press('Space');
      await rows.nth(5).waitFor();
      assert.equal(await rows.count(), 6);
      assert.match((await rows.allTextContents()).join(' '), /Repair resumed.*Docker workspace.*ready.*Baseline check 1.*preparing.*Baseline check 1.*failed.*Verification check 1.*passed/);
      assert.doesNotMatch(await page.locator('body').innerText(), /waiting-approval|Review plan|Inspect exact action|Resume task/);
      assert.equal(starts.length, 1);
      await page.unroute('**/api/conversations/repairs/exp1');
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', 'different-operator');
      await page.click('#conv-btn-token');
      assert.equal(await rows.count(), 0);
      options.distinctIds = true;
      await admit();
      await page.evaluate(() => {
        window.experimentId = 'exp2';
        window.sendStep(1, 'admitted', 'Admitted.', 'started');
        window.sendStep(2, 'verify', 'Wrong activity', 'progress', 'failure', 'foreign');
      });
      await page
        .getByText(/Unknown status/)
        .first()
        .waitFor();
      assert.equal(await rows.count(), 1);
      assert.equal(await page.getByText('Wrong activity').count(), 0);
      await page.getByRole('button', { name: 'Reload owner state' }).click();
      await page
        .getByText(/Review plan|Inspect exact action/)
        .first()
        .waitFor();
      assert.doesNotMatch(await status.innerText(), /Waiting for an update|Unknown status/);
      assert.equal(starts.length, 2);
      console.log(width, 'admission, quiet wait, ordered failures, focus, reconnect, replay, pause and operator reset, mismatched activity and read-only recovery passed');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
