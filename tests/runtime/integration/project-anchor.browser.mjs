import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { projectFixture, token } from './project-library.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const f = await projectFixture();
const browser = await chromium.launch({ channel: 'chrome' });
const hosts = [];
try {
  mkdirSync(join(f.root, 'docs'));
  writeFileSync(join(f.root, 'docs', 'test.md'), 'pytest');
  async function visit(root) {
    const host = await startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      studio: { projects: { directory: f.base, pick: async () => root } },
    });
    hosts.push(host);
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(host.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page.getByRole('button', { name: 'Add local project' }).waitFor();
    return page;
  }
  const first = await visit(f.root);
  const second = await visit(f.linked);
  await Promise.all(
    [first, second].map(async page => {
      const response = page.waitForResponse(r => r.url().endsWith('/conversations/projects'));
      await page.getByRole('button', { name: 'Add local project' }).click();
      assert.equal((await response).status(), 200);
    }),
  );
  const fresh = await visit(f.root);
  const list = fresh.getByRole('combobox', { name: 'Python project' });
  await list.selectOption({ label: 'Sandbox' });
  await list.selectOption({ label: 'Payments' });
  await fresh.getByRole('button', { name: 'Discover checks' }).click();
  await fresh
    .locator('#project-checks-report')
    .filter({ hasText: /pytest.*test.md/i })
    .waitFor();
  console.log('Two Studio hosts added distinct projects to a shared parent store and a fresh host discovered the nested recipe.');
} finally {
  await browser.close();
  for (const host of hosts) await host.close();
  await f.close();
}
