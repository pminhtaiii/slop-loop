import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { projectFixture, token } from './project-library.fixture.ts';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const f = await projectFixture();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  f.picks.push(f.root);
  mkdirSync(join(f.root, '.github/workflows'), { recursive: true });
  writeFileSync(join(f.root, '.github/workflows/test.yml'), 'jobs:\n  test:\n    steps:\n    - run: pytest');
  writeFileSync(join(f.root, 'README.md'), 'Authorization: Basic EXCLUDED_CANARY\npytest');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Add local project');
  await click('Discover checks');
  const report = page.locator('#project-checks-report');
  await report.filter({ hasText: /pytest.*test.yml/i }).waitFor();
  assert.doesNotMatch(await report.innerText(), /README.md|EXCLUDED_CANARY/);
  await page.fill('#conv-prompt-input', 'Which limit?');
  await page.click('#conv-submit-btn');
  await page.getByText('limit = 7', { exact: true }).first().waitFor();
  assert.match(f.requests.join(''), /payments.py/);
  assert.doesNotMatch(f.requests.join(''), /EXCLUDED_CANARY/);
  console.log('Studio shows indentless CI provenance and excludes credential-bearing documentation from discovery and questions.');
} finally {
  await browser.close();
  await f.close();
}
