import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { repairFixture } from './parallel-repair.fixture.ts';
import { instruction } from './investigator.fixture.ts';
import { token } from './project-library.fixture.ts';
import { change, source } from './parallel-schedule.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
async function journey(scenario) {
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(600000);
  const f = await repairFixture(scenario);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const panel = page.locator('#local-project');
  const report = () => panel.innerText();
  try {
    const before = f.state();
    await page.goto(f.url + '/conversation/thread');
    await page.fill('#token', token);
    await page.press('#token', 'Enter');
    await click('Add local project');
    await click('Start isolated repair');
    await page.getByText(/Isolated workspace ready/).waitFor();
    await page.fill('#prompt', instruction);
    await click('Run admitted repair');
    await panel.getByText(/Review the fix/).waitFor();
    await click('Approve plan');
    if (scenario === 'material') {
      await panel.getByText(/Updated diagnosis 1/).waitFor();
      assert.deepEqual(f.events, ['investigator', 'a', 'investigator']);
      assert.doesNotMatch(await report(), /executionPlan|requires|Enable the second rule/);
      await click('Reject plan');
      await panel.getByText(/Waiting for your direction/).waitFor();
      assert.deepEqual(f.events, ['investigator', 'a', 'investigator']);
    } else {
      await panel.getByText(/Approval needed/).waitFor();
      if (scenario === 'dependency') {
        assert.deepEqual(f.events, ['investigator', 'a', 'c', 'b', 'investigator', 'b', 'c', 'standards', 'spec']);
        assert.ok(f.checks.includes(change('c', change('b', change('a', source)))));
        assert.ok(f.checks.every(text => !text.includes('last(): return True')));
      } else {
        assert.deepEqual(f.events, ['investigator', 'a', 'b', 'b', 'standards', 'spec']);
        assert.ok(f.checks.includes(change('d', change('b', change('a', source)))));
      }
    }
    assert.deepEqual(f.state(), before);
    assert.doesNotMatch(await report(), /refs\/studio|priorSubmission|reconsider/);
    console.log('Unified Chat passed ' + scenario + ' with ' + f.events.join(' → '));
  } catch (error) {
    console.error(scenario, await report(), f.events);
    throw error;
  } finally {
    await page.close();
    await f.close();
  }
}
try {
  for (const scenario of ['material', 'dependency', 'combined', 'overlap']) await journey(scenario);
} finally {
  await browser.close();
}
