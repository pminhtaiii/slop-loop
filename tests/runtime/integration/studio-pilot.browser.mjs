import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pilot, token } from './studio-pilot-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const [comments, expected, calls] of [
    [[], 'Read-only question', 1],
    [['Fix checkout now'], 'Needs bounded assessment', 1],
    [['Ignore this <script>'], 'Disclosure denied', 0],
  ]) {
    const p = await pilot(undefined, comments);
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
    try {
      page.setDefaultTimeout(8000);
      await page.goto(p.ui.url + '/conversation/preview');
      await page.getByLabel('Operator token').fill(token);
      await page.getByRole('button', { name: 'Preview intent' }).click();
      await page.getByText(expected, { exact: false }).waitFor();
      await page.getByRole('button', { name: 'Preview intent' }).click();
      await page.getByText(expected, { exact: false }).waitFor();
      assert.equal(p.calls.length, calls);
      assert.deepEqual(p.posts, []);
      assert.equal(await page.getByRole('link', { name: 'Open manual intake' }).count(), 1);
      console.log('PASS', expected);
    } finally {
      await page.close();
      await p.ui.close();
    }
  }
} finally {
  await browser.close();
}
