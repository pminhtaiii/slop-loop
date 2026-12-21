import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { answerFixture } from '../runtime/integration/issue-answer-fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const f = await answerFixture();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(f.ui.url + '/conversation/issues');
    await page.getByLabel('Operator token').fill(f.token);
    await page.getByRole('textbox', { name: 'GitHub issue URL' }).fill(f.url);
    await page.getByRole('button', { name: 'Open issue' }).click();
    await page.getByRole('heading', { name: 'Repository answer' }).waitFor();
    for (const text of [f.issue.title, f.issue.body, ...f.comments, 'Checkout applies SAVE10 twice']) await page.getByText(text).first().waitFor();
    for (const [path, end] of [
      ['orders.py', 10],
      ['pricing.py', 5],
      ['discounts.py', 2],
    ]) {
      await page.getByText(path + ':1–' + end, { exact: true }).click();
      const expected = readFileSync(join(f.source, path), 'utf8').trimEnd().split(/\r?\n/u).slice(0, end).join('\n');
      const excerpt = page.getByText(expected, { exact: true });
      await excerpt.waitFor();
      assert.equal(await excerpt.textContent(), expected);
    }
    assert.equal(f.stats.decisions, 1);
    assert.equal(f.stats.starts, 1);
    assert.equal(f.stats.repair, 0);
    console.log('PASS seeded checkout question, three verified excerpts, zero repairs');
  } finally {
    await f.close();
  }
} finally {
  await browser.close();
}
