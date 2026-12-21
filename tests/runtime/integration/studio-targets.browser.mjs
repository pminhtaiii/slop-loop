import { facts, text } from './studio-intake-fixture.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const token = 'controlled-studio-token';
const root = mkdtempSync(join(tmpdir(), 'studio-browser-'));
writeFileSync(join(root, 'calculator.py'), 'def subtract(a,b): return a+b');
const starts = [];
const asks = [];
const repair = { repositoryId: 'calc', checkSetId: 'checks-secret', profileId: 'python' };
const owner = dir => async (url, init) => {
  const path = new URL(url).pathname;
  const send = result => Response.json({ ok: true, result });
  if (path === '/api/catalog') return send({ repositoryIds: ['other', 'calc'], checkSetIds: ['checks-secret', 'other'], profileId: 'python' });
  if (path === '/api/uc02/capabilities') return send({ repositoryIds: ['repo'] });
  if (path === '/api/uc02/sessions') return send({ sessionId: 'sid', sessionVersion: 1 });
  if (path.startsWith('/api/uc02/')) {
    if (path.endsWith('/tasks')) asks.push(JSON.parse(init.body));
    return send({ sessionId: 'sid', taskId: 'task', operationId: 'op', status: 'completed', sessionVersion: 2, result: null });
  }
  if (path === '/api/experiments') {
    starts.push({ dir, body: JSON.parse(init.body) });
    return send({ id: 'exp' + starts.length, status: 'completed', version: 1 });
  }
  if (path.startsWith('/api/experiments/')) return send({ id: path.split('/')[3], status: 'completed', version: 1 });
  throw new Error('Unexpected owner call');
};
const ui = await startWorkspaceUiServer({
  port: 0,
  token,
  targetUrl: 'http://127.0.0.1:1',
  studio: {
    intake: {
      allowed: true,
      maxCalls: 4,
      maxTokens: 20000,
      timeoutMs: 5000,
      maxConcurrent: 1,
      permitsText: input => input === text,
      complete: async () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(facts) } }] }),
    },
    targets: {
      current: () => [
        { name: 'Billing', root, language: 'python', revision: 'v1', questionId: 'repo' },
        { name: 'Calculator', root, language: 'python', revision: 'C01', seed: 'C01', repair },
      ],
      fetchForRoot: owner,
    },
  },
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(5000);
    await page.goto(ui.url);
    if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    const picker = page.getByRole('combobox', { name: 'Python project' });
    await picker.waitFor();
    await page.getByText('Controlled data').waitFor();
    await picker.locator('option', { hasText: 'Calculator' }).waitFor({ state: 'attached' });
    assert.deepEqual(await picker.locator('optgroup').evaluateAll(groups => groups.map(g => g.label)), ['Local projects', 'Demo projects']);
    await picker.focus();
    await picker.press('End');
    await picker.press('Enter');
    assert.equal(await picker.evaluate(el => el.selectedOptions[0].textContent), 'Calculator');
    assert.ok(await picker.evaluate(el => el === document.activeElement));
    assert.ok(await page.isDisabled('#conv-submit-btn'));
    await page.getByText('Supports: Fix bug', { exact: true }).waitFor();
    for (const wf of ['triage', 'approval', 'recovery', 'review', 'questions', 'repair']) {
      const button = page.locator('[data-conv-wf="' + wf + '"]');
      await button.press('Enter');
      assert.ok(await button.evaluate(el => el.classList.contains('active') || el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-current') !== null));
    }
    assert.equal(await page.inputValue('#conv-prompt-input'), '');
    assert.equal(await page.locator('#conv-repair-checkset,#conv-repair-repo,#conv-repair-check').count(), 0);
    await page.fill('#conv-prompt-input', text);
    await page.click('#conv-submit-btn');
    const link = page.getByRole('link', { name: /Reopen experiment/ });
    await link.waitFor();
    assert.equal(starts.length, width === 1280 ? 1 : 2);
    const { body, dir } = starts.at(-1);
    assert.notEqual(dir, root);
    assert.match(readFileSync(join(dir, 'calculator.py'), 'utf8'), /a\+b/);
    assert.equal(body.source.repositoryId, 'calc');
    assert.equal(body.source.checkSetId, 'checks-secret');
    assert.equal(body.source.kind, 'bug');
    assert.doesNotMatch(await page.locator('main').innerText(), /checks-secret|controlled-studio-token|graded/iu);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log(width, 'keyboard selection, six workflows, isolated custom repair', await link.innerText());
    await page.goto(ui.url);
    if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await picker.selectOption({ label: 'Billing' });
    await page.getByText('Supports: Ask codebase', { exact: true }).waitFor();
    await page.fill('#conv-prompt-input', 'Why?');
    await page.click('#conv-submit-btn');
    await page.getByText('Answer ready.', { exact: false }).first().waitFor({ state: 'attached' });
    assert.equal(asks.length, starts.length);
    assert.equal(asks.at(-1).repositoryId, 'repo');
    await page.close();
  }
  assert.notEqual(starts[0].dir, starts[1].dir);
} finally {
  await browser.close();
  await ui.close();
  rmSync(root, { recursive: true, force: true });
}
