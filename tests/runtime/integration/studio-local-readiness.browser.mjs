import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readinessFixture } from './studio-local-readiness.fixture.ts';
import { token } from './studio-local-projects.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const f = await readinessFixture();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  await page.goto(f.ui.url);
  if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
  await page.fill('#conv-token-input', token);
  await Promise.all([page.waitForResponse('**/api/conversations/targets'), page.click('#conv-btn-token')]);
  await page.selectOption('#python-target', { label: 'Payments' });
  const check = page.getByRole('button', { name: 'Check readiness' });
  assert.equal(await check.count(), 1);
  async function expectHold(reason) {
    await check.click();
    await page.getByText(reason).waitFor({ timeout: 60000 });
    assert.equal(f.starts.length, 0);
    assert.equal(await page.locator('#conv-submit-btn').isEnabled(), true);
  }
  await page.fill('#conv-prompt-input', 'Where is payment validated?');
  await expectHold(/No supported check/u);
  f.write('README.md', 'pytest');
  f.control.gate = 'docker';
  await expectHold(/Docker is unavailable/u);
  f.control.gate = 'approved';
  f.required.push('.env');
  await expectHold(/Provide a safe substitute/u);
  f.required.length = 0;
  f.write('README.md', 'pytest\npython -m unittest discover');
  await expectHold(/Choose one check/u);
  await page.getByRole('button', { name: 'Use unittest' }).click();
  await page.getByText(/unittest baseline passed/u).waitFor({ timeout: 60000 });
  assert.equal(f.starts[0].recipe, 'unittest');
  assert.doesNotMatch(await page.locator('main').innerText(), /MARKER_SECRET|\.env/u);
  console.log('Missing checks, Docker, safe substitute and conflicts preserved questions. Scoped choice started one approved check.');
  f.control.gate = 'docker';
  f.write('README.md', 'pytest');
  await check.click();
  await page.getByText(/Docker is unavailable/u).waitFor({ timeout: 60000 });
  await page.click('#conv-submit-btn');
  await Promise.race([f.question, new Promise((_, reject) => setTimeout(() => reject(Error('No question dispatch')), 60000).unref())]);
  assert.equal(f.starts.length, 1);
  assert.ok(f.calls.length > 0);
  console.log('Questions still dispatch after Docker becomes unavailable.');
} finally {
  await browser.close();
  await f.close();
}
