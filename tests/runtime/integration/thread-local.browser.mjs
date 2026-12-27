import assert from 'node:assert/strict';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { pipelineFixture } from './task-pipeline.fixture.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function connect(url) {
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(120000);
  await page.goto(url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await page.waitForFunction(() => document.querySelector('#auth').hidden || document.querySelector('#notice').textContent);
  assert.equal(await button(page, 'Add local project').isVisible(), true, await page.innerText('#notice'));
  return page;
}
async function perform(page, name) {
  await button(page, name).click();
  await button(page, 'Discover checks').waitFor();
  await page.waitForFunction(() => document.querySelector('#local-project button:enabled'));
  return page.locator('#local-project').innerText();
}
async function journey(mode) {
  const f = await pipelineFixture(mode);
  const other = await captureFixture();
  let server;
  try {
    const second = join(other.base, 'Another checkout');
    renameSync(other.root, second);
    const picks = [f.root, second];
    let captures = 0;
    server = await startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: { projects: { directory: f.directory, pick: async () => picks.shift(), repairOwners: f.repairOwners, onCapture: () => captures++ } },
    });
    f.save('test_case.py', 'def test_case(): pass\n');
    const fallback = process.argv.includes('--fallback');
    if (!fallback) f.save('pytest.ini', '[pytest]\n');
    const before = f.state();
    const page = await connect(server.url);
    const requests = [];
    page.on('request', r => {
      if (r.url().endsWith('/projects/progress')) requests.push(r.postDataJSON());
    });
    await perform(page, 'Add local project');
    assert.equal(await page.innerText('#scope'), 'Checkout');
    assert.match(await perform(page, 'Discover checks'), fallback ? /pytest.*unvalidated.*test_case\.py/ : /pytest.*unvalidated.*pytest\.ini/);
    assert.match(await perform(page, 'Start isolated repair'), /Isolated workspace ready/);
    assert.equal(captures, 1);
    if (mode === 'interrupted') {
      await page.fill('#prompt', '  ');
      await button(page, 'Run admitted repair').click();
      await page.fill('#prompt', 'https://github.com/example/store/issues/1');
      await button(page, 'Run admitted repair').click();
      await page.press('#prompt', 'Enter');
      await page.getByText(/registered GitHub project/).waitFor();
      assert.deepEqual(requests, []);
      await button(page, 'Add local project').click();
      await page.waitForFunction(() => document.querySelector('#project').selectedIndex === 1);
      assert.equal(await page.innerText('#scope'), 'Another checkout');
      assert.equal(await button(page, 'Run admitted repair').count(), 0);
      await page.selectOption('#project', { index: 0 });
      await button(page, 'Run admitted repair').waitFor();
      assert.equal(captures, 1);
    }
    assert.deepEqual(f.calls, []);
    await page.fill('#prompt', 'Repair captured line');
    const run = button(page, 'Run admitted repair');
    await run.evaluate(node => {
      node.click();
      node.click();
    });
    await page.waitForFunction(() => document.querySelector('#local-project button:enabled'));
    const outcome = await page.innerText('#local-project');
    assert.equal(requests.length, 1, outcome);
    assert.equal(requests[0].instruction, 'Repair captured line');
    assert.ok(requests[0].selection && requests[0].receipt && requests[0].taskId);
    assert.equal(await run.count(), 0);
    assert.deepEqual(f.state(), before);
    assert.equal(readFileSync(join(f.root, 'test_case.py'), 'utf8'), 'def test_case(): pass\n');
    if (mode === 'unavailable') {
      assert.match(outcome, /runner unavailable/i);
      assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
      return;
    }
    assert.match(outcome, /Repair paused/);
    assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
    await page.close();
    await server.close();
    server = undefined;
    await f.restart();
    const restored = await connect(f.url);
    await restored.waitForFunction(() => document.querySelector('#local-project button:enabled'));
    assert.match(await restored.innerText('#local-project'), /Recovered.*checks/);
    assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
    const result = await perform(restored, 'Resume saved repair');
    assert.match(result, /Approval needed.*1 passed.*0 failed/);
    assert.equal(await button(restored, 'Resume saved repair').count(), 0);
    await restored.selectOption('[aria-label="Saved repairs"]', { index: 0 });
    await restored.selectOption('[aria-label="Saved repairs"]', { index: 1 });
    await restored.waitForFunction(() => document.querySelector('#local-project button:enabled'));
    assert.match(await restored.innerText('#local-project'), /Approval needed.*1 passed.*0 failed/);
    assert.doesNotMatch(await restored.locator('body').innerText(), /studio-capture-|refs\/studio|studio-local-operator/);
    assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
    assert.deepEqual(f.state(), before);
  } finally {
    await server?.close();
    await other.close();
    await f.close();
  }
}
try {
  await journey('interrupted');
  console.log('Chrome resumed only saved checks, stopped at approval and preserved dirty files and index.');
  await journey('unavailable');
  console.log('Chrome reported controlled runner failure without another start.');
} finally {
  await browser.close();
}
