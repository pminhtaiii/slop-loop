import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { activityFixture } from './thread-activity-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
async function journey(options, check) {
  const f = await activityFixture(options);
  const p = await browser.newPage({ locale: 'en-US', viewport: options.early ? { width: 390, height: 820 } : { width: 1280, height: 850 } });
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
    assert.equal(response.status(), 200);
    await see('Reading file…');
    assert.doesNotMatch(await thread.innerText(), /System|Investigator|Assigned to/);
    const assignments = thread.getByText('Assignments', { exact: true });
    await assignments.press('Enter');
    await see(/Assigned to Investigator/);
    assert.match(await thread.innerText(), /Investigator.*Investigate the reported bug/);
    assert.doesNotMatch(await thread.innerText(), /Coder|Reviewer/);
    await assignments.press('Enter');
    await check({ f, p, thread, see, cursors, response });
    assert.deepEqual(f.effects, ['/api/experiments']);
  } catch (error) {
    console.error(await thread.innerText());
    throw error;
  } finally {
    await p.close();
    await f.close();
  }
}
try {
  await journey({ stop: true }, async ({ f, p, thread, see, cursors, response }) => {
    assert.equal(await thread.locator('details').first().getAttribute('open'), null);
    await p.click('#new');
    f.release.resolve();
    const replay = p.waitForRequest(r => r.url() === response.url());
    await p.locator('#history button').first().click();
    await replay;
    await thread.getByText('Assignments', { exact: true }).press('Enter');
    await see(/Address the review findings/);
    assert.ok(Number(cursors.at(-1)) > 0);
    const text = await thread.innerText();
    assert.match(text, /Coder.*Prepare the patch[\s\S]*Reviewer.*Review the verified patch[\s\S]*Coder.*Address the review findings/);
    assert.equal(text.match(/Assigned to Investigator/g).length, 1);
    for (const row of await thread.locator('.trace summary').all()) await row.click();
    assert.match(
      await thread
        .locator('.trace ol')
        .allInnerTexts()
        .then(rows => rows.join(' ')),
      /Reading file.*\d+ ms[\s\S]*Applying patch.*\d+ ms/,
    );
    assert.deepEqual(f.stopped, []);
    await thread.page().getByRole('button', { name: 'Stop repair' }).click();
    await see(/Waiting for confirmation/);
    f.confirmation.resolve('stopped');
    await see(/Host confirmed stop/);
    assert.deepEqual(f.stopped, ['task1']);
    console.log('PASS Chrome desktop: authenticated early assignments, switch + cursor replay, revision, ordered tools, confirmed stop.');
  });
  await journey({ early: true, custom: true }, async ({ f, thread, see }) => {
    await see(/cannot stop/);
    f.release.resolve();
    await see(/Tool failed: Running check/);
    await see(/Ended without completion/);
    assert.doesNotMatch(await thread.innerText(), /Reviewer|Coder/);
    assert.equal(await thread.locator('details[open]').count(), 0);
    await thread.getByText('Assignments', { exact: true }).press('Enter');
    assert.doesNotMatch(await thread.innerText(), /Reviewer|Coder/);
    console.log('PASS Chrome mobile: unsupported stop, visible failure, no speculative Reviewer.');
  });
  for (const outcome of ['completed', 'unknown']) {
    await journey({ stop: true, hold: true }, async ({ f, thread, see }) => {
      await thread.page().getByRole('button', { name: 'Stop repair' }).click();
      await see(/Waiting for confirmation/);
      f.release.resolve();
      f.finish.resolve();
      await see(/Awaiting input/);
      f.confirmation.resolve(outcome);
      await see(outcome === 'completed' ? /Work completed before/ : /Stop unconfirmed/);
      assert.deepEqual(f.stopped, ['task1']);
      console.log('PASS Chrome: retained visible hold and stop race result', outcome);
    });
  }
  await journey({ stop: true }, async ({ f, p, thread, see, response }) => {
    await p.click('#new');
    const url = response.url();
    const id = url.split('/').pop();
    let nth = 0;
    await p.route(url, async route => {
      const cursor = Number(route.request().headers()['last-event-id']);
      nth++;
      if (nth === 2) return route.fulfill({ status: 410, body: '' });
      const frame = seq => 'id: ' + seq + '\ndata: ' + JSON.stringify({ activityId: id, sequence: seq, kind: 'waiting', summary: 'PHANTOM' }) + '\n\n';
      await route.fulfill({ contentType: 'text/event-stream', body: frame(cursor) + frame(cursor + 2) });
    });
    await p.locator('#history button').first().click();
    await see(/Partial history.*Reconnecting/);
    await see(/Outcome unknown/);
    assert.equal(nth, 2);
    assert.doesNotMatch(await thread.innerText(), /PHANTOM/);
    assert.deepEqual(f.stopped, []);
    console.log('PASS Chrome: withheld duplicates and out-of-order frames, partial replay, expiry, no start or cancellation.');
  });
} finally {
  await browser.close();
}
