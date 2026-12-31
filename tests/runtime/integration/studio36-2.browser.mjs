import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { activityFixture } from './thread-activity-fixture.ts';
import { token } from './studio-intake-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { activityFixture as localActivity } from './parallel-activity.fixture.ts';
import { token as localToken } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
const desktop = { width: 1280, height: 840 };
const mobile = { width: 390, height: 820 };

async function journey(viewport, lang, check) {
  const f = await activityFixture({ stop: true, hold: true });
  const p = await browser.newPage({ viewport, locale: lang });
  p.setDefaultTimeout(30000);
  try {
    await p.goto(f.ui.url + '/conversation/thread?lang=' + lang);
    await p.fill('#token', token);
    await p.press('#token', 'Enter');
    const send = async () => {
      await p.fill('#prompt', positive);
      await p.press('#prompt', 'Enter');
    };
    const menu = async () => {
      if (!(await p.locator('#sidebar').isVisible())) await p.press('#menu', 'Enter');
    };
    const nav = p.getByRole('navigation');
    const rows = nav.getByRole('button');
    const label = lang === 'vi' ? 'Đang xử lý' : 'Working';
    const rings = nav.getByRole('img', { name: label, exact: true });
    await check({ f, p, send, menu, rows, rings, label });
  } finally {
    await p.close();
    await f.close();
  }
}

async function held({ p, send, menu, rows, rings, label }) {
  const requests = [];
  await p.route('**/api/conversations/intake', route => requests.push(route));
  await send();
  await menu();
  await rows.first().waitFor();
  assert.equal(await rings.count(), 1);
  const title = p.getByRole('navigation').getByText(positive, { exact: true }).first();
  const titleX = (await title.boundingBox()).x;
  const left = await rings.first().evaluate(icon => {
    const box = icon.getBoundingClientRect();
    if (icon.offsetWidth !== 13 || icon.offsetHeight !== 13) throw Error('Ring size');
    return box.left;
  });
  assert.ok(left < (await rows.first().boundingBox()).x + 30);
  assert.equal(await rings.first().evaluate(icon => icon.getAnimations().length), 1);
  assert.ok((await rows.first().ariaSnapshot()).includes(label));
  assert.equal(await p.getByRole('main').getByRole('img', { name: label }).count(), 0);
  await p.press('#new', 'Enter');
  await send();
  await menu();
  await rows.nth(1).waitFor();
  assert.equal(await rings.count(), 2);
  await p.fill('#find', 'not a match');
  assert.equal(await rows.count(), 0);
  await p.fill('#find', '');
  await rows.last().press('Enter');
  await menu();
  assert.equal(await rows.last().getAttribute('aria-current'), 'page');
  await requests[1].fulfill({ json: { ok: true, result: { state: 'manual' } } });
  await rows.first().getByRole('img').waitFor({ state: 'hidden' });
  assert.equal((await title.boundingBox()).x, titleX);
  assert.equal(await rings.count(), 1);
  assert.equal(await rows.last().getByRole('img').count(), 1);
  await requests[0].abort('timedout');
  await rings.first().waitFor({ state: 'hidden' });
  assert.equal(await rows.count(), 2);
  assert.equal(requests.length, 2);
}
async function observed({ p, f, send, rings, rows }) {
  const cursors = [];
  p.on('request', request => {
    if (request.url().includes('/api/activity/')) cursors.push(request.headers()['last-event-id']);
  });
  await send();
  await p
    .getByText(/^Reading file/)
    .filter({ visible: true })
    .first()
    .waitFor();
  assert.equal(await rings.count(), 1);
  await p.screenshot({ path: '.agent-work/studio36/ring-desktop.png' });
  await p.press('#new', 'Enter');
  assert.equal(await rings.count(), 0);
  assert.deepEqual(f.stopped, []);
  await rows.first().press('Enter');
  const stop = p.getByRole('button', { name: 'Stop repair' });
  await stop.waitFor();
  assert.equal(await rings.count(), 0);
  f.release.resolve();
  await rings.first().waitFor();
  assert.equal(cursors.length, 2);
  assert.ok(Number(cursors[1]) > 0);
  await stop.press('Enter');
  await p.getByText(/Waiting for confirmation/).waitFor();
  assert.equal(await rings.count(), 1);
  f.confirmation.resolve('stopped');
  await p.getByText(/Host confirmed stop/).waitFor();
  assert.equal(await rings.count(), 0);
  assert.deepEqual(f.stopped, ['task1']);
  assert.deepEqual(f.effects, ['/api/experiments']);
}
async function recovered({ p, f, send, rings }) {
  const status = Promise.withResolvers();
  const retry = Promise.withResolvers();
  await p.route('**/api/conversations/intake', route => {
    if (route.request().postDataJSON().action === 'status') status.resolve(route);
    else return route.continue();
  });
  let streams = 0;
  await p.route('**/api/activity/*', route => {
    streams++;
    if (streams === 1) return route.abort();
    retry.resolve(route);
  });
  await send();
  await p.getByText(/Partial history/).waitFor();
  assert.equal(await rings.count(), 0);
  const connection = await retry.promise;
  await connection.continue();
  await rings.first().waitFor();
  assert.equal(streams, 2);
  f.release.resolve();
  f.finish.resolve();
  const read = await status.promise;
  assert.equal(await rings.count(), 0, 'A status read must not restart motion after waiting');
  await read.continue();
  await p
    .getByText(/Awaiting input/)
    .first()
    .waitFor();
  assert.equal(await rings.count(), 0);
  assert.deepEqual(f.effects, ['/api/experiments']);
}

async function reset({ p, send, menu, rings, rows, label }) {
  await p.emulateMedia({ reducedMotion: 'reduce' });
  const held = Promise.withResolvers();
  await p.route('**/api/conversations/intake', route => held.resolve(route));
  await send();
  const request = await held.promise;
  await menu();
  assert.equal(await rings.count(), 1);
  assert.equal(await rings.first().evaluate(icon => icon.getAnimations().length), 0);
  await rows.first().focus();
  assert.ok((await rows.first().ariaSnapshot()).includes(label));
  await p.screenshot({ path: '.agent-work/studio36/ring-mobile.png' });
  await p.keyboard.press('Escape');
  await menu();
  assert.equal(await rings.count(), 1);
  await p.keyboard.press('Escape');
  await p.press('#operator', 'Enter');
  await request.fulfill({ json: { ok: true, result: { state: 'manual' } } });
  await menu();
  assert.equal(await rows.count(), 0);
}
async function paused({ p, send, rings, rows }) {
  let activity = '';
  await p.route('**/api/conversations/intake', route => {
    const { action } = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, result: { activityId: activity, ...(action === 'status' ? { state: 'manual' } : {}) } } });
  });
  await p.route('**/api/activity/*', route => {
    const frame = (sequence, kind, stage) => 'data: ' + JSON.stringify({ sequence, activityId: activity, kind, stage, summary: 'Host report' }) + '\n\n';
    return route.fulfill({
      contentType: 'text/event-stream',
      body: frame(1, 'started', 'experiment_started') + (activity === 'failed' ? frame(2, 'progress', 'specialist_interrupted') : '') + frame(activity === 'failed' ? 3 : 2, activity, 'summary'),
    });
  });
  for (activity of ['completed', 'failed']) {
    await send();
    await p.getByText(/No repair started/).waitFor();
    if (activity === 'failed') await p.getByText(/Specialist turn interrupted/).waitFor();
    assert.equal(await rings.count(), 0);
    await p.press('#new', 'Enter');
  }
  await p.fill('#prompt', 'Unsent draft');
  await rows.first().press('Enter');
  assert.equal(await rings.count(), 0);
  assert.equal(await rows.count(), 2);
  await p.selectOption('#project', { index: 0 });
  assert.equal(await rows.count(), 0);
}

async function unlisted() {
  const local = await localActivity();
  const p = await browser.newPage({ viewport: desktop, locale: 'en' });
  const click = name => p.getByRole('button', { name, exact: true }).click();
  try {
    await p.goto(local.url + '/conversation/thread');
    await p.fill('#token', localToken);
    await p.press('#token', 'Enter');
    await click('Add local project');
    await click('Start isolated repair');
    await p.getByText(/Isolated workspace ready/).waitFor();
    await p.fill('#prompt', local.instruction);
    await click('Run admitted repair');
    await p.getByText(/Review the fix/).waitFor();
    assert.equal(await p.getByRole('navigation').getByRole('button').count(), 0);
  } finally {
    await p.close();
    await local.close();
  }
}

try {
  await unlisted();
  console.log('PASS local repair stays out of Recent threads');
  await journey(desktop, 'en', recovered);
  console.log('PASS disconnected, recovered and waiting for input');
  await journey(mobile, 'vi', reset);
  console.log('PASS Vietnamese mobile, reduced motion and stale operator result');
  await journey(desktop, 'en', paused);
  console.log('PASS success, interruption, failure, idle draft and project reset');
  for (const lang of ['en', 'vi']) {
    for (const viewport of [desktop, mobile]) {
      await journey(viewport, lang, held);
      console.log('PASS localized working ring, keyboard switch and concurrent requests', lang, viewport.width);
    }
  }
  await journey(desktop, 'en', observed);
  console.log('PASS detached and reconfirmed active stream and requested versus confirmed stop');
} finally {
  await browser.close();
}
