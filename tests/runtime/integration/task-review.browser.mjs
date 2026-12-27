import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { reviewFixture, multiCheckpoint } from './task-review.fixture.ts';
import { token } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
async function run(f, check) {
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(240000);
    const before = f.state();
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page.getByRole('button', { name: 'Add local project' }).click();
    await page.getByRole('button', { name: 'Start isolated repair' }).click();
    await page.getByText(/Isolated workspace ready/).waitFor();
    await page.fill('#conv-prompt-input', 'Repair captured line');
    await page.getByRole('button', { name: 'Run admitted repair' }).click();
    await check(page.locator('#task-verification'), f.reviews, page);
    assert.deepEqual(f.state(), before);
    await page.close();
  } finally {
    await f.close();
  }
}
try {
  await run(await reviewFixture('blocked'), async (panel, reviews) => {
    await panel.getByText('Standards · Blocked').waitFor();
    await panel.getByText('Spec · Blocked').waitFor();
    assert.match(await panel.innerText(), /API removes/);
    assert.match(await panel.innerText(), /Missed requirement/);
    assert.equal(await panel.getByRole('button').count(), 0);
    assert.deepEqual(
      reviews.map(r => r.role),
      ['standards', 'spec'],
    );
    console.log('Studio showed both independent blockers and no approval controls.');
  });
  await run(await multiCheckpoint(), async (panel, reviews) => {
    await panel.getByText('Standards · Passed').waitFor();
    await panel.getByText('Spec · Passed').waitFor();
    assert.equal(reviews.length, 2);
    for (const { diff, source } of reviews) {
      assert.match(diff, /-captured\n\+fixed/);
      assert.match(diff, /b\/after.py/);
      assert.match(diff, /a\/before.py/);
      assert.doesNotMatch(diff, /temporary|staged/);
      assert.match(source, /test_caller.py/);
      assert.match(source, /review\/history.json/);
      assert.doesNotMatch(source, /excluded/);
    }
    console.log('Studio showed two current passes for the isolated change across checkpoints. Both roles received bounded test and task history evidence.');
  });
  await run(await reviewFixture('missing'), async (panel, reviews, page) => {
    await page.getByText(/Repair paused/).waitFor();
    assert.equal(reviews.length, 0);
    assert.equal(await panel.getByRole('button').count(), 0);
    console.log('Studio paused on missing review admission before model dispatch.');
  });
  console.log('Developer files, index and HEAD unchanged in each case.');
} finally {
  await browser.close();
}
