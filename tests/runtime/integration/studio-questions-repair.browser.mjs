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
    const assessmentGate = Promise.withResolvers();
    const repairGate = Promise.withResolvers();
    let starts = 0;
    let reports = 0,
      latest;
    const intakeAnswers = [];
    let intake = false;
    let interrupted = false,
      accounting = false;
    const gate = Promise.withResolvers();
    let turns = 0,
      decisions = 0,
      changed = false;
    let mismatch = true,
      mode = 'waiting',
      status = 'waiting-approval',
      continued = 0;
    const experiment = () => ({
      id: 'exp',
      status,
      version: 2 + intakeAnswers.length,
      taskId: intake ? null : 'task',
      control: mode === 'waiting' ? null : { taskVersion: 1, controlVersion: 3 },
      approvalControlVersion: mismatch ? 3 : 2,
      ...(intake
        ? {
            answers: intakeAnswers,
            submission: {
              questions: ['q-reproduction', 'q-acceptance-criteria'].map((questionId, i) => ({ questionId, questionDigest: (i ? 'b' : 'a').repeat(64), text: i ? 'acceptance' : 'repro' })),
            },
          }
        : { workflowClarification: { questionId: 'clarify', questionDigest: digest, questions: [{ text: 'Which behavior?' }, { text: 'Which module?' }] } }),
      diff: { changedFiles: ['calc.py'], patch: '+return rounded' },
      milestones: continued
        ? ['patch_applied', 'verification_completed', 'review_completed', 'task_completed'].map(kind => ({ kind, outcome: 'success' }))
        : [{ kind: 'plan_proposed', outcome: 'info', summary: 'Round the total' }],
    });
    const host = createServer(async (req, res) => {
      const path = req.url;
      const send = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
      if (path === '/api/uc01/triage/issue') return send(latest);
      if (path === '/api/uc01/triage' || path === '/api/uc01/triage/issue/answers') {
        const answering = path.endsWith('/answers');
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        reports++;
        if (answering) {
          assert.equal(body.expectedVersion, 1);
          assert.equal(body.questionId, 'when');
          assert.deepEqual(body.answers, ['On checkout']);
        } else await assessmentGate.promise;
        const status = answering ? 'assessed' : 'needs-info';
        const dimension = { known: true, summary: 'Checkout impacted', evidenceIds: [] };
        latest = {
          triageId: 'issue',
          version: answering ? 2 : 1,
          status,
          outcome: {
            status,
            assessment: {
              provenance: 'mock',
              evidenceIds: [],
              assertions: [],
              questions: answering ? [] : [{ id: 'when', text: 'When does it fail?' }],
              classification: { value: 'bug' },
              destination: { value: 'investigate' },
              severity: { value: 'P2', functionality: dimension, affectedUsers: dimension, workaround: dimension },
            },
          },
        };
        return send(latest);
      }
      const session = { sessionId: 'session', sessionVersion: turns + 1, taskId: 'task', turnId: 'turn' + turns };
      if (path === '/api/uc02/capabilities') return send({ repositoryIds: ['repo'] });
      if (path === '/api/uc02/sessions' || path === '/api/uc02/sessions/session') return send(session);
      if (path === '/api/uc02/sessions/session/tasks' || path === '/api/uc02/sessions/session/tasks/task/turns') {
        turns++;
        return send({ ...session, operationId: 'op' + turns, status: 'accepted', stage: 'retrieval-started' });
      }
      if (path.startsWith('/api/uc02/operations/')) {
        await gate.promise;
        if (turns === 1 && req.headers['x-studio-wait']) return res.writeHead(503).end();
        if (accounting) return send({ ...session, operationId: 'op' + turns, status: 'accounting-pending' });
        if (interrupted) return send({ ...session, operationId: 'op' + turns, status: 'interrupted', result: null });
        return send({
          ...session,
          operationId: 'op' + turns,
          status: 'completed',
          result: {
            kind: 'answered',
            claims: [{ text: 'Controlled answer ' + turns, evidence: [{ evidenceId: 'issued', range: { startLine: 2, endLine: 4 } }] }],
            citations: [{ evidenceId: 'issued', path: 'src/a.py', range: { startLine: 2, endLine: 4 }, excerpt: 'return value' }],
          },
        });
      }
      if (path === '/api/catalog') return send({ repositoryIds: ['repo'], checkSetIds: ['checks'] });
      if (path === '/api/experiments') {
        if (intake && status === 'incomplete') {
          let body = '';
          for await (const part of req) body += part;
          const bug = JSON.parse(body).source.bugInput;
          assert.equal(bug.reproduction, 'Steps');
          assert.deepEqual(bug.acceptanceCriteria, ['Correct']);
          intake = false;
          status = 'waiting-approval';
          return send({ experiment: experiment() });
        }
        if (++starts > 1 && !intake) return res.writeHead(409).end(JSON.stringify({ ok: false, error: 'EXPERIMENT_ACTIVE' }));
        await repairGate.promise;
        mode = 'waiting';
        status = 'waiting-info';
        return send({ experiment: experiment() });
      }
      if (path === '/api/experiments/exp/answers') {
        let body = '';
        for await (const part of req) body += part;
        if (intake) {
          const answer = JSON.parse(body);
          assert.equal(answer.questionId, intakeAnswers.length ? 'q-acceptance-criteria' : 'q-reproduction');
          assert.deepEqual(answer.answers, [intakeAnswers.length ? 'Correct' : 'Steps']);
          intakeAnswers.push(answer);
          return send({ experiment: experiment() });
        }
        assert.deepEqual(JSON.parse(body).answers, ['Round up', 'Calendar']);
        status = 'waiting-approval';
        return send({ experiment: experiment() });
      }
      if (intake && path.endsWith('/directions')) {
        let body = '';
        for await (const part of req) body += part;
        const direction = JSON.parse(body);
        assert.equal(direction.kind, 'end');
        assert.equal(direction.expectedTaskVersion, 0);
        assert.equal(direction.expectedControlVersion, 0);
        status = 'incomplete';
        return send({ experiment: experiment(), receipt: { kind: 'direction' } });
      }
      if (intake && path.endsWith('/approval')) return res.writeHead(404).end();
      if (path === '/api/experiments/exp/directions') return send({ experiment: experiment(), receipt: { receiptRef: 'resume' } });
      if (path === '/api/experiments/exp/continue') {
        continued++;
        status = 'completed';
        return send({ experiment: experiment() });
      }
      if (path === '/api/experiments/exp') return send(experiment());
      if (path === '/api/experiments/exp/approval')
        return send(
          mode !== 'waiting'
            ? { control: { mode, version: 3 } }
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
        mode = decisions === 1 ? 'rejected' : 'runnable';
        return send({ outcome: decisions === 1 ? 'paused' : 'ok', eventRef: mode });
      }
      res.writeHead(404).end();
    });
    await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
    const targetUrl = 'http://127.0.0.1:' + host.address().port;
    let studio, page;
    try {
      studio = await startWorkspaceUiServer({ port: 0, token, targetUrl });
      page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const open = async path => {
        const origin = width === 1280 ? studio.url.replace('127.0.0.1', 'localhost') : studio.url;
        await page.goto(origin + path);
        if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
        await page.fill('#conv-token-input', token);
        await page.click('#conv-btn-token');
      };
      async function switchDuringAdmission(path, workflow, other) {
        const received = Promise.withResolvers();
        const release = Promise.withResolvers();
        await page.route(
          path,
          async route => {
            const response = await route.fetch();
            received.resolve();
            await release.promise;
            await route.fulfill({ response });
          },
          { times: 1 },
        );
        let timer;
        try {
          await page.click('#conv-submit-btn');
          await Promise.race([
            received.promise,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('Missing POST ' + path)), 12000);
            }),
          ]);
          await page.click('[data-conv-wf=' + other + ']');
          const admitted = page.waitForResponse(response => response.url().endsWith(path.slice(2)));
          release.resolve();
          await admitted;
          await page.click('[data-conv-wf=' + workflow + ']');
        } finally {
          clearTimeout(timer);
          release.resolve();
        }
      }
      try {
        await open('/conversation/triage');
        await page.click('#conv-submit-btn');
        assert.equal(reports, 0);
        await page.fill('#triage-repository', 'workspace');
        await page.fill('#triage-title', 'Booking failed');
        await page.fill('#conv-prompt-input', 'Overlap');
        await page.click('#conv-submit-btn');
        await page.locator('.tri-progress').filter({ hasText: 'Analyzing issue' }).waitFor();
        await page.locator('.conv-activity summary').click();
        await page.getByText(/Assessment submission observed/).waitFor();
        assessmentGate.resolve();
        await page.locator('#triage-question').waitFor();
        await page.fill('#conv-prompt-input', 'On checkout');
        await page.click('#conv-submit-btn');
        await page.getByText('Assessment recommendation').waitFor();
        await page.getByText('Severity and impact').last().waitFor();
        assert.equal(reports, 2);
        await page.click('[data-conv-wf=questions]');
        assert.equal(await page.inputValue('#conv-prompt-input'), '');
        await open(width === 1280 ? '/' : '/conversation/questions');
        for (let i = 1; i <= 2; i++) {
          await page.fill('#conv-prompt-input', 'Question ' + i);
          if (i === 1) {
            await switchDuringAdmission('**/api/conversations/questions', 'questions', 'repair');
            await page.getByText(/retrieval-started/).waitFor();
            assert.equal(await page.getByText('Controlled answer 1').count(), 0);
            gate.resolve();
          } else {
            await page.route('**/api/conversations/questions/session', route => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }), { times: 1 });
            await page.click('#conv-submit-btn');
            await page.getByText('Refresh session state').waitFor();
            assert.ok(await page.locator('#conv-submit-btn').isDisabled());
            await page.getByText('Refresh session state').click();
          }
          await page.getByText('Controlled answer ' + i).waitFor();
        }
        assert.equal(turns, 2);
        await page.locator('.rag-ref').last().click();
        assert.equal(await page.locator('#rag-panel .rag-line span').innerText(), 'return value');
        assert.equal(await page.locator('#rag-panel .rag-line i').innerText(), '2');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.keyboard.press('Escape');
        if (width === 1280) {
          const layout = async () =>
            page.evaluate(() =>
              ['.conv-sidebar', '#conv-thread', '.conv-composer:not(.hidden)'].map(selector => {
                const { x, width } = document.querySelector(selector).getBoundingClientRect();
                return [x, width];
              }),
            );
          const ask = await layout();
          for (const workflow of ['repair', 'approval', 'triage', 'recovery', 'review', 'questions']) {
            await page.locator('[data-conv-wf=' + workflow + ']').press('Enter');
            assert.deepEqual(await layout(), ask, workflow);
            const task = workflow === 'recovery' || workflow === 'review';
            assert.ok(await page.isVisible(task ? '#task-new' : '#rag-new'), workflow);
            const composer = page.locator('.conv-composer:not(.hidden)');
            assert.ok(await composer.getByRole('button', { name: /\S/ }).first().isVisible(), workflow);
            if (workflow !== 'questions') assert.equal(await page.locator('.rag-answer, .rag-recent').count(), 0);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), workflow);
          }
          assert.deepEqual([turns, reports, starts, decisions, continued], [2, 2, 0, 0, 0]);
          await page.getByText('Controlled answer 1').waitFor();
          assert.equal(await page.locator('.rag-answer').count(), 2);
        }
        await page.click('#rag-new');
        assert.equal(await page.locator('.rag-answer').count(), 0);
        await page.fill('#conv-prompt-input', 'Unsent draft');
        await page.click('.rag-recent');
        await page.click('#rag-new');
        assert.equal(await page.inputValue('#conv-prompt-input'), 'Unsent draft');
        await page.click('.rag-recent');
        assert.equal(await page.locator('.rag-answer').count(), 2);
        assert.equal(turns, 2);
        await page.getByText('src/a.py:2-4').first().press('Enter');
        await page.getByText('return value').first().waitFor();
        await page.keyboard.press('Escape');
        accounting = true;
        await page.route(
          '**/api/conversations/questions/session/tasks/task/turns',
          async route => {
            await route.fetch();
            await route.abort();
          },
          { times: 1 },
        );
        await page.fill('#conv-prompt-input', 'Recover this turn');
        await page.click('#conv-submit-btn');
        await page.getByText('Actions paused').waitFor();
        await page.getByText('Submitting is paused until the session state is refreshed. Requests are not retried automatically.').waitFor();
        await page.getByText('Refresh session state').click();
        await page.getByText('Accounting pending', { exact: true }).first().waitFor();
        assert.ok(await page.locator('#conv-submit-btn').isDisabled());
        accounting = false;
        await page.getByText('Refresh session state').click();
        await page.getByText('Controlled answer 3').waitFor();
        assert.equal(await page.getByText('Recover this turn').count(), 1);
        assert.equal(turns, 3);
        interrupted = true;
        await page.fill('#conv-prompt-input', 'Interrupted request');
        await page.click('#conv-submit-btn');
        await page.getByText('The question was interrupted before an answer was saved.').waitFor();
        await open('/conversation/repair?experimentId=exp');
        await page.getByText(/Inspect exact action/).press('Enter');
        await page.getByText('second page').waitFor();
        const approve = page.getByRole('button', { name: 'Approve Action' });
        assert.ok(await approve.isDisabled());
        mismatch = false;
        await page.getByRole('button', { name: 'Reload owner state' }).click();
        await page.getByText('Review plan').click();
        await page.locator('button:enabled').filter({ hasText: 'Approve Action' }).waitFor();
        changed = true;
        await page.getByRole('button', { name: 'Approve Action' }).click();
        await page.getByText(/Approval changed/).waitFor();
        assert.equal(decisions, 0);
        await page.getByRole('button', { name: 'Reload owner state' }).click();
        await page.getByText('Review plan').click();
        await page.getByRole('button', { name: 'Reject', exact: true }).click();
        await page.getByText('Revise task').waitFor();
        assert.equal(decisions, 1);
        assert.equal(continued, 0);
        await open('/conversation/repair');
        if (width === 1280) {
          await page.click('#conv-submit-btn');
          await page.getByText('What would you like to fix?').waitFor();
          await page.fill('#conv-prompt-input', 'Fix calculation');
          await page.click('#conv-submit-btn');
          await page.getByLabel('What happened?', { exact: true }).waitFor();
          await page.click('#conv-submit-btn');
          await page.getByRole('alert').getByText('What happened?', { exact: true }).waitFor();
          await page.fill('#conv-repair-observed', 'Incorrect');
          await page.click('#conv-submit-btn');
          await page.getByRole('alert').getByText('What did you expect?', { exact: true }).waitFor();
          assert.equal(starts, 0);
        }
        await page.fill('#conv-prompt-input', 'Fix calculation');
        if (!(await page.isVisible('#conv-repair-observed'))) await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.fill('#conv-repair-observed', 'Incorrect');
        await page.fill('#conv-repair-expected', 'Correct');
        await switchDuringAdmission('**/api/conversations/repairs', 'repair', 'questions');
        await page.getByText('Repair target: repo (checks)', { exact: true }).waitFor();
        await page.getByText('I will coordinate this repair and report confirmed updates here.').waitFor();
        await page.getByText('Request admitted', { exact: true }).first().waitFor({ state: 'attached' });
        assert.equal(starts, 1);
        await page.click('[data-conv-wf=questions]');
        await page.click('[data-conv-wf=repair]');
        repairGate.resolve();
        await page.getByLabel('Clarification answer 1').fill('Round up');
        assert.equal(starts, 1);
        if (width === 1280) {
          await page.getByText('Proposed plan: Round the total').waitFor();
          await page.getByText('+return rounded').waitFor();
          await page.click('#rag-new');
          assert.equal(await page.locator('.repair-result').count(), 0);
          assert.equal(await page.inputValue('#conv-repair-observed'), '');
          await page.locator('.rag-recent').press('Enter');
          await page.getByText('Repair experiment', { exact: true }).waitFor();
          await page.getByLabel('Clarification answer 1').fill('Round up');
          assert.equal(starts, 1);
          await page.fill('#conv-prompt-input', 'Refused replacement');
          if (!(await page.isVisible('#conv-repair-observed'))) await page.getByRole('button', { name: 'Continue', exact: true }).click();
          await page.fill('#conv-repair-observed', 'Incorrect');
          await page.fill('#conv-repair-expected', 'Correct');
        }
        await page.fill('#conv-prompt-input', 'Refused replacement');
        await page.click('#conv-submit-btn');
        await page
          .getByText(/EXPERIMENT_ACTIVE/)
          .first()
          .waitFor();
        await page.getByRole('button', { name: 'Reload owner state', exact: true }).waitFor();
        assert.equal(await page.getByLabel('Clarification answer 1').inputValue(), 'Round up');
        assert.equal(starts, 2);
        await page.getByRole('button', { name: 'Submit answer', exact: true }).click();
        await page.getByLabel('Clarification answer 2').fill('Calendar');
        await page.getByRole('button', { name: 'Submit answer', exact: true }).click();
        await page.getByText('Review plan').click();
        await approve.click();
        await page.getByText(/Approved. Select Resume task to continue/).waitFor();
        assert.equal(continued, 0);
        await open('/conversation/repair?experimentId=exp');
        await page.getByRole('button', { name: 'Resume task', exact: true }).click();
        await page.getByText('Result: Completed').waitFor();
        await page.getByText('Checks: Verification passed').waitFor();
        await page.getByText('Review: Review completed').waitFor();
        assert.equal(continued, 1);
        assert.equal(decisions, 2);
        if (width === 1280) {
          await page.click('#rag-new');
          const oldRepair = await page.locator('.rag-recent').elementHandle();
          await page.fill('#conv-prompt-input', 'Private draft');
          await page.click('[data-conv-wf=approval]');
          await page.fill('#experiment', 'exp');
          await page.getByRole('button', { name: 'Open approval' }).click();
          await page.getByText('Result: Completed').waitFor();
          assert.equal(await page.isVisible('#conv-prompt-input'), false);
          await page.click('#rag-new');
          assert.equal(await page.inputValue('#experiment'), '');
          const oldApproval = await page.locator('.rag-recent').elementHandle();
          await page.locator('.rag-recent').press('Enter');
          await page.getByText('Result: Completed').waitFor();
          await page.click('[data-conv-wf=repair]');
          assert.equal(await page.inputValue('#conv-prompt-input'), 'Private draft');
          await page.fill('#conv-token-input', 'different-operator');
          await page.click('#conv-btn-token');
          assert.equal(await page.inputValue('#conv-prompt-input'), '');
          assert.equal(await page.locator('.rag-recent, .repair-result').count(), 0);
          await page.fill('#conv-prompt-input', 'New operator draft');
          await oldRepair.evaluate(button => button.click());
          assert.equal(await page.inputValue('#conv-prompt-input'), 'New operator draft');
          await page.click('[data-conv-wf=approval]');
          assert.equal(await page.locator('.rag-recent').count(), 0);
          await oldApproval.evaluate(button => button.click());
          assert.equal(await page.inputValue('#experiment'), '');
          assert.deepEqual([starts, decisions, continued], [2, 2, 1]);
        }
        intake = true;
        status = 'waiting-info';
        mode = 'waiting';
        await open('/conversation/repair');
        await page.fill('#conv-prompt-input', 'Fix calculation');
        if (!(await page.isVisible('#conv-repair-observed'))) await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.fill('#conv-repair-observed', 'Incorrect');
        await page.fill('#conv-repair-expected', 'Correct');
        await page.click('#conv-submit-btn');
        for (const [label, value] of [
          ['repro', 'Steps'],
          ['acceptance', 'Correct'],
        ]) {
          await page.getByText(label, { exact: true }).waitFor();
          await page.getByLabel('Clarification answer', { exact: true }).fill(value);
          await page.getByRole('button', { name: 'Submit answer', exact: true }).click();
        }
        await page.getByText('Submit answer').waitFor({ state: 'detached' });
        assert.equal(intakeAnswers.length, 2);
        assert.equal(await page.getByRole('button', { name: 'Resume task', exact: true }).count(), 0);
        assert.equal(await page.isDisabled('#conv-submit-btn'), true);
        if (width === 390) {
          // The last clarification can still be streaming. Interrupt only the end-intake activity.
          await page.route(
            '**/api/conversations/repairs/exp/continue',
            async route => {
              const response = await route.fetch();
              assert.equal(route.request().postDataJSON().kind, 'end');
              const { activityId } = (await response.json()).result;
              assert.ok(activityId);
              await page.route('**/api/activity/' + encodeURIComponent(activityId) + '*', stream => stream.fulfill({ status: 410 }), { times: 1 });
              await route.fulfill({ response });
            },
            { times: 1 },
          );
        }
        await page.getByRole('button', { name: 'End intake and edit', exact: true }).click();
        if (width === 390) {
          await page.getByText('Stream Interrupted', { exact: true }).waitFor();
          assert.equal(await page.getByText('End intake and edit').isDisabled(), true);
          await page.getByRole('button', { name: 'Reload owner state', exact: true }).click();
        }
        await page.getByText('Result: Incomplete').waitFor();
        assert.equal(await page.inputValue('#conv-prompt-input'), 'Fix calculation');
        assert.equal(continued, 1);
        assert.equal(intake, true);
        await page.click('#conv-submit-btn');
        await page.getByText('Repair progress: Waiting for approval').waitFor();
        assert.equal(intake, false);
        status = 'waiting-info';
        mode = 'runnable';
        await open('/conversation/repair?experimentId=exp');
        await page.getByText('Submit answer').waitFor();
        await page.getByText(/No pending approval/).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Resume task', exact: true }).count(), 0);
        assert.equal(continued, 1);
        await open('/conversation/questions');
        await page.fill('#conv-prompt-input', 'x'.repeat(33000));
        const invalid = page.waitForResponse('**/api/conversations/questions');
        await switchDuringAdmission('**/api/conversations/questions', 'questions', 'repair');
        assert.equal((await invalid).status(), 400);
        await page
          .getByRole('alert')
          .getByText(/INVALID_INPUT/)
          .waitFor();
        assert.equal((await page.inputValue('#conv-prompt-input')).length, 33000);
        await page.route('**/api/conversations/questions', route => route.abort());
        await page.fill('#conv-prompt-input', 'Dropped request');
        await page.click('#conv-submit-btn');
        await page
          .getByText(/Submission outcome unknown/)
          .first()
          .waitFor();
        await page.click('[data-conv-wf=repair]');
        await page.click('[data-conv-wf=questions]');
        assert.ok(await page.locator('#conv-submit-btn').isDisabled());
        assert.equal(turns, 4);
        assert.deepEqual(errors, []);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        console.log('PASS', width);
      } catch (error) {
        console.error(errors, await page.locator('body').innerText());
        throw error;
      }
    } finally {
      gate.resolve();
      repairGate.resolve();
      assessmentGate.resolve();
      await Promise.all([page?.close(), studio?.close(), new Promise(resolve => host.close(resolve))]);
    }
  }
} finally {
  await browser.close();
}
