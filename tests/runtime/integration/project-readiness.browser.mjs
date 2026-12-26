import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { token } from './project-library.fixture.ts';
import { readinessFixture } from './project-readiness.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await readinessFixture();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(10000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Add local project').click();
  const original = f.state();
  async function check(message) {
    await button('Check repair readiness').click();
    await page.getByText(message).first().waitFor();
    assert.equal(await page.locator('#conv-prompt-input').isEnabled(), true);
  }
  f.doc('pytest && touch sentinel');
  await check(/No supported check/);
  f.doc('pytest');
  f.control.admission = 'docker';
  await check(/Docker unavailable/);
  f.control.admission = 'input';
  await check(/safe substitute/);
  f.control.admission = 'admitted';
  f.doc('pytest\npython -m unittest discover');
  await check(/Choose one check/);
  assert.deepEqual(f.runs, []);
  await button('Use pytest').click();
  await page.getByText(/pytest passed .*3 tests/).waitFor();
  assert.equal(f.runs[0].recipe, 'pytest');
  assert.deepEqual(f.state(), original);
  f.save('limit = 12');
  await page.fill('#conv-prompt-input', 'Which limit?');
  await page.click('#conv-submit-btn');
  await page.getByText('limit = 12', { exact: true }).first().waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /EXCLUDED_CANARY|studio-library-/);
  console.log('Readiness blockers, scoped choice, isolated baseline and current question passed.');
} finally {
  await browser.close();
  await f.close();
}
