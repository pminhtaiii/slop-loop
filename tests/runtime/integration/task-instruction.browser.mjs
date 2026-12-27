import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { state } from './task-checkpoint.fixture.ts';

const f = await captureFixture();
const observed = [];
const taskPipeline = {
  bind({ instruction }) {
    return {
      released: true,
      async admit() {
        observed.push(instruction);
        return { scope: ['main.py'], state: () => state, authorize: () => true, async run() {} };
      },
    };
  },
};
const server = await startWorkspaceUiServer({
  port: 0,
  token,
  standalone: true,
  uc02TargetUrl: 'http://127.0.0.1:1',
  studio: { projects: { directory: f.directory, pick: async () => f.root, taskPipeline } },
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(120000);
  await page.goto(server.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Add local project');
  await click('Start isolated repair');
  await page.getByText(/Isolated workspace ready/).waitFor();
  const instruction = 'Fix the missing case in main.py';
  await page.fill('#conv-prompt-input', instruction);
  const response = page.waitForResponse(r => r.url().endsWith('/projects/progress'));
  await click('Run admitted repair');
  assert.equal((await (await response).json()).result?.status, 'saved');
  await page.getByText(/Progress saved/).waitFor();
  assert.deepEqual(observed, [instruction]);
  console.log('Studio admitted the exact conversation instruction once.');
} finally {
  await browser.close();
  await server.close();
  await f.close();
}
