import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { verificationFixture } from './task-verify.fixture.ts';
import { token } from './project-library.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await verificationFixture();
try {
  const admit = f.host.admit;
  const destination = { kind: 'local', target: 'repo/main' };
  Object.assign(f.host, {
    admit: async () => undefined,
    retirement: {
      released: true,
      requested: () => destination,
      receipt: async taskId => ({ taskId, commit: f.git('rev-parse', 'refs/studio/' + taskId + '/feature'), destination, status: 'confirmed', reference: 'receipt-123' }),
    },
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  const button = name => page.getByRole('button', { name, exact: true });
  async function open() {
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await button('Add local project').click();
  }
  async function summary() {
    const delivered = page.getByText(/Repair delivered · receipt-123/);
    await delivered.waitFor();
    assert.match(await delivered.textContent(), /2 passed · 1 failed.*[Uu]nrelated baseline failure.*legacy.*left unchanged/);
  }
  await open();
  await button('Start isolated repair').click();
  await page.getByText(/Isolated workspace ready/).waitFor();
  await button('Run admitted repair').click();
  await page.getByText(/Repair unavailable/).waitFor();
  Object.assign(f.host, { admit });
  await button('Run admitted repair').click();
  await summary();
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
  await open();
  await summary();
  console.log('Retry succeeded. Delivery and reload retain the unrelated baseline failure and its disposition.');
} finally {
  await browser.close();
  await f.close();
}
