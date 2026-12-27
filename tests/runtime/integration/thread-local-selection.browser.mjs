import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { pipelineFixture } from './task-pipeline.fixture.ts';
import { token } from './project-library.fixture.ts';

const f = await pipelineFixture();
try {
  const resolve = f.repairOwners.resolve.bind(f.repairOwners);
  f.repairOwners.resolve = identity => {
    const owner = resolve(identity);
    if (owner) delete owner.resumeChecks;
    return owner;
  };
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    page.setDefaultTimeout(120000);
    await page.goto(f.url + '/conversation/thread');
    await page.fill('#token', token);
    await page.press('#token', 'Enter');
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Add local project').click();
    const start = button('Start isolated repair');
    const run = button('Run admitted repair');
    const saved = page.getByLabel('Saved repairs');
    const prompt = page.locator('#prompt');
    await start.click();
    await run.waitFor();
    const first = await saved.inputValue();
    await saved.selectOption('');
    await start.click();
    await run.waitFor();
    const second = await saved.inputValue();
    assert.notEqual(first, second);
    await prompt.fill('For the second repair only');
    await saved.selectOption(first);
    await page.waitForFunction(() => document.querySelector('#local-project button:enabled'));
    assert.equal(await prompt.inputValue(), '');
    await run.click();
    assert.deepEqual(f.calls, []);
    await prompt.fill('Repair captured line');
    await run.click();
    const approval = page.locator('#local-project').filter({ hasText: /Approval needed.*1 passed.*0 failed/ });
    await approval.waitFor();
    const calls = [...f.calls];
    await saved.selectOption(second);
    await run.waitFor();
    await saved.selectOption(first);
    await approval.waitFor();
    assert.equal(await button('Resume saved repair').count(), 0);
    assert.deepEqual(f.calls, calls);
    console.log('Task switch cleared the instruction. Pending approval remained visible without a resume capability.');
  } finally {
    await browser.close();
  }
} finally {
  await f.close();
}
