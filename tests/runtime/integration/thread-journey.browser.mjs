import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { journey } from './thread-journey-fixture.ts';
import { answerFixture } from './issue-answer-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const mode of ['buffered', 'permission', 'feedback', 'live', 'revision', 'changed', 'stale', 'rate', 'disconnect', 'question']) {
    const f = mode === 'question' ? await answerFixture() : await journey(mode);
    const p = await browser.newPage({ locale: 'en-US', viewport: { width: ['live', 'revision', 'question'].includes(mode) ? 390 : 1320, height: 820 } });
    p.setDefaultTimeout(15000);
    const actions = [];
    let offline = false;
    try {
      if (mode === 'buffered') {
        for (const path of ['/conversation', '/conversation/issues']) {
          const res = await p.goto(f.ui.url + path);
          assert.equal(res.status(), 200);
          assert.match(await p.title(), /Studio/i);
        }
      }
      await p.goto(f.ui.url + '/conversation/thread');
      await p.fill('#token', f.token);
      await p.press('#token', 'Enter');
      await p.fill('#prompt', f.url);
      await p.press('#prompt', 'Enter');
      const feed = p.locator('#thread');
      const button = name => feed.getByRole('button', { name, exact: true });
      const approve = () => button('Approve plan').click();
      if (mode === 'question') {
        await feed.getByText('orders.py:1–10').click();
        await feed.getByText(/total = apply_discount/).waitFor();
        assert.equal(f.stats.repair, 0);
        console.log(mode, 'passed');
        continue;
      }
      if (mode === 'live') {
        const assignments = feed.getByText('Assignments', { exact: true });
        await assignments.waitFor();
        assert.doesNotMatch(await feed.innerText(), /System|Investigator/i);
        await assignments.press('Enter');
        await feed
          .getByText(/Investigator/i)
          .first()
          .waitFor();
        await assignments.press('Enter');
        f.release.resolve();
        await feed.locator('[data-preview]').waitFor();
        f.finish.resolve();
      }
      if (mode === 'rate') {
        await feed.getByText(/rate limit reached/i).waitFor();
        assert.match(await feed.innerText(), /reproduced/i);
        assert.doesNotMatch(await feed.innerText(), /Delivered locally/);
        console.log(mode, 'passed');
        continue;
      }
      if (mode === 'permission') {
        await button('Approve action').waitFor();
        assert.equal(await button('Approve plan').count(), 0);
        assert.equal(await button('Request changes').count(), 0);
        assert.deepEqual(f.decisions, []);
        console.log(mode, 'passed');
        continue;
      }
      await button('Approve plan').waitFor();
      assert.equal(await feed.locator('[data-preview]').count(), 0);
      assert.ok((await p.innerText('#title')).replace('\u2060', '').includes(f.issue.title));
      assert.ok((await feed.innerText()).includes(f.url));
      assert.match(await feed.innerText(), /Defect reproduced/);
      await p.route('**/api/conversations/issues', async route => {
        const req = route.request();
        const choice = req.postDataJSON().action?.choice;
        if (choice && !req.headers()['x-studio-read']) {
          actions.push(choice);
          if (mode === 'disconnect' && choice === 'approve') {
            await route.fetch();
            offline = true;
            return route.abort();
          }
        }
        if (offline) return route.abort();
        if (mode === 'changed' && choice === 'resume') f.comments.push('New comment');
        return route.continue();
      });
      assert.equal(await feed.locator('.plan').first().getByText('Repair plan · v1').count(), 1);
      if (mode === 'buffered') {
        await p.fill('#prompt', 'Which checks will you run?');
        await p.press('#prompt', 'Enter');
        await feed.locator('.talk').filter({ hasText: 'Run pytest.' }).waitFor();
        await p.fill('#prompt', 'approve');
        await p.press('#prompt', 'Enter');
        await feed.getByText(/Work is still paused/).waitFor();
      }
      await button('Decline').click();
      await button('Revisit plan').click();
      assert.deepEqual(actions, []);
      if (mode === 'feedback') {
        await button('Request changes').click();
        await feed.getByRole('textbox').fill('ệ'.repeat(1500));
        assert.ok(await button('Send feedback').isDisabled());
        await feed.getByRole('textbox').fill('blocked');
        await button('Send feedback').click();
        await feed.getByText(/Feedback not accepted/).waitFor();
        assert.equal(await feed.locator('.plan [role=status]').innerText(), 'Awaiting approval');
        assert.equal(f.decisions.length, 0);
        await feed.getByRole('textbox').fill('Remove duplicate handler');
        await button('Send feedback').click();
        await feed.getByText('Revised plan · v2').waitFor();
        assert.deepEqual(actions, ['reject', 'reject', 'revise']);
        assert.equal(await feed.locator('.plan [role=status]').first().innerText(), 'Changes requested');
        assert.equal(f.decisions[1].feedback, 'Remove duplicate handler');
        assert.equal(await button('Approve plan').count(), 1);
        console.log(mode, 'passed');
        continue;
      }
      await approve();
      if (mode === 'changed' || mode === 'stale') {
        await feed
          .getByText(/Issue changed|Stale issue action/)
          .first()
          .waitFor();
        assert.ok(!f.effects.includes('resume'));
        console.log(mode, 'passed');
        continue;
      }
      if (mode === 'disconnect') {
        await button('Reconnect to check status').waitFor();
        await p.click('#new');
        await p.locator('#history button').first().click();
        assert.ok(!f.effects.includes('resume'));
        offline = false;
        await button('Reconnect to check status').click();
        await button('Continue').click();
      }
      if (mode === 'revision') {
        await feed
          .getByText(/Remove duplicate handler/)
          .first()
          .waitFor();
        assert.deepEqual(actions, ['approve', 'resume']);
        await approve();
      }
      await feed.getByText(/Delivered locally/).waitFor();
      assert.doesNotMatch(await feed.innerText(), /Awaiting input/);
      if (mode === 'buffered') {
        await p.fill('#prompt', 'Which tests passed?');
        await p.press('#prompt', 'Enter');
        await feed.locator('.talk').filter({ hasText: 'All verification checks passed' }).waitFor();
        await p.fill('#prompt', 'Where is authentication configured?');
        await p.press('#prompt', 'Enter');
        await feed.getByText(/Select the registered GitHub project/).waitFor();
      }
      await feed.getByText('Review changes', { exact: true }).press('Enter');
      await feed
        .locator('pre')
        .filter({ hasText: /discount once/ })
        .waitFor();
      assert.equal(new Set(f.decisions.map(x => x.idempotencyKey)).size, f.decisions.length);
      assert.deepEqual(actions, mode === 'revision' ? ['approve', 'resume', 'approve', 'resume'] : ['approve', 'resume']);
      assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start', ...actions.map(x => (x === 'approve' ? 'decision' : x))]);
      assert.ok(f.calls.every(x => ['get', 'get_comments'].includes(x)));
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } catch (e) {
      console.log(mode, await p.innerText('#thread'), actions, f.effects);
      throw e;
    } finally {
      await p.close();
      await f.close();
    }
    console.log(mode, 'passed');
  }
} finally {
  await browser.close();
}
