import { approvalFixture } from './thread-approval-fixture.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { repairFixture, positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
async function open(f, width = 1280) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 860 } });
  page.setDefaultTimeout(30000);
  page.on('pageerror', e => console.error(e.message));
  await page.goto(f.ui.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await page.fill('#prompt', positive);
  await page.press('#prompt', 'Enter');
  await page
    .getByText(/Correct subtraction/)
    .first()
    .waitFor();
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const approve = 'Approve plan';
const twice = b =>
  b.evaluate(node => {
    node.click();
    node.click();
  });
try {
  for (const width of [390, 1280]) {
    const f = await repairFixture();
    f.options.phase = 1;
    try {
      const page = await open(f, width);
      assert.equal(await button(page, approve).count(), 1);
      assert.ok(await button(page, approve).evaluate(b => b.getBoundingClientRect().bottom <= document.querySelector('#feed').getBoundingClientRect().bottom));
      assert.deepEqual(f.actions, []);
      await twice(button(page, approve));
      await page.getByText('Verify patch', { exact: true }).first().waitFor();
      assert.deepEqual(f.actions, ['approve', 'resume', 'continue']);
      console.log(width, 'one approval, one resume, one continuation');
      await page.close();
    } finally {
      await f.ui.close();
    }
  }
  async function journey(name, run) {
    const f = await approvalFixture();
    try {
      const page = await open(f);
      await run(page, f);
      console.log(name, 'passed');
      await page.close();
    } finally {
      await f.ui.close();
    }
  }
  async function lose(page, path) {
    await page.route(
      '**/repairs/exp1/' + path,
      async route => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
  }
  function step(f, i = 0) {
    const [d, c] = f.mutations.slice(i * 2);
    assert.equal(d.decision, 'approve');
    assert.equal(d.presentationDigest, 'sha256:' + String(i + 1).repeat(64));
    assert.equal(d.expectedVersion, i + 7);
    assert.equal(c.kind, 'resume');
    assert.equal(c.decisionRef, 'event-' + (i + 1));
    assert.equal(c.expectedTaskVersion, 101 + i);
    assert.equal(c.expectedControlVersion, 3 + 2 * i);
    assert.ok(d.idempotencyKey && c.idempotencyKey);
    assert.notEqual(d.idempotencyKey, c.idempotencyKey);
  }
  await journey('lost decision then owner confirmation', async (page, f) => {
    await lose(page, 'decision');
    f.options.unknown = true;
    await twice(button(page, approve));
    await button(page, 'Check status').waitFor();
    assert.equal(f.mutations.length, 1);
    assert.ok(await page.isDisabled('#prompt'));
    assert.equal(await button(page, 'Continue').count(), 0);
    f.options.unknown = false;
    await button(page, 'Check status').click();
    await button(page, 'Continue').waitFor();
    assert.equal(f.mutations.length, 1);
    await twice(button(page, 'Continue'));
    await page.getByText('Revised plan').first().waitFor();
    step(f);
    assert.equal(f.mutations.length, 2);
  });
  await journey('direct UC05 successor confirms a lost decision', async (page, f) => {
    f.options.realShape = true;
    await lose(page, 'decision');
    await button(page, approve).click();
    await button(page, 'Continue').waitFor();
    assert.equal(f.mutations.length, 1);
    await button(page, 'Continue').click();
    await page.getByText('Revised plan').waitFor();
    assert.equal(f.mutations[1].decisionRef, 'plan-1');
  });
  await journey('mismatched decision receipt locks all directions', async (page, f) => {
    f.options.staleReceipt = true;
    await button(page, approve).click();
    await button(page, 'Check status').waitFor();
    assert.equal(f.mutations.length, 1);
    assert.equal(await button(page, 'Continue').count(), 0);
  });
  await journey('lost resume and reload', async (page, f) => {
    await lose(page, 'continue');
    await twice(button(page, approve));
    await page.getByText('Revised plan').first().waitFor();
    step(f);
    await page.reload();
    assert.equal(f.mutations.length, 2);
  });
  for (const key of ['changed', 'wrongTask', 'missing']) {
    await journey('refuse ' + key, async (page, f) => {
      f.options[key] = true;
      await button(page, approve).click();
      await button(page, 'Check status').waitFor();
      assert.deepEqual(f.mutations, []);
    });
  }
  await journey('reject then explicit feedback only', async (page, f) => {
    const calls = f.models();
    await button(page, 'Decline').click();
    await button(page, 'Revisit plan').click();
    assert.deepEqual(f.mutations, []);
    await button(page, 'Decline').click();
    await button(page, 'Confirm rejection').click();
    await page.getByText(/Declined. Work/).waitFor();
    assert.ok(await page.isDisabled('#prompt'));
    assert.equal(f.models(), calls);
    assert.deepEqual(
      f.mutations.map(m => m.decision),
      ['reject'],
    );
    await button(page, 'Request changes').click();
    const send = button(page, 'Send feedback');
    assert.ok(await send.isDisabled());
    await page.getByRole('textbox', { name: 'What should change?' }).fill('Handle negatives first');
    await twice(send);
    await page.getByText('Revised plan').waitFor();
    assert.equal(f.mutations.length, 2);
    assert.equal(f.mutations[1].kind, 'revise');
    assert.equal(f.mutations[1].feedback, 'Handle negatives first');
    assert.deepEqual(f.counters, [[0, 0]]);
  });
  await journey('direct revision', async (page, f) => {
    await button(page, 'Request changes').click();
    await page.getByRole('textbox', { name: 'What should change?' }).fill('Handle negatives first');
    await button(page, 'Send feedback').click();
    await page.getByText('Revised plan').waitFor();
    assert.deepEqual(
      f.mutations.map(m => m.decision || m.kind),
      ['reject', 'revise'],
    );
    assert.deepEqual(f.counters, [[0, 0]]);
  });
  await journey('real control shape, replan budget and renewed gates', async (page, f) => {
    f.options.realShape = true;
    for (const text of ['Five minus three returned eight', 'Addition used in subtract', 'calc1.py', 'unit · Run subtraction tests', 'Correct subtraction']) {
      await page.getByText(text, { exact: true }).first().waitFor();
    }
    await page.getByText('View evidence').click();
    await page.getByText('<b>Evidence 1</b>', { exact: true }).waitFor();
    for (let i = 0; i < 4; i++) {
      assert.equal(f.mutations.length, i * 2);
      await twice(button(page, approve));
      if (i < 3) {
        await page
          .getByText('Negative input failed on attempt ' + (i + 1))
          .last()
          .waitFor();
        const current = page.locator('.plan').last();
        assert.match(await current.innerText(), new RegExp('calc' + (i + 1) + '.py'));
        assert.match(await current.innerText(), new RegExp('calc' + (i + 2) + '.py'));
        assert.equal(await button(page, approve).count(), 1);
      } else
        await page
          .getByText(/incomplete/i)
          .first()
          .waitFor();
      step(f, i);
    }
    assert.deepEqual(f.counters, [
      [0, 2],
      [1, 4],
      [2, 6],
      [3, 8],
    ]);
    assert.equal(f.mutations.length, 8);
    assert.equal(await button(page, approve).count(), 0);
  });
} finally {
  await browser.close();
}
