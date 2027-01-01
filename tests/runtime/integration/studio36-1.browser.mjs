import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activityFixture } from './thread-activity-fixture.ts';
import { journey } from './thread-journey-fixture.ts';
import { token } from './studio-intake-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const screenshots = await mkdtemp(join(tmpdir(), 'studio-surface-'));
const browser = await chromium.launch({ channel: 'chrome' });
const viewport = width => ({ width, height: width === 1280 ? 840 : 820 });
const style = (item, key) => item.evaluate((element, property) => getComputedStyle(element)[property], key);
const respond = (route, result) => route.fulfill({ json: { ok: true, result } });

async function connect(page, fixture, locale = 'en') {
  await page.goto(fixture.ui.url + '/conversation/thread?lang=' + locale);
  assert.ok(await page.locator('#prompt').isDisabled());
  await page.fill('#token', fixture.token || token);
  await page.press('#token', 'Enter');
  await page.locator('#prompt:enabled').waitFor();
  assert.ok(await page.locator('#send').isDisabled());
}

async function visibleFocus(item) {
  await item.focus();
  assert.ok(await item.evaluate(element => element.matches(':focus-visible') && getComputedStyle(element).outlineStyle !== 'none'));
}

async function surface(fixture, locale, width) {
  const page = await browser.newPage({ locale: locale === 'vi' ? 'vi-VN' : 'en-US', viewport: viewport(width) });
  const mobile = width === 390;
  const title = locale === 'vi' ? 'Vì sao báo cáo số lượng xuất khẩu bị thiếu dữ liệu khi số lượng bằng không?' : 'Why does the CSV export omit the order when the quantity is exactly zero?';
  const answer = (locale === 'vi' ? 'Kiểm tra giá trị trống trước khi ghi. ' : 'Check for missing values before writing. ').repeat(8).trim();
  const code = 'writer.writerow(' + 'order.quantity, '.repeat(20) + ')';
  const intake = [];
  await page.route('**/api/conversations/intake', route => {
    intake.push(route.request().postDataJSON().text);
    return respond(route, { activityId: 'sample', sessionId: 'answer' });
  });
  await page.route('**/api/activity/sample', route =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: 'data: {"activityId":"sample","sequence":1,"kind":"completed","stage":"done"}\n\n',
    }),
  );
  await page.route('**/api/conversations/questions/answer', route =>
    respond(route, {
      activityId: 'sample',
      sessionId: 'answer',
      status: 'completed',
      kind: 'answer',
      answer,
      citations: [{ path: 'export.py', startLine: 5, endLine: 5, excerpt: code }],
      limitations: [],
    }),
  );
  await connect(page, fixture, locale);
  assert.equal(await page.locator('#lang').inputValue(), locale);
  const sidebar = page.getByRole('complementary');
  const menu = page.locator('#menu');
  const prompt = page.locator('#prompt');
  const log = page.getByRole('log');
  const open = async () => {
    if (mobile) await menu.press('Enter');
  };
  if (!mobile) {
    assert.equal((await sidebar.boundingBox()).width, 282);
    assert.equal((await log.boundingBox()).width, 760);
    assert.equal(await style(sidebar, 'backgroundColor'), 'rgb(22, 23, 25)');
    assert.equal(await style(page.locator('body'), 'backgroundColor'), 'rgb(27, 28, 30)');
  } else {
    await open();
    assert.ok((await sidebar.boundingBox()).width <= 0.9 * width);
    await prompt.evaluate(element => element.focus());
    assert.ok(await sidebar.evaluate(element => element.contains(document.activeElement)));
    await page.keyboard.press('Tab');
    assert.ok(await sidebar.evaluate(element => element.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    assert.ok(await menu.evaluate(element => element === document.activeElement));
  }
  await prompt.fill(title);
  await prompt.press('Enter');
  const citation = log.getByText('export.py:5');
  await citation.press('Enter');
  const source = log.getByText(code, { exact: true });
  await source.waitFor();
  assert.match(await style(source, 'fontFamily'), /monospace/);
  assert.equal(await style(citation, 'fontSize'), '14px');
  const message = log.getByText(title, { exact: true });
  assert.equal(await style(message, 'backgroundColor'), 'rgb(36, 38, 41)');
  for (const item of [message, log.getByText(answer, { exact: true })]) {
    assert.match(await style(item, 'fontFamily'), /^Arial.*system-ui/);
    assert.equal(await style(item, 'fontSize'), '16px');
    assert.equal(await style(item, 'lineHeight'), '25.92px');
    assert.equal(await style(item, 'color'), 'rgb(236, 236, 236)');
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  const dock = await prompt.boundingBox();
  await log.evaluate(element => element.scrollIntoView({ block: 'start' }));
  assert.deepEqual(await prompt.boundingBox(), dock);
  await prompt.fill('Unsent draft');
  await page.screenshot({ path: join(screenshots, locale + '-' + width + '.png') });
  await open();
  const row = sidebar.getByRole('button', { name: title, exact: true });
  assert.equal(await row.getAttribute('aria-current'), 'page');
  assert.match(await style(row, 'fontFamily'), /Segoe UI.*system-ui/);
  assert.equal(await style(row, 'fontSize'), '14px');
  assert.equal(await style(row, 'columnGap'), '9px');
  assert.ok(parseFloat(await style(row, 'borderRadius')) > 0);
  const label = row.getByText(title, { exact: true });
  assert.equal(await style(label, 'textOverflow'), 'ellipsis');
  assert.ok(await label.evaluate(element => element.scrollWidth > element.clientWidth));
  assert.equal((await label.boundingBox()).x - (await row.boundingBox()).x - parseFloat(await style(row, 'paddingLeft')), 25);
  const search = sidebar.getByRole('searchbox');
  await search.fill('unrelated');
  assert.equal(await row.count(), 0);
  await search.fill(title.slice(0, 8));
  await page.locator('#new').press('Enter');
  assert.equal(await prompt.inputValue(), '');
  await open();
  await row.press('Enter');
  assert.equal(await prompt.inputValue(), 'Unsent draft');
  assert.deepEqual(intake, [title]);
  await visibleFocus(page.locator('#lang'));
  await page.selectOption('#lang', 'en');
  await open();
  const recovery = sidebar.getByRole('button', { name: 'Task recovery' });
  await visibleFocus(recovery);
  await recovery.press('Enter');
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await sidebar.isVisible(), !mobile);
  if (mobile) assert.ok(await menu.evaluate(element => element === document.activeElement));
  await page.setViewportSize(viewport(720));
  if (await sidebar.isVisible()) await page.keyboard.press('Escape');
  assert.ok(await sidebar.isHidden());
  await page.setViewportSize(viewport(721));
  await sidebar.waitFor();
  for (const item of [row, message]) {
    await item.evaluate(element => {
      const family = getComputedStyle(element).fontFamily;
      element.style.fontFamily = family.replace(/^(.*?)(?=system-ui)/, '"Unavailable Test Typeface", ');
    });
    assert.match(await style(item, 'fontFamily'), /Unavailable Test Typeface.*system-ui/);
    assert.ok((await item.boundingBox()).width > 0);
  }
  await page.close();
  console.log('PASS thread layout, keyboard, draft and recovery', locale, width);
}

async function stopAndPanel() {
  const f = await activityFixture({ stop: true });
  const page = await browser.newPage({ locale: 'en-US', viewport: viewport(390) });
  try {
    await connect(page, f);
    await page.fill('#prompt', positive);
    await page.press('#prompt', 'Enter');
    const stop = page.getByRole('button', { name: 'Stop repair' });
    await stop.waitFor();
    await visibleFocus(stop);
    await stop.press('Enter');
    await page.getByText(/Waiting for confirmation/).waitFor();
    f.confirmation.resolve('stopped');
    await page.getByText(/Host confirmed stop/).waitFor();
    assert.deepEqual(f.stopped, ['task1']);
    assert.deepEqual(f.effects, ['/api/experiments']);
    await page.route('**/api/conversations/targets', route => respond(route, [{ name: 'Calculator', selection: 'local.sample' }]));
    await page.route('**/api/conversations/projects/recover', route =>
      respond(route, route.request().postDataJSON().taskId ? { taskId: 'local1', status: 'recovered', revision: 1, next: 'review' } : { tasks: ['local1'] }),
    );
    await page.route('**/api/conversations/projects/activity', route =>
      respond(route, {
        text: 'Reviewing orders',
        entries: [{ role: 'Reviewer', objective: 'Verify export', status: 'Active' }],
      }),
    );
    await connect(page, f);
    const compact = page.locator('summary').filter({ hasText: 'Reviewing orders · 1 activity' });
    const objective = page.getByText(/Verify export/);
    await compact.waitFor();
    assert.ok(await objective.isHidden());
    await compact.press('Enter');
    await objective.waitFor();
    await compact.press('Space');
    assert.ok(await objective.isHidden());
    assert.deepEqual(f.effects, ['/api/experiments']);
    console.log('PASS confirmed stop and keyboard expansion of local progress');
  } finally {
    await page.close();
    await f.close();
  }
}

async function approval() {
  const f = await journey('buffered');
  const page = await browser.newPage({ locale: 'en-US', viewport: viewport(1280) });
  try {
    await connect(page, f);
    await page.fill('#prompt', f.url);
    await page.press('#prompt', 'Enter');
    const approve = page.getByRole('button', { name: 'Approve plan' });
    await approve.waitFor();
    await visibleFocus(approve);
    await approve.press('Enter');
    await page
      .getByText(/Delivered locally/)
      .first()
      .waitFor();
    assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start', 'decision', 'resume']);
    console.log('PASS keyboard plan approval');
  } finally {
    await page.close();
    await f.close();
  }
}

const f = await activityFixture();
try {
  for (const locale of ['en', 'vi']) for (const width of [1280, 390]) await surface(f, locale, width);
  assert.deepEqual(f.effects, []);
  console.log('Screenshots', screenshots);
  await stopAndPanel();
  await approval();
} finally {
  await browser.close();
  await f.close();
}
