import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { instruction } from './investigator.fixture.ts';
import { isolationFixture } from './parallel-isolation.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
async function journey(enabled) {
  const granted = [];
  const f = await isolationFixture(true, enabled, owner => ({
    ...owner,
    assignment: { permitted: () => enabled, initial: () => [], permitExtension: paths => paths.length === 1 && paths[0] === 'main.py' },
    async admit(request, approved) {
      const plan = await owner.admit(request, approved);
      if (!plan || !approved) return plan;
      return {
        ...plan,
        async takeOwnership(lease) {
          const reason = 'Fix the boundary';
          granted.push(await lease.extend(lease.revision, ['added.py'], reason), await lease.extend(lease.revision, ['main.py'], reason));
        },
      };
    },
  }));
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(180000);
  try {
    const before = f.state();
    await page.goto(f.url + '/conversation/thread');
    await page.fill('#token', token);
    await page.press('#token', 'Enter');
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await click('Add local project');
    await page.fill('#prompt', instruction);
    await click('Start isolated repair');
    await click('Include my current work');
    await click('Create integration branch');
    await page.getByText(/Isolated workspace ready/).waitFor();
    await click('Run admitted repair');
    const panel = page.locator('#local-project');
    await panel.getByText(/Review the fix/).waitFor();
    assert.equal(f.worktrees().length, 2);
    await click('Approve plan');
    await panel.getByText(/Approval needed/).waitFor();
    assert.deepEqual(granted, enabled ? [false, true] : []);
    assert.equal(f.worktrees().length, enabled ? 3 : 2);
    const refs = f
      .git('for-each-ref', '--format=%(refname)', 'refs/studio/')
      .split('\n')
      .filter(r => r.includes('/assignment-'));
    assert.equal(refs.length, enabled ? 1 : 0);
    assert.doesNotMatch(await panel.innerText(), /assignment-|studio-capture-|discount-private/);
    assert.deepEqual(f.state(), before);
    console.log('Unified Chat passed', enabled ? 'isolated assignment' : 'existing single coder');
  } finally {
    await page.close();
    await f.close();
  }
}
try {
  await journey(true);
  await journey(false);
} finally {
  await browser.close();
}
