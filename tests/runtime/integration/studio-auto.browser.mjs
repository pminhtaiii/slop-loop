import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { autoFixture, question, token, clear } from './studio-auto-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [390, 1280]) {
    const { ui, posts, calls, options } = await autoFixture();
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    try {
      page.setDefaultTimeout(6000);
      const apply = async () => {
        if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
        await page.fill('#conv-token-input', token);
        await page.click('#conv-btn-token');
      };
      const open = async () => {
        await page.goto(ui.url + '/conversation');
        await apply();
        await page.selectOption('#python-target', { label: 'Billing' });
        await page.getByText('Controlled data').waitFor();
      };
      const auto = page.getByRole('checkbox', { name: /Auto/ });
      const prompt = page.locator('#conv-prompt-input'),
        submit = page.locator('#conv-submit-btn');
      const send = async text => {
        await prompt.fill(text);
        await submit.press('Enter');
      };
      const layout = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await open();
      assert.equal(await auto.count(), 1);
      await auto.press('Space');
      await page.getByText(/Gemini.*immediately/).waitFor();
      await layout();
      await page.route(
        '**/api/conversations/intake',
        async route => {
          const response = await route.fetch();
          if (route.request().postDataJSON().mode === 'auto') await route.abort();
          else await route.fulfill({ response });
        },
        { times: 1 },
      );
      await send(question);
      await page.getByText('calculator.py:3-3', { exact: true }).waitFor();
      await page.getByText(/Auto selected Ask codebase for Billing/).waitFor();
      assert.equal(await auto.isVisible(), false);
      await send('And division?');
      await page.locator('.rag-answer').getByText('Insufficient Evidence', { exact: true }).waitFor();
      await layout();
      assert.equal(calls.length, 1);
      assert.equal(posts.length, 3);
      assert.ok(posts[2].path.endsWith('/turns'));
      await open();
      await auto.check();
      options.decide = async () => ({ ...clear, choice: { answer: 'repair', probabilities: { question: 0, repair: 1, other: 0 } } });
      await send('Fix subtraction then review it');
      await page.getByText('Select Fix bug and supply more detail. No task has started.', { exact: true }).waitFor();
      assert.equal(await auto.isChecked(), false);
      assert.ok(await prompt.evaluate(el => el === document.activeElement));
      assert.equal(posts.length, 3);
      await send(question);
      await page.getByText('calculator.py:3-3', { exact: true }).waitFor();
      assert.equal(calls.length, 2);
      assert.equal(options.groq, 0);
      await open();
      await auto.check();
      const delayed = Promise.withResolvers(),
        resume = Promise.withResolvers();
      await page.route(
        '**/api/conversations/intake',
        async route => {
          delayed.resolve();
          await resume.promise;
          await route.continue();
        },
        { times: 1 },
      );
      await send(question);
      await delayed.promise;
      await page.getByText('Cancel routing').click();
      await page.waitForFunction(() => !document.getElementById('auto-mode').disabled);
      resume.resolve();
      await auto.check();
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers();
      options.decide = async () => {
        entered.resolve();
        await release.promise;
        return clear;
      };
      await send(question);
      await entered.promise;
      await page.selectOption('#python-target', '');
      await page.getByText('Cancel routing').waitFor({ state: 'hidden' });
      release.resolve();
      await page.waitForFunction(() => !document.getElementById('auto-mode').disabled);
      assert.equal(posts.length, 5);
      options.decide = async () => clear;
      options.revoke = true;
      await page.selectOption('#python-target', { label: 'Billing' });
      await auto.check();
      const refusal = Promise.withResolvers();
      options.decide = async () => {
        await refusal.promise;
        return clear;
      };
      await send(question);
      await prompt.fill('New question typed during routing');
      refusal.resolve();
      await page.getByText('Current source or question service unavailable. Try again.', { exact: true }).waitFor();
      assert.equal(posts.length, 6);
      assert.equal(await prompt.inputValue(), 'New question typed during routing');
      options.revoke = false;
      await send(question);
      await page.getByText('calculator.py:3-3', { exact: true }).waitFor();
      await open();
      options.lose = true;
      await page.selectOption('#python-target', { label: 'Billing' });
      await auto.check();
      await send(question);
      await page.getByText('Actions paused').waitFor();
      assert.equal(await submit.isDisabled(), true);
      assert.equal(await page.getByText('Start fresh question').count(), 0);
      await page.reload();
      await apply();
      await page.getByText('Check Auto status').click();
      await page.getByText('Actions paused').waitFor();
      assert.equal(await submit.isDisabled(), true);
      assert.equal(posts.length, 10);
      assert.equal(calls.length, 5);
      console.log(width, 'target change cancelled, lost owner receipt locked before and after reload');
      console.log(width, 'cited answer after lost response, follow-up insufficiency, manual fallback, keyboard, layout passed');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
