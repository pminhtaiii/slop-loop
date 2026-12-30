import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { token } from './project-library.fixture.ts';
import { instruction } from './investigator.fixture.ts';
import { parallelDelivery, combined, corrected } from './parallel-delivery.fixture.ts';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ locale: 'en-US' });
page.setDefaultTimeout(600000);
const panel = page.locator('#local-project');
const line = panel.locator('details summary');
const rows = panel.locator('details[open] li');
const click = name => page.getByRole('button', { name, exact: true }).click();
const seen = [];
const f = await parallelDelivery({
  async observe(role) {
    // Hold the controlled response until the actual activity is visible.
    if (role === 'writers') {
      await line.filter({ hasText: /Updating discount validation.*2 activities/ }).waitFor();
      await line.press('Enter');
      assert.equal(await rows.filter({ hasText: /Coder/ }).count(), 2);
    } else {
      const label = role === 'standards' ? 'Standards reviewer' : 'Spec reviewer';
      await rows.getByText(label, { exact: true }).waitFor({ timeout: 30000 });
      console.log(role, await rows.allInnerTexts());
      assert.equal(await rows.count(), 1);
      assert.match(await line.innerText(), /Reviewing discount validation/);
    }
    assert.equal(await line.count(), 1);
    seen.push(role);
  },
});
const open = async () => {
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await click('Add local project');
};
try {
  const original = f.state();
  await open();
  await page.fill('#prompt', instruction);
  await click('Start isolated repair');
  await click('Include my current work');
  await click('Create integration branch');
  await click('Run admitted repair');
  await panel.getByText(/Review the fix/).waitFor();
  const progress = page.waitForResponse(r => r.url().endsWith('/progress'));
  await click('Approve plan');
  const { result } = await (await progress).json();
  assert.equal(result.verification?.status, 'approval', JSON.stringify({ result, events: f.events, seen }));
  await panel.getByText(/Approval needed/).waitFor();
  assert.deepEqual(seen, ['writers', 'standards', 'spec']);
  assert.deepEqual(f.events, ['investigator', 'a', 'b', 'correction', 'standards', 'spec']);
  assert.ok(f.checks.includes(combined));
  assert.equal(f.checks.at(-1), corrected);
  assert.deepEqual(f.state(), original);
  await f.restart();
  await open();
  await panel.getByText(/Approval needed/).waitFor();
  assert.equal(f.events.length, 6);
  f.laterEdit();
  const before = f.state();
  const ref = f.git('for-each-ref', '--format=%(refname)', 'refs/heads/studio/');
  await click('Approve verified commit');
  await panel.getByText('Approve local delivery', { exact: true }).waitFor();
  assert.equal(f.git('rev-parse', ref), f.head);
  await click('Approve local delivery');
  await panel
    .getByText(/Delivered locally/)
    .first()
    .waitFor();
  assert.equal(f.git('rev-list', '--parents', '-1', ref), f.git('rev-parse', ref) + ' ' + f.head);
  assert.equal(f.git('show', ref + ':main.py'), corrected.trim());
  assert.equal(f.git('show', ref + ':note.py'), 'captured = 1');
  assert.deepEqual(f.state(), before);
  const tip = f.git('rev-parse', ref);
  await page.reload();
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await panel
    .getByText(/Delivered locally/)
    .first()
    .waitFor();
  assert.equal(f.git('rev-parse', ref), tip);
  assert.equal(f.events.length, 6);
  console.log('Unified Chat showed both writers and independent reviews, recovered approval and delivered one corrected commit.', tip);
} finally {
  await browser.close();
  await f.close();
}
