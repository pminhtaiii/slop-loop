import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { journey } from './thread-journey-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const mode of ['incomplete', 'wrong-digest', 'missing-checks', 'during-admission', 'foreign-first']) {
    const f = await journey(mode);
    const p = await browser.newPage({ locale: 'en-US', viewport: { width: mode === 'foreign-first' ? 390 : 1280, height: 820 } });
    p.setDefaultTimeout(15000);
    try {
      await p.goto(f.ui.url + '/conversation/thread');
      await p.fill('#token', f.token);
      await p.press('#token', 'Enter');
      await p.fill('#prompt', f.url);
      const state = p.waitForResponse(r => r.request().headers()['x-studio-read'] === '1');
      await p.press('#prompt', 'Enter');
      const feed = p.locator('#thread');
      const approve = feed.getByRole('button', { name: 'Approve and continue' });
      const response = await state;
      if (mode === 'during-admission') {
        await feed.getByText(/Issue changed/).waitFor();
        assert.deepEqual(f.effects, ['classify', 'assess', 'admit']);
      } else if (mode === 'foreign-first') {
        await approve.waitFor();
        const text = await feed.innerText();
        assert.match(text, /Duplicate discount/);
        assert.match(text, /orders\.py/);
        assert.match(text, /pytest/);
        const inspection = feed.getByText(/Two 500-cent items with SAVE10 should cost 900 cents/);
        assert.equal(await inspection.isVisible(), false);
        await feed.getByText('View evidence', { exact: true }).click();
        await inspection.waitFor();
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        const plan = await response.json();
        const action = plan.result.actions.find(x => x.action.choice === 'approve').action;
        const request = response.request();
        const headers = { 'x-operator-token': f.token, 'x-studio-thread': '1', 'x-studio-selection': request.headers()['x-studio-selection'], 'content-type': 'application/json' };
        const forged = await p.request.post(response.url(), {
          headers: { ...headers, 'x-studio-action': 'forged' },
          data: { ...request.postDataJSON(), action: { ...action, token: 'unauthorized' } },
        });
        assert.equal(forged.status(), 409);
        const recovered = await p.request.post(response.url(), {
          headers: { ...headers, 'x-studio-action': request.headers()['x-studio-action'], 'x-studio-read': '1' },
          data: request.postDataJSON(),
        });
        assert.deepEqual(await recovered.json(), plan);
        const replay = await p.request.get(f.ui.url + '/api/activity/' + plan.activityId, { headers });
        assert.doesNotMatch(await replay.text(), /foreign-/);
        await approve.click();
        await feed.getByText(/Delivered locally/).waitFor();
        assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start', 'decision', 'resume']);
      } else {
        await feed.getByText(/Outcome unknown/).waitFor();
        assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
      }
      assert.equal(await approve.count(), 0);
      console.log(mode, 'passed');
    } finally {
      await p.close();
      await f.close();
    }
  }
} finally {
  await browser.close();
}
