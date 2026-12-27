import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { pipelineFixture } from './task-pipeline.fixture.ts';
import { token } from './project-library.fixture.ts';

const f = await pipelineFixture('interrupted');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const before = f.state();
  async function openProject() {
    const page = await browser.newPage();
    page.setDefaultTimeout(120000);
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page.getByRole('button', { name: 'Add local project' }).click();
    return page;
  }
  const first = await openProject();
  await first.getByRole('button', { name: 'Start isolated repair' }).click();
  await first.getByText(/Isolated workspace ready/).waitFor();
  await first.fill('#conv-prompt-input', 'Repair captured line');
  await first.getByRole('button', { name: 'Run admitted repair' }).click();
  await first.getByText(/Repair paused/).waitFor();
  await first.close();
  await f.restart();
  const page = await openProject();
  await page.getByText(/Recovered.*checks/).waitFor();
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
  await page.getByRole('button', { name: 'Resume saved repair' }).click();
  await page.getByText('Approval needed for this commit.').waitFor();
  await page.getByText('1 passed · 0 failed').waitFor();
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
  assert.deepEqual(f.state(), before);
  console.log('Studio resumed checks once and stopped at approval with the developer checkout intact.');
} finally {
  await browser.close();
  await f.close();
}
