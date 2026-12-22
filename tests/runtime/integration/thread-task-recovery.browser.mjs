/** Exercise the unified thread against the Studio task owner boundary. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { randomUUID } from 'node:crypto';

const token = randomUUID();
const browser = await chromium.launch({ channel: 'chrome' });
const calls = [];
let phase = 'running',
  revision = 1;
const ui = await startWorkspaceUiServer({
  port: 0,
  token,
  standalone: true,
  studio: {
    recovery: async input => {
      calls.push(input);
      const { action, taskId, version } = input;
      if (action !== 'inspect' && version !== 'rev-' + revision) return { summary: 'Task state changed. Inspect again before continuing.', failed: true, actions: [], details: [], version: '' };
      if (action === 'pause' || action === 'resume') {
        revision++;
        phase = action === 'pause' ? 'paused' : 'running';
      }
      const blocked = taskId === 'hold';
      return {
        summary: blocked ? 'Task is waiting_approval.' : 'Task is ' + phase + '.',
        details: [
          'Task ' + taskId + ' · Run run-1',
          'task tokens used 31 of 100',
          ...(blocked ? ['Approval required. Check the approval request.'] : []),
          ...(action === 'compact' ? ['1 of 3 steps done · 0 open risks · 1 constraints'] : []),
        ],
        version: 'rev-' + revision,
        actions: blocked ? ['compact'] : ['compact', phase === 'running' ? 'pause' : 'resume'],
      };
    },
  },
});
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, locale: 'en-US' });
    page.setDefaultTimeout(6000);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const connect = async () => {
      await page.goto(ui.url + '/conversation/thread');
      await page.fill('#token', token);
      await page.press('#token', 'Enter');
      if (width < 720) await page.click('#menu');
      await click('Task recovery');
    };
    const id = page.getByLabel('Task ID', { exact: true });
    const inspect = async value => {
      await id.fill(value);
      await click('Inspect task');
    };
    const shown = text => page.getByText(text, { exact: true }).waitFor();
    await connect();
    await inspect('checkout-42');
    await shown('Task is running.');
    const count = action => calls.filter(c => c.action === action).length;
    const before = count('pause');
    await click('Pause task');
    await shown('Task is paused.');
    assert.equal(count('pause'), before + 1);
    await connect();
    assert.equal(await page.getByRole('button', { name: 'Resume task' }).count(), 0);
    await inspect('checkout-42');
    await shown('Task is paused.');
    await click('Progress summary');
    await page.getByText(/1 of 3 steps done/).waitFor();
    await click('Resume task');
    await shown('Task is running.');
    assert.equal(count('pause'), before + 1);
    revision++;
    await click('Pause task');
    await shown('Task state changed. Inspect again before continuing.');
    assert.equal(await page.getByRole('button', { name: 'Pause task' }).count(), 0);
    await inspect('hold');
    await page.getByText(/Approval required/).waitFor();
    assert.equal(await page.getByRole('button', { name: /^(Pause|Resume) task$/ }).count(), 0);
    assert.equal(await page.locator('dialog').evaluate(d => d.scrollWidth <= d.clientWidth), true);
    await inspect('checkout-42');
    await shown('Task is running.');
    const lostBefore = count('pause');
    await page.route(
      '**/api/studio',
      async route => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await click('Pause task');
    await shown('Outcome unknown. Inspect the task again before continuing.');
    assert.equal(count('pause'), lostBefore + 1);
    assert.equal(await page.getByRole('button', { name: 'Resume task' }).count(), 0);
    await inspect('checkout-42');
    await shown('Task is paused.');
    assert.equal(count('pause'), lostBefore + 1);
    await click('Resume task');
    await shown('Task is running.');
    await id.fill('other');
    assert.equal(await page.getByRole('button', { name: 'Pause task' }).count(), 0);
    await page.keyboard.press('Escape');
    await click('Disconnect');
    assert.equal(await id.inputValue(), '');
    await page.close();
    console.log(width, 'passed');
  }
} finally {
  await browser.close();
  await ui.close();
}
