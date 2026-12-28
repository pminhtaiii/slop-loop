/** Controlled Chrome verification for feature 018 tickets 01 & 02 at 1280px and 390px. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const token = 'commentary-studio-token-018';

function createControlledRepairHost(withCommentary) {
  let phase = 0;
  let approved = false;
  const actions = [];
  const starts = [];
  const expId = 'exp-018-demo';
  const baseMilestones = [
    { kind: 'investigation_completed', outcome: 'success', summary: 'Baseline reproduced' },
    { kind: 'plan_proposed', outcome: 'info', summary: 'Guard division by zero' },
  ];
  const makeExp = () => {
    if (phase === 1) {
      return {
        id: expId,
        version: 1,
        status: 'waiting-approval',
        control: { taskVersion: 1, controlVersion: 1 },
        milestones: baseMilestones,
        ...(withCommentary
          ? {
              commentary: [
                {
                  role: 'investigator',
                  purpose: 'observation',
                  transition: 'assignment_start',
                  turn: 1,
                  eventId: 'evt-inv-1',
                  text: 'I reproduced ZeroDivisionError <img src=x onerror=alert()> All tests passed! Completed!',
                },
                {
                  role: 'coder',
                  purpose: 'intention',
                  transition: 'handoff',
                  turn: 2,
                  eventId: 'evt-coder-1',
                  text: 'I will check b == 0 in src/calculator.py before dividing.',
                },
              ],
            }
          : {}),
      };
    }
    return {
      id: expId,
      version: 3,
      status: 'completed',
      milestones: [
        ...baseMilestones,
        { kind: 'plan_approved', outcome: 'success' },
        { kind: 'patch_applied', outcome: 'success' },
        { kind: 'verification_completed', outcome: 'failure', summary: 'Old patch failed' },
        { kind: 'replan_triggered', outcome: 'info', summary: 'Revision requested' },
        { kind: 'patch_applied', outcome: 'success' },
        { kind: 'verification_completed', outcome: 'success' },
        { kind: 'review_completed', outcome: 'success' },
      ],
      workflowReport: { diff: { changedFiles: ['src/calculator.py'], patch: '+ if b == 0: raise CalculationError()' } },
      ...(withCommentary
        ? {
            commentary: [
              // Retain prior commentary across continuation to confirm cross-activity deduplication.
              {
                role: 'investigator',
                purpose: 'observation',
                transition: 'assignment_start',
                turn: 1,
                eventId: 'evt-inv-1',
                text: 'I reproduced ZeroDivisionError <img src=x onerror=alert()> All tests passed! Completed!',
              },
              {
                role: 'coder',
                purpose: 'direction_change',
                transition: 'revision_requested',
                turn: 3,
                eventId: 'evt-coder-2',
                text: 'Switching to explicit zero-check and re-running verification.',
              },
              {
                role: 'reviewer',
                purpose: 'observation',
                transition: 'assignment_start',
                turn: 4,
                eventId: 'evt-rev-1',
                text: 'Scoped diff matches the plan.',
              },
            ],
          }
        : {}),
    };
  };
  const approvalDigest = `sha256:${'c'.repeat(64)}`;
  const approval = () => ({
    presentation: {
      requestVersion: 1,
      presentationDigest: approvalDigest,
      page: { pageCount: 1 },
      elements: {
        action: 'Approve repair plan',
        necessity: 'Required before edit',
        targets: ['src/calculator.py'],
        consequences: 'Risk: HIGH',
        verificationStatus: 'Pending verification',
      },
    },
    control: { mode: phase === 1 && !approved ? 'waiting' : 'approved', version: 1 },
    inspection: {
      presentationDigest: approvalDigest,
      requestVersion: 1,
      pages: ['{"action":"approve_fix_plan","target":"src/calculator.py"}'],
    },
  });
  const server = createServer(async (req, res) => {
    const url = req.url ?? '/';
    const send = body => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: body }));
    if (url === '/api/catalog') return send({ repositoryIds: ['calc'], checkSetIds: ['unit'] });
    if (url === '/api/experiments' && req.method === 'POST') {
      starts.push(1);
      phase = 1;
      return send(makeExp());
    }
    if (url === `/api/experiments/${expId}` && req.method === 'GET') return send(makeExp());
    if (url === `/api/experiments/${expId}/approval` && req.method === 'GET') return send(approval());
    if (url === `/api/experiments/${expId}/decision` && req.method === 'POST') {
      actions.push('approve');
      approved = true;
      return send({ outcome: 'ok', eventRef: 'dec-1' });
    }
    if (url === `/api/experiments/${expId}/directions` && req.method === 'POST') {
      actions.push('direction');
      return send({ id: expId, version: 2, receipt: { receiptRef: 'dir-1' }, experiment: makeExp() });
    }
    if (url === `/api/experiments/${expId}/continue` && req.method === 'POST') {
      actions.push('continue');
      phase = 2;
      return send(makeExp());
    }
    res.writeHead(404).end();
  });
  return { server, actions, starts };
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const results = [];
    for (const withCommentary of [true, false]) {
      const host = createControlledRepairHost(withCommentary);
      await new Promise(resolve => host.server.listen(0, '127.0.0.1', resolve));
      const ui = await startWorkspaceUiServer({ port: 0, standalone: true, targetUrl: `http://127.0.0.1:${host.server.address().port}`, token });
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(10000);
      page.on('pageerror', e => console.error('PAGEERROR', e));
      try {
        await page.goto(`${ui.url}/conversation/repair`);
        if (!(await page.locator('#conv-token-input').isVisible())) {
          await page.locator('#conv-operator summary').click();
        }
        await page.fill('#conv-token-input', token);
        await page.click('#conv-btn-token');
        await page.fill('#conv-prompt-input', 'Fix divide by zero');
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.selectOption('#conv-repair-repo', 'calc');
        await page.selectOption('#conv-repair-checkset', 'unit');
        await page.fill('#conv-repair-observed', 'ZeroDivisionError');
        await page.fill('#conv-repair-expected', 'Raise CalculationError');
        await page.click('#conv-submit-btn');

        await page.getByText('Review plan', { exact: true }).click();
        await page.locator('.approval-meta > summary').click();
        await page
          .getByText('Approval and control', { exact: true })
          .waitFor({ timeout: 5000 })
          .catch(async err => {
            console.error('THREAD_TEXT:', await page.locator('body').innerText());
            throw err;
          });
        // Assert no horizontal overflow at both desktop and narrow widths.
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `overflow at ${width}`);

        if (withCommentary) {
          await page.locator('.conv-commentary[data-role="investigator"]').waitFor();
          assert.equal(await page.locator('.conv-commentary img').count(), 0);
          // Premature success prose cannot produce a completed outcome badge.
          assert.equal(await page.getByText('Result: Completed', { exact: true }).count(), 0);
          assert.equal(await page.locator('.conv-commentary[data-role="coder"]').count(), 1);
          assert.equal(await page.locator('.conv-confirmed[data-role="assistant"]').count(), 2);
          await page.getByText('I will coordinate this repair and report confirmed updates here.').first().waitFor();
          await page.getByText('Paused for human approval before continuing.').first().waitFor();
        } else {
          assert.equal(await page.locator('.conv-commentary').count(), 0);
        }

        // Explicit approve + separate resume.
        await page.getByRole('button', { name: 'Approve Action', exact: true }).click();
        await page.getByRole('button', { name: 'Resume task', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Resume task', exact: true }).click();
        await page.getByText('Result: Completed', { exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `final overflow at ${width}`);

        if (withCommentary) {
          assert.equal(await page.locator('.conv-commentary[data-event-id="evt-inv-1"]').count(), 1);
          assert.equal(await page.locator('.conv-commentary[data-role="reviewer"]').count(), 1);
          await page.getByText('Confirmed outcome: completed.').first().waitFor();
        }
        // Diff disclosure works cleanly.
        await page.locator('.repair-result .conv-artifact summary').press('Enter');
        await page
          .getByText(/if b == 0/)
          .first()
          .waitFor();

        results.push({ starts: host.starts.length, actions: host.actions });
      } finally {
        await page.close();
        await ui.close();
        await new Promise(resolve => host.server.close(() => resolve()));
      }
    }
    assert.deepEqual(results[0], results[1], `owner actions/starts must match at ${width}`);
    console.log(width, 'commentary on/off identical owner actions', results[0]);
  }
} finally {
  await browser.close();
}
