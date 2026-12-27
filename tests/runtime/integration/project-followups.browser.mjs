import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { checksFixture } from './project-checks.fixture.ts';
import { token } from './project-library.fixture.ts';

const fixture = await checksFixture();
try {
  const root = join(fixture.base, 'Shallow');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  execFileSync('git', ['clone', '-q', '--depth=1', pathToFileURL(fixture.root).href, root], { windowsHide: true });
  fixture.picks.push(root);
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.goto(fixture.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Add local project').click();
    const report = page.locator('#project-checks-report');
    await button('Discover checks').click();
    await report.filter({ hasText: /No supported check/ }).waitFor();
    mkdirSync(join(root, 'tests'));
    writeFileSync(join(root, 'tests', 'payments_test.py'), 'raise AssertionError');
    writeFileSync(join(root, 'test_store.py'), 'raise AssertionError');
    await button('Discover checks').click();
    await report.filter({ hasText: /unvalidated/ }).waitFor();
    const text = await report.innerText();
    assert.match(text, /Preferred check: pytest/);
    assert.match(text, /test_store\.py/);
    assert.match(text, /tests\/payments_test\.py/);
    await button('Start isolated repair').click();
    await page
      .getByText(/shallow/i)
      .filter({ hasText: /history/i })
      .first()
      .waitFor();
    assert.equal(git('rev-parse', '--is-shallow-repository'), 'true');
    assert.equal(git('for-each-ref', 'refs/studio'), '');
    assert.equal(await page.locator('#conv-prompt-input').isEnabled(), true);
    assert.deepEqual(fixture.requests, []);
    console.log('Chrome showed missing checks, both pytest sources and the shallow history limitation without setup or dispatch.');
  } finally {
    await browser.close();
  }
} finally {
  await fixture.close();
}
