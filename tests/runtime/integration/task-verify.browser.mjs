import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { verificationFixture } from './task-verify.fixture.ts';
import { token } from './project-library.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await verificationFixture('return account.is_admin');
const primary = f.verification.check;
const gate = Promise.withResolvers();
f.policy.checks.push({ ...f.policy.checks[0], selection: 'lint' });
f.verification.check = async request => {
  if (request.recipe.selection === 'lint') {
    await gate.promise;
    return { identity: request.identity, recipe: request.recipe, passed: ['lint'], failed: [], stable: true };
  }
  return primary(request);
};
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(45000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Add local project');
  await click('Start isolated repair');
  await page.getByText(/Isolated workspace ready/).waitFor();
  await page.getByText(/mirror push/).waitFor();
  assert.equal(await page.locator('#task-verification').count(), 1);
  await click('Run admitted repair');
  await page.getByText(/Unrelated baseline failure.*legacy/).waitFor();
  gate.resolve();
  await page.getByText(/3 passed.*1 failed/).waitFor();
  const text = await page.locator('body').innerText();
  assert.match(text, /modified main.py/);
  assert.match(text, /Studio verified repair/);
  assert.match(text, /legacy/);
  await click('Approve verified commit');
  await page.getByText(/Verified repair committed/).waitFor();
  assert.match(await page.locator('body').innerText(), /Unrelated baseline failure.*legacy/);
  assert.equal(
    f
      .git('for-each-ref', 'refs/studio', '--format=%(refname)')
      .split('\n')
      .filter(name => name.endsWith('/feature')).length,
    1,
  );
  console.log('Studio displayed a proven unrelated failure before mandatory checks completed, then preserved it through explicit approval.');
} finally {
  gate.resolve();
  await browser.close();
  await f.close();
}
