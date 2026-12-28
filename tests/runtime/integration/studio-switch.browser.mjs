/** Exercise the default Studio sidebar against an existing controlled approval. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const token = 'switch-operator-sentinel';
const digest = 'sha256:' + 'a'.repeat(64);
try {
  for (const width of [1280, 390]) {
    const effects = [];
    const reads = [];
    const errors = [];
    let rejected = false;
    const owner = createServer((req, res) => {
      const send = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
      if (req.method === 'POST') effects.push(req.url);
      else reads.push(req.url);
      switch (req.url) {
        case '/api/catalog':
          return send({ repositoryIds: ['repo'], checkSetIds: ['checks'] });
        case '/api/experiments/booking':
          return send({ id: 'booking', taskId: 'task', status: 'waiting-approval', version: 1, control: null, approvalControlVersion: 2, milestones: [] });
        case '/api/experiments/booking/approval':
          return send(
            rejected
              ? { control: { mode: 'rejected', version: 3 } }
              : {
                  control: { mode: 'waiting', version: 2 },
                  presentation: {
                    requestVersion: 1,
                    presentationDigest: digest,
                    page: { pageCount: 1 },
                    elements: { action: 'Edit overlap', necessity: 'Fix booking', targets: ['calendar.py'], consequences: 'Change validation', verificationStatus: 'Pending' },
                  },
                  inspection: { presentationDigest: digest, pages: ['<b>Exact booking change</b>'] },
                },
          );
        case '/api/experiments/booking/decision':
          rejected = true;
          return send({ outcome: 'paused', eventRef: 'rejected' });
        default:
          res.writeHead(404).end();
      }
    });
    await new Promise(resolve => owner.listen(0, '127.0.0.1', resolve));
    let studio, page;
    try {
      studio = await startWorkspaceUiServer({ port: 0, token, targetUrl: 'http://127.0.0.1:' + owner.address().port });
      page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      const select = workflow => page.click('[data-conv-wf=' + workflow + ']');
      async function apply(value) {
        if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
        await page.fill('#conv-token-input', value);
        await page.click('#conv-btn-token');
      }
      const open = page.getByRole('button', { name: 'Open approval' });
      await page.goto(studio.url + '/');
      await apply(token);
      await select('approval');
      await page.fill('#experiment', '../invalid');
      await open.click();
      assert.deepEqual(reads, []);
      await page.fill('#experiment', 'booking');
      await open.click();
      const inspect = page.getByText(/Inspect exact action/);
      await inspect.press('Enter');
      await page.getByText('<b>Exact booking change</b>').waitFor();
      assert.deepEqual(reads, ['/api/experiments/booking', '/api/experiments/booking/approval']);
      assert.ok(await page.isHidden('#conv-composer-form'));
      assert.deepEqual(effects, []);
      await select('repair');
      assert.equal(await page.locator('.approval').count(), 0);
      assert.equal(await page.getAttribute('#conv-prompt-input', 'placeholder'), 'What would you like to fix?');
      // Inspection is isolated from the repair draft. Reopen with an unavailable owner.
      await select('approval');
      await page.fill('#experiment', 'booking');
      await page.route('**/api/conversations/repairs/booking/approval', route => route.fulfill({ status: 503, json: { error: 'UNAVAILABLE' } }), { times: 1 });
      await open.click();
      await page.getByRole('alert').waitFor();
      const unavailable = page.getByText('Approval details unavailable. Reload owner state.');
      await unavailable.waitFor();
      assert.ok(await page.getByRole('button', { name: 'Approve Action' }).isDisabled());
      const reload = page.getByRole('button', { name: 'Reload owner state' });
      await page.route('**/api/conversations/repairs/booking/approval', route => route.fulfill({ status: 503, json: { error: 'UNAVAILABLE' } }), { times: 1 });
      const failedReload = page.waitForResponse(r => r.url().endsWith('/booking/approval') && r.status() === 503);
      await reload.click();
      await failedReload;
      await page.getByRole('alert').waitFor();
      await unavailable.waitFor();
      await reload.click();
      await inspect.waitFor();
      await apply('different-operator');
      assert.doesNotMatch(await page.locator('body').innerText(), /Exact booking change|Edit overlap|booking|switch-operator-sentinel/);
      await apply(token);
      await select('repair');
      await page.waitForFunction(() => document.querySelector('#conv-repair-repo')?.value === 'repo');
      await page.fill('#conv-prompt-input', 'Investigate booking');
      await page.click('#conv-submit-btn');
      await page.fill('#conv-repair-observed', 'Overlap allowed');
      await page.fill('#conv-repair-expected', 'Reject overlap');
      // Simulate a tampered dropdown without changing the host catalog.
      await page.locator('#conv-repair-repo').evaluate(select => select.add(new Option('unlisted', 'unlisted')));
      await page.selectOption('#conv-repair-repo', 'unlisted');
      await page.selectOption('#conv-repair-checkset', 'checks');
      await page.click('#conv-submit-btn');
      await page
        .getByRole('alert')
        .filter({ hasText: /admitted repository/ })
        .waitFor();
      await page.selectOption('#conv-repair-repo', 'repo');
      await page.selectOption('#conv-repair-checkset', '');
      await page.click('#conv-submit-btn');
      await page
        .getByRole('alert')
        .filter({ hasText: /check set/ })
        .waitFor();
      assert.deepEqual(effects, []);

      await select('approval');
      await page.fill('#experiment', 'booking');
      await open.click();
      const reject = page.getByRole('button', { name: 'Reject', exact: true });
      await inspect.waitFor();
      assert.equal(await page.getByRole('alert').count(), 0);
      const held = page.waitForRequest(request => request.url().endsWith('/booking/approval'));
      const release = Promise.withResolvers();
      await page.route(
        '**/api/conversations/repairs/booking/approval',
        async route => {
          const response = await route.fetch();
          await release.promise;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      try {
        await reject.click();
        await held;
        assert.ok(await reject.isDisabled());
        await select(width === 390 ? 'repair' : 'questions');
        const late = page.waitForResponse(response => response.url().endsWith('/booking/approval'));
        release.resolve();
        await late;
        if (width === 390) await select('questions');
        await page.fill('#conv-prompt-input', 'Question draft');
        assert.doesNotMatch(await page.locator('body').innerText(), /Edit overlap|Approval changed/);
        assert.deepEqual(effects, []);
      } finally {
        release.resolve();
      }
      await select('approval');
      await open.click();
      await inspect.waitFor();
      await reject.click();
      await page.getByText(/Control: rejected/).waitFor();
      assert.deepEqual(effects, ['/api/experiments/booking/decision']);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(reads.filter(path => path.endsWith('/approval')).length, 7);
      await select('questions');
      assert.equal(await page.inputValue('#conv-prompt-input'), 'Question draft');
      await page.route('**/api/conversations/questions', route => route.fulfill({ status: 202, json: { activityId: 'progress' } }));
      const releaseProgress = Promise.withResolvers();
      let sequence = 0;
      await page.route('**/api/activity/progress', async route => {
        sequence++;
        if (sequence > 1) await releaseProgress.promise;
        const event = { activityId: 'progress', workflow: 'questions', sequence, kind: sequence === 1 ? 'started' : 'completed', stage: 'lookup', summary: 'Observed' };
        await route.fulfill({ contentType: 'text/event-stream', body: 'id: ' + sequence + '\ndata: ' + JSON.stringify(event) + '\n\n' });
      });
      const activity = page.locator('details.conv-activity');
      const summary = activity.locator('summary');
      try {
        await page.click('#conv-submit-btn');
        await summary.press('Enter');
        assert.equal(await activity.evaluate(el => el.open), false);
      } finally {
        releaseProgress.resolve();
      }
      await summary.filter({ hasText: '2 steps' }).waitFor();
      assert.ok(await summary.evaluate(el => document.activeElement === el && !el.parentElement.open));
      await select('repair');
      let denied = 0;
      await page.route('**/api/conversations/repairs', route => route.fulfill({ status: 202, json: { activityId: 'denied' } }));
      await page.route('**/api/activity/denied', route => {
        denied++;
        return route.fulfill({ status: 403 });
      });
      await page.fill('#conv-prompt-input', 'Verify booking');
      if (!(await page.isVisible('#conv-repair-checkset'))) await page.click('#conv-submit-btn');
      await page.selectOption('#conv-repair-checkset', 'checks');
      await page.click('#conv-submit-btn');
      await page
        .getByText(/Activity unavailable/)
        .first()
        .waitFor();
      await select('questions');
      await select('repair');
      await page
        .getByText(/Activity unavailable/)
        .first()
        .waitFor();
      assert.equal(denied, 1);
      await page
        .getByText(/Repair outcome unknown/)
        .first()
        .waitFor();
      assert.equal(await reload.count(), 0);
      assert.ok(await page.isDisabled('#conv-submit-btn'));
      assert.equal(reads.filter(path => path.endsWith('/approval')).length, 7);
      await page.route('**/api/conversations/repairs/booking', route => route.fulfill({ status: 503, json: { error: 'UNAVAILABLE' } }), { times: 1 });
      await page.goto(studio.url + '/conversation/repair?experimentId=booking');
      await apply(token);
      await page.getByRole('alert').waitFor();
      await unavailable.waitFor();
      assert.equal(await page.getByText(/No pending approval/).count(), 0);
      await reload.click();
      await page.getByText(/Control: rejected/).waitFor();
      const priorReads = reads.filter(path => path.includes('/booking')).length;
      let attempts = 0;
      await page.route('**/api/conversations/repairs', route => {
        attempts++;
        return route.abort();
      });
      await page.fill('#conv-prompt-input', 'Fix booking');
      await page.click('#conv-submit-btn');
      await page.selectOption('#conv-repair-repo', 'repo');
      await page.selectOption('#conv-repair-checkset', 'checks');
      await page.fill('#conv-repair-observed', 'Overlap');
      await page.fill('#conv-repair-expected', 'Reject');
      await page.click('#conv-submit-btn');
      await page
        .getByText(/Outcome unknown/)
        .first()
        .waitFor();
      await select('approval');
      await page.fill('#experiment', 'booking');
      await open.click();
      await page.getByText(/A repair is open/).waitFor();
      await select('repair');
      assert.equal(await reload.count(), 0);
      assert.ok(await page.isDisabled('#conv-submit-btn'));
      assert.equal(reads.filter(path => path.includes('/booking')).length, priorReads);
      assert.equal(attempts, 1);
      assert.deepEqual(errors, []);
      console.log('PASS', width);
    } finally {
      await Promise.all([page?.close(), studio?.close(), new Promise(resolve => owner.close(resolve))]);
    }
  }
} finally {
  await browser.close();
}
