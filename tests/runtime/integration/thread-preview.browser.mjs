import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { previewFixture } from './thread-preview-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const scenario of ['live', 'reconnect', 'cancel', 'buffered', 'timeout', '429', 'missing']) {
    const mode = ['reconnect', 'cancel'].includes(scenario) ? 'live' : scenario;
    const f = await previewFixture(mode);
    const p = await browser.newPage({ locale: 'en-US', viewport: !['live', 'reconnect'].includes(scenario) ? { width: 390, height: 820 } : { width: 1280, height: 850 } });
    const cursors = [];
    const thread = p.locator('#thread');
    const see = async text => thread.getByText(text).first().waitFor({ timeout: 10000 });
    try {
      p.on('request', r => {
        if (r.url().includes('/api/activity/')) cursors.push(r.headers()['last-event-id']);
      });
      await p.goto(f.ui.url + '/conversation/thread');
      await p.fill('#token', token);
      await p.press('#token', 'Enter');
      await p.fill('#prompt', positive);
      const events = p.waitForResponse(r => r.url().includes('/api/activity/'));
      await p.press('#prompt', 'Enter');
      const response = await events;
      assert.ok(response.request().headers()['x-studio-preview']);

      await see('Reading file…');
      f.release.resolve();
      if (mode === 'live') {
        await see('I will inspect');
        const draft = await thread.innerText();
        assert.match(draft, /Draft · I will inspect/);
        assert.equal(draft.match(/Draft/g)?.length, 1);
        assert.doesNotMatch(draft, /Investigator|System/);
        const assignments = thread.getByText('Assignments', { exact: true });
        await assignments.press('Enter');
        await see(/Assigned to Investigator/);
        await assignments.press('Enter');
        assert.equal(f.metrics.settles, 0);

        if (scenario === 'reconnect') {
          await p.click('#new');
          const replay = p.waitForResponse(r => r.url() === response.url());
          await p.locator('#history button').first().click();
          const next = await replay;
          assert.notEqual(next.request().headers()['x-studio-preview'], response.request().headers()['x-studio-preview']);
          assert.ok(Number(cursors.at(-1)) > 0);
          assert.doesNotMatch(await thread.innerText(), /Draft|I will inspect/);
        } else if (scenario === 'cancel') {
          await thread.page().getByRole('button', { name: 'Stop repair' }).click();
          await see(/Waiting for confirmation/);
          assert.doesNotMatch(await thread.innerText(), /Draft/);
          f.confirmation.resolve('stopped');
          await see(/Host confirmed stop/);
        }
      }
      f.finish.resolve();
      await see('Ended without completion');
      const text = await thread.innerText();
      if (mode === 'live' || mode === 'buffered') assert.equal(text.match(/I will inspect the failure./g)?.length, 1);
      else assert.match(text, /Specialist turn interrupted/);
      assert.deepEqual(f.effects, ['/api/experiments']);
      assert.deepEqual(f.stopped, scenario === 'cancel' ? ['task1'] : []);
      assert.doesNotMatch(text, /Draft|private-|controlled-test-key|Investigator|System/);
      assert.deepEqual(f.metrics, { calls: 1, settles: 1 });
      console.log('PASS Chrome specialist turn', scenario);
    } catch (e) {
      console.error(await thread.innerText(), f.metrics);
      throw e;
    } finally {
      await p.close();
      await f.close();
    }
  }
} finally {
  await browser.close();
}
