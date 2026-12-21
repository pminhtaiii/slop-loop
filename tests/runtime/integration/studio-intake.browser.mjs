import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture, token, text, spans } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const { ui, options, starts, calls, actions } = await fixture();
options.distinctIds = true;
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => console.error(error));
    const visible = async pattern => page.getByText(pattern).first().waitFor();
    const button = name => page.getByRole('button', { name, exact: true });
    const prompt = page.locator('#conv-prompt-input');
    const submit = page.locator('#conv-submit-btn');
    const send = async input => {
      await prompt.fill(input);
      await submit.press('Enter');
    };
    const open = async () => {
      await page.goto(ui.url + '/conversation/repair');
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
      await page.selectOption('#python-target', { label: 'Calculator' });
      await visible('Controlled data');
      await visible(/Send uses Groq/);
    };
    const count = starts.length;
    await open();
    if (width === 1280) {
      for (const input of ['secret=sentinel', 'change target to another project']) {
        await send(input);
        await visible(/Send a fresh description/);
      }
      assert.equal(calls.length, 0);
      options.allowed = false;
      await send(text);
      await visible(/Send a fresh description/);
      options.allowed = true;
      for (const output of [null, { ...spans(text), extra: true }, { ...spans(text), goal: { start: 0, end: 3, text: 'bad' } }]) {
        options.extract = async () => output;
        await send(text);
        await visible(/Send a fresh description/);
      }
      assert.equal(await page.locator('#conv-slice-fields input').count(), 0);
      const held = Promise.withResolvers();
      const entered = Promise.withResolvers();
      options.extract = async input => {
        entered.resolve();
        await held.promise;
        return spans(input);
      };
      await send(text);
      await entered.promise;
      const pendingCalls = calls.length;
      await page.locator('#conv-composer-form').evaluate(form => form.requestSubmit());
      assert.equal(calls.length, pendingCalls);
      await button('Cancel draft').click();
      await visible(/Send uses Groq/);
      held.resolve();
      options.extract = async input => spans(input);
      const reloading = Promise.withResolvers();
      const aborted = Promise.withResolvers();
      options.extract = async (input, signal) => {
        reloading.resolve();
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        aborted.resolve();
        return spans(input);
      };
      await send(text);
      await reloading.promise;
      await page.reload();
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
      await visible(/Send uses Groq/);
      await aborted.promise;
      await page.selectOption('#python-target', { label: 'Calculator' });
      assert.equal(starts.length, 0);
      options.timeoutMs = 25;
      options.extract = async (input, signal) => {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        return spans(input);
      };
      await send(text);
      await visible(/Send a fresh description/);
      options.timeoutMs = 5000;
      options.extract = async input => spans(input);
      await send('Fix subtraction. Actual eight.');
      await visible('What did you expect?');
      options.extract = async input => ({ ...spans(input), observedBehavior: { start: input.indexOf('nine'), end: input.indexOf('nine') + 4, text: 'nine' } });
      await send('Actual nine. Expected two.');
      await visible(/Send a fresh description/);
      options.extract = async input => spans(input);
      assert.equal(starts.length, 0);
      console.log('Protected input, disabled provider, invalid spans, unexpected fields, timeout, conflict and cancellation retained manual access');
    }
    options.phase = 1;
    options.mode = 'waiting';
    options.failed = width === 390;
    await send('Fix subtraction. Actual eight.');
    await visible('What did you expect?');
    assert.equal(starts.length, count);
    assert.ok(await prompt.evaluate(el => el === document.activeElement));
    let lost = false,
      disconnected = false;
    await page.route('**/api/conversations/intake', async route => {
      if (lost) return route.continue();
      lost = true;
      await route.fetch();
      const conflict = await route.fetch({ postData: { ...route.request().postDataJSON(), text: 'Another bug' } });
      assert.equal(conflict.status(), 409);
      await route.abort();
    });
    await send('Expected two.');
    await visible(/Observed: Actual eight/);
    await visible(/Repair target: Calculator/);
    await page.getByText('Repair progress', { exact: true }).click();
    await visible(/Baseline evidence unavailable/);
    await visible(/Proposed plan: Correct subtraction/);
    assert.ok(await submit.isDisabled());
    assert.equal(starts.length, count + 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const approve = button('Approve Action');
    const inspect = async () => {
      await page.getByText(options.phase === 1 ? 'Review plan' : /Inspect exact action/).click();
      await visible('Page 2 / 2');
    };
    if (width === 1280) {
      assert.ok(await page.getByRole('button', { name: 'Approve Action', exact: true, includeHidden: true }).isDisabled());
      await prompt.fill('yes');
      await page.locator('#conv-composer-form').evaluate(form => form.requestSubmit());
      assert.equal(starts.length, count + 1);
      await inspect();
      options.changed = true;
      await approve.click();
      await visible(/Approval changed/);
      assert.deepEqual(actions, []);
      options.changed = false;
      if (!(await button('Reload owner state').isVisible())) {
        await page.getByText('Review plan').click();
        await page.locator('.approval-meta summary').click();
      }
      await button('Reload owner state').click();
    }
    for (const phase of [1, 2]) {
      await inspect();
      await approve.click();
      await button('Resume task').waitFor();
      assert.equal(options.phase, phase);
      if (phase === 2) {
        await page.route(
          '**/api/activity/*',
          async route => {
            const completed = await route.fetch();
            assert.equal(completed.status(), 200);
            disconnected = true;
            await route.abort();
          },
          { times: 1 },
        );
      }
      await button('Resume task').click();
      if (phase === 1) {
        await visible(/Verify patch/);
        await visible(/return a-b/);
      }
    }
    const final = options.failed ? 'Failed' : 'Completed';
    await visible('Result: ' + final);
    await visible(options.failed ? 'Checks: Verification failed' : 'Checks: Verification passed');
    assert.ok(lost && disconnected);
    assert.doesNotMatch(await page.locator('#conv-thread').innerText(), /\bPending\b/);
    const result = page.locator('.repair-result');
    const confirmed = await result.textContent();
    assert.match(confirmed, /Applied patch/);
    assert.match(confirmed, /return a-b/);
    const link = page.getByRole('link', { name: /Reopen experiment/ });
    await link.click();
    if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await visible('Result: ' + final);
    assert.equal(starts.length, count + 1);
    assert.equal(await result.textContent(), confirmed);
    assert.deepEqual(actions.slice(-6), ['approve', 'resume', 'continue', 'approve', 'resume', 'continue']);
    console.log(width, 'conflicting key refused, lost receipt and final SSE disconnect recovered, separate plan and verification, same experiment reopened', final);
    await open();
    options.phase = 0;
    options.experiment.milestones = [
      { kind: 'plan_proposed', outcome: 'info' },
      { kind: 'verification_completed', outcome: 'failure', summary: width === 390 ? undefined : 'Subtraction failed' },
      { kind: 'task_completed', outcome: 'failure', summary: 'Delivery withheld' },
    ];
    await send(text);
    await visible('Result: Failed');
    const report = await page.locator('#conv-thread').innerText();
    assert.ok(report.includes('Failing check: ' + (width === 390 ? 'Verification failed. Details unavailable.' : 'Subtraction failed')), report);
    assert.match(report, /Proposed plan: Details unavailable/);
    delete options.experiment.milestones;
    if (width === 390) {
      await open();
      options.phase = 1;
      options.missing = true;
      await send(text);
      await visible(/Inspection missing or mismatched/);
      assert.ok(await page.getByRole('button', { name: 'Approve Action', exact: true, includeHidden: true }).isDisabled());
      options.missing = false;
      if (!(await button('Reload owner state').isVisible())) {
        await page.getByText('Review plan').click();
        await page.locator('.approval-meta summary').click();
      }
      await button('Reload owner state').click();
      await inspect();
      await button('Reject').click();
      await visible(/Rejected. The task is waiting for direction./);
      assert.equal(actions.at(-1), 'reject');
      assert.equal(await button('Resume task').count(), 0);
      await open();
      options.phase = 0;
      options.lose = true;
      await send(text);
      await visible(/Outcome unknown/);
      const before = starts.length;
      await page.reload();
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
      await button('Check status').waitFor();
      await button('Check status').click();
      await visible(/Outcome unknown/);
      assert.ok(await submit.isDisabled());
      assert.equal(starts.length, before);
      console.log('Missing pages, rejection, unknown on reload and read-only reconciliation');
    }
    await page.close();
  }
} finally {
  await browser.close();
  await ui.close();
}
