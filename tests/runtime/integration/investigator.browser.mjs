import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { investigatorFixture, instruction, proposal } from './investigator.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
async function journey(choice, answer = proposal) {
  const f = await investigatorFixture(answer);
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(180000);
  try {
    const before = f.state();
    await page.goto(f.url + '/conversation/thread');
    await page.fill('#token', token);
    await page.press('#token', 'Enter');
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await click('Add local project');
    await click('Start isolated repair');
    await page.getByText(/Isolated workspace ready/).waitFor();
    await page.fill('#prompt', instruction);
    await click('Run admitted repair');
    const panel = page.locator('#local-project');
    if (choice === null) {
      await panel.getByText(/could not be verified/).waitFor();
      assert.equal(await panel.getByRole('button', { name: 'Approve plan' }).count(), 0);
    } else {
      await panel.getByText(/Review the fix/).waitFor();
      const text = await panel.innerText();
      for (const part of ['pytest', 'test_main.py', 'last day', 'inclusive comparison', 'main.py']) assert.ok(text.includes(part), text);
      assert.doesNotMatch(text, /executionPlan|discount-private|CONTROL_KEY|excluded/);
      assert.deepEqual(f.events, ['reproduce', 'investigator']);
      await click(choice);
      if (choice === 'Approve plan') {
        await panel.getByText(/Approval needed/).waitFor();
        assert.match(await panel.innerText(), /Standards · Passed.*Spec · Passed/);
      } else await panel.getByText(/Waiting for your direction/).waitFor();
    }
    assert.deepEqual(f.events, choice === 'Approve plan' ? ['reproduce', 'investigator', 'coder', 'candidate', 'standards', 'spec'] : ['reproduce', 'investigator']);
    assert.deepEqual(f.state(), before);
    console.log('Unified Chat passed', choice ?? 'invalid graph');
  } finally {
    await page.close();
    await f.close();
  }
}
try {
  await journey('Approve plan');
  await journey('Reject plan');
  await journey('Ask for clarification');
  await journey(null, { ...proposal, executionPlan: [] });
} finally {
  await browser.close();
}
