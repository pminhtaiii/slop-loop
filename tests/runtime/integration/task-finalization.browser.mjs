import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { verificationFixture } from './task-verify.fixture.ts';
import { token } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const risk of ['ordinary', 'sensitive']) {
    const f = await verificationFixture(risk === 'ordinary' ? undefined : 'login(user)');
    const page = await browser.newPage();
    page.setDefaultTimeout(90000);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const open = async () => {
      await page.goto(f.url);
      if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
      await click('Add local project');
    };
    try {
      await open();
      const setup = page.waitForResponse(r => r.url().endsWith('/projects/task'));
      await click('Start isolated repair');
      const {
        result: { taskId },
      } = await (await setup).json();
      const ref = 'refs/studio/' + taskId + '/feature';
      const lock = join(f.root, '.git', ref + '.lock');
      if (risk === 'ordinary') writeFileSync(lock, '');
      await click('Run admitted repair');
      if (risk === 'ordinary') {
        await page.getByText(/Repair paused/).waitFor();
        unlinkSync(lock);
      } else {
        await click('Reject verified commit');
        await page.getByText(/Commit rejected/).waitFor();
        unlinkSync(join(f.directory, 'tasks', taskId, 'decision.json'));
      }
      await open();
      const action = page.getByRole('button', { name: risk === 'ordinary' ? 'Finish verified commit' : 'Confirm rejection', exact: true });
      await action.waitFor();
      assert.equal(f.git('for-each-ref', ref), '');
      assert.equal(await page.getByRole('button', { name: 'Approve verified commit' }).count(), 0);
      await action.click();
      await page.getByText(risk === 'ordinary' ? /Verified repair committed/ : /Commit rejected/).waitFor();
      assert.equal(Boolean(f.git('for-each-ref', ref)), risk === 'ordinary');
      assert.deepEqual(f.events, ['reproduce', 'repair', 'candidate', 'compare']);
      console.log(risk, 'completed explicitly without replay');
    } finally {
      await page.close();
      await f.close();
    }
  }
} finally {
  await browser.close();
}
