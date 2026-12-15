/** Controlled Chrome journey. Requires Playwright and an installed Chrome. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const token = 'controlled-studio-operator';
const digest = 'sha256:' + 'a'.repeat(64);
try {
  for (const width of [1280, 390]) {
    const gate = Promise.withResolvers();
    let turns = 0,
      decisions = 0,
      changed = false;
    const host = createServer(async (req, res) => {
      const path = req.url;
      const send = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
      const session = { sessionId: 'session', sessionVersion: turns + 1, taskId: 'task', turnId: 'turn' + turns };
      if (path === '/api/uc02/capabilities') return send({ repositoryIds: ['repo'] });
      if (path === '/api/uc02/sessions' || path === '/api/uc02/sessions/session') return send(session);
      if (path === '/api/uc02/sessions/session/tasks' || path === '/api/uc02/sessions/session/tasks/task/turns') {
        turns++;
        return send({ ...session, operationId: 'op' + turns, status: 'accepted' });
      }
      if (path.startsWith('/api/uc02/operations/')) {
        await gate.promise;
        return send({
          ...session,
          status: 'completed',
          result: { kind: 'answered', claims: [{ text: 'Controlled answer ' + turns }], citations: [{ path: 'src/a.py', range: { startLine: 2, endLine: 4 }, excerpt: 'return value' }] },
        });
      }
      if (path === '/api/catalog') return send({ repositoryIds: ['repo'], checkSetIds: ['checks'] });
      if (path === '/api/experiments/exp') return send({ id: 'exp', status: 'waiting-approval', version: 1, control: { taskVersion: 1, controlVersion: 2 } });
      if (path === '/api/experiments/exp/approval')
        return send(
          decisions
            ? { control: { mode: 'rejected', version: 3 } }
            : {
                control: { mode: 'waiting', version: 2 },
                presentation: {
                  requestVersion: 1,
                  presentationDigest: digest,
                  page: { pageCount: 2 },
                  elements: { action: 'Edit', necessity: 'Fix', targets: ['a.py'], consequences: 'Change', verificationStatus: 'Pending' },
                },
                inspection: { presentationDigest: digest, pages: ['first page', changed ? 'changed page' : 'second page'] },
              },
        );
      if (path === '/api/experiments/exp/decision') {
        decisions++;
        return send({ outcome: 'paused', eventRef: 'rejected' });
      }
      res.writeHead(404).end();
    });
    await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
    const targetUrl = 'http://127.0.0.1:' + host.address().port;
    const studio = await startWorkspaceUiServer({ port: 0, token, targetUrl, uc02TargetUrl: targetUrl });
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const open = async path => {
      await page.goto(studio.url + path);
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
    };
    try {
      await open('/conversation/questions');
      for (let i = 1; i <= 2; i++) {
        await page.fill('#conv-prompt-input', 'Question ' + i);
        await page.click('#conv-submit-btn');
        if (i === 1) {
          await page.getByText(/retrieval-started/).waitFor();
          assert.equal(await page.getByText('Controlled answer 1').count(), 0);
          gate.resolve();
        }
        await page.getByText('Controlled answer ' + i).waitFor();
      }
      assert.equal(turns, 2);
      await page.getByText('src/a.py:2-4').first().press('Enter');
      await page.getByText('return value').first().waitFor();
      await open('/conversation/repair?experimentId=exp');
      await page.getByText(/Inspect exact action/).press('Enter');
      await page.getByText('second page').waitFor();
      changed = true;
      await page.getByRole('button', { name: 'Approve Action' }).click();
      await page.getByText(/Approval changed/).waitFor();
      assert.equal(decisions, 0);
      await page.getByText('Reload owner state').click();
      await page.getByRole('button', { name: 'Reject', exact: true }).click();
      await page.getByText('Revise task').waitFor();
      assert.equal(decisions, 1);
      assert.deepEqual(errors, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      console.log('PASS', width);
    } catch (error) {
      console.error(errors, await page.locator('body').innerText());
      throw error;
    } finally {
      gate.resolve();
      await page.close();
      await studio.close();
      host.close();
    }
  }
} finally {
  await browser.close();
}
