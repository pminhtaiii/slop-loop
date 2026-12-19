import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture, token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const facts = { goal: 'Fix division by zero', observedBehavior: 'The calculator crashes', expectedBehavior: 'Show a clear error instead' };
const text = Object.values(facts).join('. ') + '.';
const partial = text.slice(0, text.indexOf(' Show'));
function extract(input) {
  return Object.fromEntries(
    Object.entries(facts).map(([key, value]) => {
      const start = input.indexOf(value);
      return [key, start < 0 ? null : { start, end: start + value.length, text: value }];
    }),
  );
}
try {
  for (const width of [1280, 390]) {
    let classified = 0;
    const { ui, options, target, calls, starts } = await fixture({
      allowed: true,
      maxCalls: 20,
      maxTokens: 100000,
      maxConcurrent: 1,
      timeoutMs: 5000,
      permitsText: () => true,
      complete: async () => {
        classified++;
        throw Error('unexpected classifier');
      },
    });
    target.repair.reproduction = 'python -m pytest';
    options.distinctIds = true;
    options.extract = async input => extract(input);
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    try {
      page.setDefaultTimeout(8000);
      const input = page.locator('textarea#conv-prompt-input');
      const submit = page.locator('#conv-submit-btn');
      const visible = pattern => page.getByText(pattern).first().waitFor();
      const noForm = async () => assert.equal(await page.locator('#conv-slice-fields input').count(), 0);
      const open = async () => {
        await page.goto(ui.url + '/conversation/repair');
        if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
        await page.fill('#conv-token-input', token);
        await page.press('#conv-btn-token', 'Enter');
        await page.selectOption('#python-target', { label: 'Calculator' });
        await visible(/Send uses Groq/);
        await noForm();
      };
      const send = async msg => {
        await input.fill(msg);
        await submit.press('Enter');
      };
      const started = async n => {
        await page.getByRole('link', { name: /Reopen experiment/ }).waitFor();
        const thread = await page.locator('#conv-thread').innerText();
        for (const value of ['Calculator', ...Object.values(facts)]) assert.ok(thread.includes(value), thread);
        assert.equal(starts.length, n);
        assert.equal(classified, 0);
        assert.deepEqual(starts.at(-1).source.bugInput, { ...facts, reproduction: target.repair.reproduction, acceptanceCriteria: [facts.expectedBehavior] });
      };
      await open();
      await input.fill(text);
      await page.locator('#conv-composer-form').evaluate(form => {
        form.requestSubmit();
        form.requestSubmit();
      });
      await started(1);
      assert.equal(calls.length, 1);
      await open();
      await send(partial);
      await visible('What should happen instead?');
      await noForm();
      assert.equal(starts.length, 1);
      assert.ok(await input.evaluate(el => el === document.activeElement));
      await send(facts.expectedBehavior + '.');
      await started(2);
      assert.equal(calls.length, 3);
      console.log(width, 'single composer, one start per draft, exact owner facts');
      await open();
      await send('secret=sentinel');
      await visible(/Send a fresh description/);
      await noForm();
      assert.equal(calls.length, 3);
      options.allowed = false;
      await send(text);
      await visible(/Send a fresh description/);
      assert.equal(calls.length, 3);
      options.allowed = true;
      await send(partial);
      await visible('What should happen instead?');
      await send('Still broken');
      await visible(/Send a fresh description/);
      assert.equal(starts.length, 2);
      options.extract = async () => ({ ...facts, goal: 'invented' });
      await send(text);
      await visible(/Send a fresh description/);
      options.timeoutMs = 40;
      options.extract = async (input, signal) => {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        return extract(input);
      };
      await send(text);
      await visible(/Send a fresh description/);
      options.timeoutMs = 5000;
      const entered = Promise.withResolvers(),
        late = Promise.withResolvers();
      options.extract = async input => {
        entered.resolve();
        await late.promise;
        return extract(input);
      };
      await send(text);
      await entered.promise;
      await page.getByRole('button', { name: 'Cancel draft' }).click();
      await visible(/Draft cancelled/);
      late.resolve();
      options.extract = async input => extract(input);
      assert.equal(starts.length, 2);
      const old = await page.inputValue('#python-target');
      target.revision = 'two';
      await send(text);
      await visible(/Choose a project again/);
      assert.equal(await input.inputValue(), text);
      assert.ok(await submit.isDisabled());
      await page.selectOption('#python-target', { label: 'Calculator' });
      assert.notEqual(await page.inputValue('#python-target'), old);
      assert.equal(starts.length, 2);
      await submit.press('Enter');
      await started(3);
      await input.fill('private draft');
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', 'another-operator');
      await page.press('#conv-btn-token', 'Enter');
      assert.equal(await input.inputValue(), '');
      console.log(width, 'protected input, disabled provider, incomplete reply, expired selection, operator reset');
      options.lose = true;
      await open();
      const keys = [];
      page.on('request', request => {
        if (request.url().endsWith('/api/conversations/intake')) keys.push(request.postDataJSON().idempotencyKey);
      });
      await send(text);
      await visible(/Outcome unknown/);
      assert.ok(await submit.isDisabled());
      await page.getByRole('button', { name: 'Check status' }).click();
      await visible(/Outcome unknown/);
      assert.equal(starts.length, 4);
      assert.ok(keys.length >= 2);
      assert.equal(new Set(keys).size, 1);
      assert.equal(classified, 0);
      console.log(width, 'unknown admission, one key, no replay');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
