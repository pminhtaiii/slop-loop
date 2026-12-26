import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { verificationFixture } from './task-verify.fixture.ts';
import { token } from './project-library.fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await verificationFixture();
try {
  const destination = { kind: 'local', target: 'local/main' };
  Object.assign(f.host, {
    retirement: {
      released: true,
      requested: () => destination,
      receipt: async taskId => ({ taskId, commit: f.git('rev-parse', 'refs/studio/' + taskId + '/feature'), destination, status: 'confirmed', reference: 'delivery-id' }),
    },
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(120000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Add local project');
  await click('Start isolated repair');
  await page.getByText(/Isolated workspace ready/).waitFor();
  await click('Run admitted repair');
  const delivered = page.getByText(/Repair delivered · delivery-id/);
  await delivered.waitFor();
  assert.match(await delivered.textContent(), / · Unrelated baseline failure · legacy · left unchanged\./);
  console.log('Delivery summary displays the unrelated failure with readable separators.');
} finally {
  await browser.close();
  await f.close();
}
