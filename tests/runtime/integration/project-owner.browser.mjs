import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { projectFixture, token } from './project-library.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const f = await projectFixture();
const calls = [];
const server = await startWorkspaceUiServer({
  port: 0,
  standalone: true,
  token,
  studio: {
    projects: {
      directory: f.directory,
      pick: async () => f.root,
      refresh: async source => {
        const answer = source.files.find(file => file.path === 'payments.py').text;
        return {
          revision: source.revision,
          fetch: async url => {
            const path = new URL(String(url)).pathname;
            calls.push(path);
            const result = path.endsWith('/sessions')
              ? { sessionId: 'local', sessionVersion: 1 }
              : {
                  sessionId: 'local',
                  taskId: 'task',
                  operationId: 'op',
                  sessionVersion: 2,
                  status: 'completed',
                  result: { kind: 'answered', answer, citations: [{ path: 'payments.py', excerpt: answer }] },
                };
            return Response.json({ ok: true, result });
          },
        };
      },
    },
  },
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(server.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  await page.getByRole('button', { name: 'Add local project' }).click();
  await page.getByRole('combobox', { name: 'Python project' }).selectOption({ label: 'Payments' });
  for (const [question, answer] of [
    ['Which limit?', 'limit = 7'],
    ['And now?', 'limit = 11'],
  ]) {
    f.save(answer);
    await page.fill('#conv-prompt-input', question);
    await page.click('#conv-submit-btn');
    await page.getByText(answer, { exact: true }).first().waitFor();
  }
  assert.ok(calls.includes('/api/uc02/sessions/local/tasks/task/turns'));
  console.log('Answered and followed up after an edit using only the project transport.');
} finally {
  await browser.close();
  await server.close();
  await f.close();
}
