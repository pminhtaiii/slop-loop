import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { activityFixture } from './thread-activity-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });

// Keep Studio and intake real. Only the activity feed is scripted, over a held HTTP connection.
async function journey(locale, width, check) {
  const fixture = await activityFixture({ stop: true });
  const page = await browser.newPage({ locale, viewport: { width, height: width === 390 ? 820 : 840 } });
  page.setDefaultTimeout(10000);
  const cursors = [];
  let socket,
    activityId,
    nonce,
    sequence = 0;
  const stream = createServer((req, res) => {
    socket = res;
    nonce = req.headers['x-studio-preview'];
    activityId = req.url.split('/').pop();
    cursors.push(Number(req.headers['last-event-id'] || 0));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
  });
  stream.listen(0, '127.0.0.1');
  await once(stream, 'listening');
  const thread = page.locator('#thread');
  const see = text => thread.getByText(text, { exact: true }).first().waitFor();
  function emit(stage, summary, details = {}, kind = 'progress', index = ++sequence) {
    const event = { activityId, sequence: index, kind, stage, summary, details: { experimentId: 'task1', ...details } };
    socket.write('data: ' + JSON.stringify(event) + '\n\n');
  }
  function preview() {
    const runId = 'run1';
    emit('confirmed_transition', 'Assigned to Investigator · Investigate the reported bug.', {
      runId,
      role: 'runtime',
      eventId: 'run1:assign:1:investigator',
      confirmedOutcome: true,
      transition: 'assignment_start',
      turn: 0,
    });
    const turn = { runId, eventId: 'run1:preview:1:1:investigator', role: 'investigator', turn: 1, assignment: 1 };
    emit('specialist_turn', 'Specialist turn started.', turn);
    const bound = { nonce, activityId, cursor: sequence, experimentId: 'task1', runId };
    socket.write('event: repair-run\ndata: ' + JSON.stringify(bound) + '\n\n');
    socket.write('event: preview\ndata: ' + JSON.stringify({ ...bound, ...turn, kind: 'specialist', revision: 1, text: 'I will inspect' }) + '\n\n');
  }
  const say = text => emit('commentary', text, { speaker: 'Investigator' });
  function tool(invocation, operation, phase, time) {
    emit('tool', 'Repository activity', { invocation, operation, phase, at: 1790000000000 + time, role: 'runtime' });
  }
  try {
    await page.route('**/api/activity/*', route => {
      const url = new URL(route.request().url());
      url.port = String(stream.address().port);
      return route.continue({ url: url.href });
    });
    await page.goto(fixture.ui.url + '/conversation/thread');
    await page.fill('#token', token);
    await page.press('#token', 'Enter');
    await page.fill('#prompt', positive);
    const connected = once(stream, 'request', { signal: AbortSignal.timeout(30000) });
    await page.press('#prompt', 'Enter');
    await connected;
    emit('experiment_started', 'Experiment started.');
    await check({ page, fixture, thread, see, emit, say, tool, preview, cursors, stream, close: () => socket.end() });
    assert.deepEqual(fixture.effects, ['/api/experiments']);
  } catch (error) {
    console.error(error, await thread.innerText(), cursors);
    throw error;
  } finally {
    await page.close();
    stream.closeAllConnections();
    stream.close();
    await fixture.close();
  }
}

async function bothWidths(locale, check) {
  for (const width of [1280, 390]) {
    await journey(locale, width, check);
    console.log('PASS timeline', locale, width);
  }
}

try {
  await journey('en-US', 1280, async ({ page, thread, say, tool, fixture, see, close, stream, emit }) => {
    for (let index = 0; index < 35; index++) say('Update ' + index);
    tool(1, 'read-file', 'start', 1);
    const label = thread.getByText('Reading file…', { exact: true });
    await label.waitFor();
    const motion = () =>
      label.evaluate(node => {
        const animation = node.getAnimations()[0];
        if (!animation) return null;
        const { duration, iterations } = animation.effect.getTiming();
        const positions = animation.effect.getKeyframes().map(frame => frame.backgroundPositionX);
        return [duration, iterations, positions, getComputedStyle(node, '::before').content];
      });
    await page.waitForFunction(() => {
      const feed = document.getElementById('feed');
      return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 2;
    });
    const box = await label.boundingBox();
    assert.deepEqual(await motion(), [2100, Infinity, ['100%', '0%'], 'none']);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await motion(), null);
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
    assert.equal(await motion(), null);
    await page.emulateMedia({ forcedColors: 'none' });
    assert.deepEqual(await label.boundingBox(), box);
    const feed = page.locator('#feed');
    await feed.hover();
    await page.mouse.wheel(0, -3000);
    const latest = page.getByRole('button', { name: /Latest/ });
    await latest.waitFor();
    await page.waitForFunction(() => document.getElementById('feed').scrollTop === 0);
    say('More progress.');
    await thread.getByText(/More progress/).waitFor();
    assert.equal(await feed.evaluate(node => node.scrollTop), 0);
    await latest.click();
    await latest.waitFor({ state: 'hidden' });
    assert.ok(await label.evaluate(node => node.getBoundingClientRect().bottom < innerHeight));
    const reconnect = once(stream, 'request', { signal: AbortSignal.timeout(30000) });
    close();
    await reconnect;
    assert.ok(await label.isHidden());
    emit('workspace_ready', 'Confirmed by the repair host.');
    await label.waitFor();
    await page.getByRole('button', { name: 'Stop repair' }).click();
    await thread.getByText(/Waiting for confirmation/).waitFor();
    fixture.confirmation.resolve('stopped');
    await thread.getByText(/Host confirmed stop/).waitFor();
    assert.ok(await label.isHidden());
    await see('Activity');
    console.log('PASS stationary shimmer, fallback modes, manual scroll, Latest, disconnect and confirmed stop');
  });
  await bothWidths('en-US', async ({ page, thread, see, say, tool, emit, preview }) => {
    say('Compare the inputs.');
    tool(1, 'read-file', 'start', 1);
    tool(2, 'search-code', 'start', 2);
    tool(2, 'search-code', 'end', 9);
    preview();
    await thread
      .getByText(/I will inspect/)
      .first()
      .waitFor();
    emit('confirmed_transition', 'Assigned to Coder · Prepare the patch.', {
      runId: 'run1',
      role: 'runtime',
      eventId: 'run1:assign:2:coder',
      confirmedOutcome: true,
      transition: 'handoff',
      turn: 1,
    });
    tool(1, 'read-file', 'end', 13);
    say('The writer skips zero.');
    tool(3, 'apply-patch', 'start', 18);
    await see('Applying patch…');
    assert.match(await thread.innerText(), /Compare the inputs\.[\s\S]*2 actions completed[\s\S]*The writer skips zero\.[\s\S]*Applying patch…/);
    if (process.env.STUDIO_TIMELINE_SHOTS && page.viewportSize().width === 1280) await page.screenshot({ path: process.env.STUDIO_TIMELINE_SHOTS + '/desktop.png' });
    const summary = thread.getByText('2 actions completed', { exact: true });
    const marker = () => summary.evaluate(node => getComputedStyle(node).listStyleType);
    assert.equal(await marker(), 'disclosure-closed');
    await summary.press('Enter');
    assert.equal(await marker(), 'disclosure-open');
    assert.match(await thread.innerText(), /Reading file.*12 ms[\s\S]*Searching code.*7 ms/);
    tool(3, 'apply-patch', 'end', 48);
    emit('finished', 'Done', {}, 'completed');
    await see('1 action completed');
    assert.equal(await thread.getByText('Applying patch…').count(), 0);
    assert.ok(await summary.evaluate(node => node.matches(':focus')));
    console.log('PASS completed groups between updates, parallel order, keyboard focus and settlement');
  });
  await bothWidths('vi-VN', async ({ thread, see, say, tool, emit }) => {
    say('Bắt đầu.');
    say('Kiểm tra.');
    tool(1, 'read-file', 'start', 1);
    tool(1, 'read-file', 'start', 3);
    tool(2, 'search-code', 'start', 4);
    tool(2, 'search-code', 'end', 8);
    tool(2, 'search-code', 'end', 9);
    tool(6, 'run-check', 'end', 10);
    tool(1, 'apply-patch', 'end', 11);
    say('Còn một tệp.');
    tool(1, 'read-file', 'end', 14);
    tool(3, 'run-check', 'start', 15);
    tool(3, 'run-check', 'error', 23);
    tool(4, 'list-dir', 'start', 24);
    emit('resumed', 'Confirmed by the repair host.', { outcome: 'info' });
    tool(4, 'list-dir', 'end', 26);
    tool(1, 'run-check', 'start', 28);
    tool(1, 'run-check', 'end', 27);
    tool(1, 'run-check', 'end', 44);
    emit('verification_1_fail', 'Confirmed by the repair host.', { outcome: 'failure' });
    const warning = 'Kiểm tra xác minh 1 · fail';
    await thread.getByText(warning, { exact: true }).filter({ visible: true }).first().waitFor();
    assert.equal(await thread.getByText(warning, { exact: true }).filter({ visible: true }).count(), 1);
    assert.equal(await thread.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
    emit('failed', 'Không hoàn tất.', {}, 'failed');
    await see('Không hoàn tất.');
    const text = await thread.innerText();
    assert.match(text, /Bắt đầu\.\s+.*Kiểm tra\.[\s\S]*1 thao tác đã hoàn tất[\s\S]*Còn một tệp\.[\s\S]*2 thao tác đã hoàn tất/);
    assert.match(text, /Công cụ thất bại:[\s\S]*Kiểm tra xác minh 1 · fail/);
    assert.doesNotMatch(text, /0 thao tác/);
    if (process.env.STUDIO_TIMELINE_SHOTS && thread.page().viewportSize().width === 390) await thread.screenshot({ path: process.env.STUDIO_TIMELINE_SHOTS + '/mobile.png' });
    await thread.getByText('2 thao tác đã hoàn tất', { exact: true }).press('Space');
    assert.match(await thread.innerText(), /13 ms[\s\S]*8 ms · Thất bại[\s\S]*Chưa rõ kết quả[\s\S]*16 ms/);
    console.log('PASS Vietnamese crossing call, segment reset, unresolved work and failed verdict');
  });
  await journey('en-US', 1280, async ({ page, thread, see, emit, say, tool, cursors, stream }) => {
    say('Before the switch.');
    tool(1, 'read-file', 'start', 1);
    tool(1, 'read-file', 'end', 5);
    await see('1 action completed');
    await thread.getByText('1 action completed').press('Enter');
    await page.click('#new');
    const resume = once(stream, 'request', { signal: AbortSignal.timeout(30000) });
    await page.getByRole('button', { name: /Fix subtraction/ }).click();
    await resume;
    assert.deepEqual(cursors, [0, 4]);
    assert.match(await thread.innerText(), /Reading file.*4 ms/);
    emit('commentary', 'Replayed text.', {}, 'progress', 4);
    const retry = once(stream, 'request', { signal: AbortSignal.timeout(30000) });
    emit('commentary', 'Beyond a gap.', {}, 'progress', 6);
    await retry;
    assert.deepEqual(cursors, [0, 4, 4]);
    assert.match(await thread.innerText(), /Partial history/);
    say('After reconnect.');
    emit('tool_partial', 'Partial tool history');
    tool(2, 'read-file', 'end', 50);
    emit('approval_pending', 'Waiting for input.', {}, 'waiting');
    await see('Waiting for input.');
    const text = await thread.innerText();
    assert.match(text, /1 action completed . observed[\s\S]*4 ms[\s\S]*After reconnect\.[\s\S]*Partial history/);
    assert.doesNotMatch(text, /Replayed text|Beyond a gap|2 actions completed/);
    await page.reload();
    assert.doesNotMatch(await page.locator('body').innerText(), /Before the switch|action completed/);
    console.log('PASS cursor, switch, duplicate, gap, partial history, reload and no repeated mutation');
  });
  await journey('en-US', 1280, async ({ page, thread, fixture, tool, emit, say, see }) => {
    tool(1, 'read-file', 'start', 2);
    await see('Reading file…');
    await page.getByRole('button', { name: 'Stop repair' }).click();
    await thread.getByText(/Waiting for confirmation/).waitFor();
    fixture.confirmation.resolve('completed');
    await thread.getByText(/Work completed before the stop/).waitFor();
    assert.ok(await thread.getByText('Reading file…').isHidden());
    say('The file was inspected.');
    await see('The file was inspected.');
    assert.equal(await thread.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
    tool(1, 'read-file', 'end', 22);
    emit('verification_1_fail', 'Check finished.', { outcome: 'failure' });
    await thread.getByText('Verification check 1 · fail', { exact: true }).filter({ visible: true }).first().waitFor();
    assert.match(await thread.innerText(), /1 action completed/);
    assert.match(await thread.innerText(), /The file was inspected\.[\s\S]*1 action completed/);
    assert.equal(await thread.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
    await thread.getByText('1 action completed', { exact: true }).press('Enter');
    assert.match(await thread.innerText(), /Reading file.*20 ms/);
    assert.doesNotMatch(await thread.innerText(), /Unresolved/);
    assert.deepEqual(fixture.stopped, ['task1']);
    console.log('PASS confirmed completion stops motion while a late matched result still counts');
  });
} finally {
  await browser.close();
}
