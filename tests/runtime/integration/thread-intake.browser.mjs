import { clear } from './studio-auto-fixture.ts';
import { intakeFixture } from './thread-intake-fixture.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { repairFixture, positive, high } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [390, 1280]) {
    const { ui, options, counts, actions, send, request } = await repairFixture();
    options.phase = 1;
    const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 800 } });
    try {
      page.setDefaultTimeout(6000);
      await page.goto(ui.url + '/conversation/thread');
      await page.fill('#token', token);
      await page.press('#token', 'Enter');
      const submit = async text => {
        await page.fill('#prompt', text);
        const post = page.waitForRequest(r => r.url().endsWith('/intake'));
        await page.press('#prompt', 'Enter');
        return (await post).postDataJSON();
      };
      if (width === 1280) {
        await submit('Fix subtraction. Five minus three gives eight');
        await page.waitForFunction(() => !document.querySelector('#thread').innerText.includes('Checking request'));
        assert.match(await page.locator('#thread').innerText(), /expected behavior/);
        assert.deepEqual(counts(), [1, 1, 0]);
      }
      const admitted = await submit(width === 1280 ? 'two' : positive);
      await page.waitForFunction(
        () =>
          !document.querySelector('#thread').innerText.includes('Checking request') &&
          !document.querySelector('#thread').innerText.includes('Following isolated repair') &&
          document.querySelector('#thread').innerText.includes('Fix subtraction') &&
          document.querySelector('#thread').innerText.includes('Correct subtraction'),
      );
      assert.match(await page.locator('#thread').innerText(), /Correct subtraction/);
      const expected = [1, width === 1280 ? 2 : 1, 1];
      assert.deepEqual(counts(), expected);
      assert.equal((await request('conversations/intake', admitted)).status, 202);
      assert.equal((await send({ idempotencyKey: 'newKey', text: positive, mode: 'auto' })).status, 409);
      assert.deepEqual(counts(), expected);
      assert.deepEqual(actions, []);
      assert.equal(await page.getAttribute('#prompt', 'placeholder'), 'Ask about the plan…');
      await page.fill('#prompt', 'approve');
      await page.press('#prompt', 'Enter');
      await page.getByText(/Work is still paused/).waitFor();
      assert.deepEqual(actions, []);
      assert.deepEqual(counts(), expected);
      assert.equal(await page.getByRole('button', { name: 'Approve plan' }).count(), 1);
      console.log(width, 'isolated plan, no edits');
    } finally {
      await page.close();
      await ui.close();
    }
  }
  {
    const { ui, policy, options, questions, counts } = await repairFixture();
    options.phase = 1;
    policy.decision = clear;
    const page = await browser.newPage({ locale: 'en-US' });
    try {
      await page.goto(ui.url + '/conversation/thread');
      await page.fill('#token', token);
      await page.press('#token', 'Enter');
      const send = async text => {
        await page.fill('#prompt', text);
        await page.press('#prompt', 'Enter');
        await page.waitForFunction(
          () =>
            (document.querySelector('#thread p.msg') && !document.querySelector('#prompt').disabled) ||
            document.querySelector('#thread').innerText.includes('unknown') ||
            document.querySelector('#thread').innerText.includes('Assessment unavailable') ||
            document.querySelector('#thread').innerText.includes('Awaiting approval'),
        );
      };
      await send('Why does subtraction fail? Five minus three gives eight instead of two.');
      assert.match(await page.locator('#thread').innerText(), /It adds/);
      assert.equal(questions.length, 1);
      assert.deepEqual(counts(), [1, 0, 0]);
      policy.decision = high;
      options.extract = async () => ({ goal: 'fix it', observedBehavior: 'Five minus three gives eight', expectedBehavior: 'two' });
      await send('Okay, fix it');
      const result = await page.locator('#thread').innerText();
      assert.match(result, /It adds/);
      assert.match(result, /Correct subtraction/);
      assert.deepEqual(counts(), [2, 1, 1]);
      assert.equal(questions.length, 1);
      console.log('Cited question → affirmative request → isolated plan with preserved answer');
    } finally {
      await page.close();
      await ui.close();
    }
  }
  {
    const { ui, requests } = await intakeFixture();
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 390, height: 800 } });
    try {
      await page.goto(ui.url + '/conversation/thread');
      await page.fill('#token', token);
      await page.press('#token', 'Enter');
      const send = async text => {
        await page.fill('#prompt', text);
        await page.press('#prompt', 'Enter');
        await page.waitForFunction(
          () =>
            (document.querySelector('#thread p.msg') && !document.querySelector('#prompt').disabled) ||
            document.querySelector('#thread').innerText.includes('unknown') ||
            document.querySelector('#thread').innerText.includes('Assessment unavailable'),
        );
      };
      await send('Triage only: please fix subtraction. Five minus three returned eight.');
      const text = await page.locator('#thread').innerText();
      assert.match(text, /Subtraction produced eight/);
      assert.match(text, /Evidence: reporter/);
      assert.match(text, /Recommended destination: repair/);
      assert.match(text, /Missing expected value/);
      assert.match(text, /Which result did you expect/);
      await send('I expected two.');
      assert.deepEqual(requests, ['/api/uc01/triage', '/api/uc01/triage/case1/answers']);
      console.log('Triage evidence and clarification only, no classifier or repair.');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
