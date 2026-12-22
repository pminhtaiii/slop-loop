import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { token, question } from './studio-auto-fixture.ts';
import { threadFixture } from './thread-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [390, 1280]) {
    const { ui, calls, posts, settings, targets } = await threadFixture();
    const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 800 } });
    try {
      page.setDefaultTimeout(6000);
      const response = await page.goto(ui.url + '/conversation/thread');
      assert.equal(response.status(), 200);
      const access = page.getByLabel('Operator token');
      const signIn = async key => {
        await access.fill(key);
        await access.press('Enter');
      };
      await signIn('wrong');
      await page.getByText(/Access denied/).waitFor();
      assert.equal(posts.length, 0);
      await signIn(token);
      await page.getByText(/external processing/i).waitFor();
      assert.equal(calls.length, 0);
      const prompt = page.getByRole('textbox', { name: 'Message Studio' });
      const send = async text => {
        await prompt.fill(text);
        await prompt.press('Enter');
      };
      const menu = async () => {
        if (width === 390) await page.getByLabel(/Toggle sidebar|Thanh bên/).press('Enter');
      };
      const newThread = async () => {
        await menu();
        await page.getByRole('button', { name: 'New thread' }).press('Enter');
      };
      await send(question);
      const answer = page.getByText('It adds.');
      await answer.waitFor();
      assert.equal(calls.length, 1);
      assert.deepEqual(posts, ['/api/uc02/sessions', '/api/uc02/sessions/s1/tasks']);
      assert.equal(await page.getByRole('combobox', { name: /workflow|theme/i }).count(), 0);
      const layout = await page.evaluate(() => [
        getComputedStyle(document.body).backgroundColor,
        document.documentElement.scrollWidth <= innerWidth,
        document.querySelector('#compose').getBoundingClientRect().bottom <= innerHeight,
      ]);
      assert.deepEqual(layout, ['rgb(32, 32, 32)', true, true]);
      await page.getByText('calculator.py:3–4').press('Enter');
      await page.getByText('Revision 17dfa92').first().waitFor();
      await page.getByText('return a + b').waitFor();
      await page.getByText('app.py:21–24').press('Enter');
      await page.getByText('Excerpt unavailable').waitFor();
      await newThread();
      await send('Why does multiplication fail?');
      await answer.waitFor();
      await menu();
      await page.getByRole('searchbox').fill('subtraction');
      assert.equal(await page.locator('nav button').count(), 1);
      await page.locator('nav button').press('Enter');
      await page.getByText('return a + b').waitFor();
      assert.equal(posts.length, 4);
      await menu();
      await page.getByLabel('Project', { exact: true }).selectOption({ label: 'Ledger' });
      assert.equal(await answer.count(), 0);
      assert.equal(await page.locator('nav button').count(), 0);
      await send('Where is the sum calculated?');
      await answer.waitFor();
      if (width === 1280) {
        for (let i = 1; i <= 20; i++) {
          await newThread();
          await send('Where is function number ' + i + ' defined?');
          await answer.waitFor();
        }
        assert.equal(await page.locator('nav button').count(), 20);
        assert.equal(await page.locator('nav').getByText('Where is the sum calculated?').count(), 0);
        settings.clarify = true;
        for (let i = 1; i <= 20; i++) {
          await newThread();
          await send('What is the operator on line ' + i + '?');
          await page.getByText('Which operator?').waitFor();
        }
        await newThread();
        const before = calls.length;
        await send('How does multiplication work?');
        await page.getByText(/All 20 threads/).waitFor();
        assert.equal(calls.length, before);
        assert.equal(await page.locator('nav button').count(), 20);
        console.log('Twenty resolved threads evicted in order. Twenty unresolved preserved and further admission refused.');
      }
      await page.getByRole('button', { name: 'Disconnect' }).press('Enter');
      assert.equal(await page.locator('nav button').count(), 0);
      assert.equal(await answer.count(), 0);
      targets.length = 0;
      const before = calls.length;
      await signIn(token);
      await page.getByText(/No available project/).waitFor();
      assert.equal(calls.length, before);
      await page.getByLabel(/Language/).selectOption('vi');
      await page.getByLabel('Mã truy cập').waitFor();
      await page.getByLabel('Nhắn cho Studio').waitFor();
      await menu();
      await page.getByText('Cuộc trò chuyện mới').waitFor();
      assert.equal((await page.goto(ui.url + '/conversation')).status(), 200);
      await page.locator('#conv-submit-btn').waitFor({ state: 'attached' });
      console.log(width, 'keyboard, access, disclosure, question-only owner calls, revision, excerpts, history, identity reset, language and legacy passed');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
