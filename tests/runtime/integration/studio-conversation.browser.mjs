/** Run with Playwright and Google Chrome available to Node. Uses only loopback controlled owners. */
import { finishRepairProgress, observeRepair, withRepairProgress } from '../../../src/runtime/repair-progress.ts';
import { observeInvocation } from '../../../src/runtime/repair-tools.ts';
import { observeCommentary } from '../../../src/runtime/repair-commentary.ts';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const startOverlap = Promise.withResolvers();
    const appendRead = Promise.withResolvers();
    const truncate = Promise.withResolvers();
    const finishPlan = Promise.withResolvers();
    const releasePlan = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const late = Promise.withResolvers();
    const previousOperator = Promise.withResolvers();
    let mutations = 0,
      paused = true;
    const token = 'controlled-studio-token';
    const reports = [],
      recoveryCalls = [];
    let issue,
      reads = 0;
    const owner = createServer(async (req, res) => {
      const reply = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
      if (req.url === '/api/catalog') return reply({ repositoryIds: ['calc'], checkSetIds: ['unit'] });
      if (req.url === '/api/experiments' || req.url === '/api/experiments/repair1') {
        if (req.method === 'POST') {
          const commentary = [];
          await withRepairProgress(req, res, async admit => {
            admit('repair1');
            await observeCommentary(
              'run1',
              event => commentary.push(event),
              async tracker => {
                tracker.assign('investigator', 'assignment_start');
                await releasePlan.promise;
                tracker.onProposal({ role: 'investigator', proposalKind: 'inspect', commentary: { purpose: 'observation', text: 'The denominator can be zero.' } });
                tracker.assign('coder', 'assignment_start');
                tracker.assign('reviewer', 'assignment_start');
                tracker.confirmed('revision_requested');
                tracker.assign('coder', 'assignment_start');
                tracker.onProposal({ role: 'coder', proposalKind: 'propose-patch' });
                observeRepair('verification_1_fail');
                tracker.confirmed('verification_failed');
                await observeInvocation('read-file', async () => {}, 'runtime');
                const crossing = observeInvocation('search-code', async () => {}, 'runtime');
                tracker.onProposal({ role: 'coder', proposalKind: 'propose-patch', commentary: { purpose: 'direction_change', text: 'I will validate the divisor before rounding.' } });
                await crossing;
                const tool = (name, role = 'coder') => observeInvocation(name, async () => 'private result', role);
                await tool('read-file');
                await tool('read-file');
                await tool('search-code');
                await assert.rejects(
                  observeInvocation(
                    'run-check',
                    async () => {
                      throw new Error('private diagnostic');
                    },
                    'coder',
                  ),
                );
                await tool('run-check');
                await startOverlap.promise;
                void observeInvocation('run-command', () => finishPlan.promise, 'coder');
                await tool('run-check');
                await tool('read-file', 'runtime');
                await tool('read-file');
                await appendRead.promise;
                await tool('read-file');
                await truncate.promise;
                await tool('inspect-diff');
                await tool('read-file');
                await tool('apply-patch');
                await tool('read-file');
                for (let i = 0; i < 115; i++) {
                  await tool('list-dir');
                  if (i % 10 === 0) await new Promise(resolve => setTimeout(resolve, 10));
                }
                await finishPlan.promise;
              },
            );
          });
          const result = { id: 'repair1', version: 1, status: 'waiting-approval', milestones: [], commentary };
          if (!finishRepairProgress(res, 200, { ok: true, result })) reply(result);
          return;
        }
        return reply({ id: 'repair1', version: 1, status: 'waiting-approval', milestones: [] });
      }
      const send = () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: issue }));
      if (req.url === '/api/uc01/triage/booking' && req.method === 'GET') {
        reads++;
        return send();
      }
      if (req.method !== 'POST' || !['/api/uc01/triage', '/api/uc01/triage/booking/answers'].includes(req.url)) return res.writeHead(404).end();
      let raw = '';
      for await (const chunk of req) raw += chunk;
      reports.push(JSON.parse(raw));
      const answering = req.url.endsWith('/answers');
      const status = answering ? 'assessed' : 'needs-info';
      const impact = { known: true, summary: 'Checkout blocked', evidenceIds: ['report'] };
      issue = {
        triageId: 'booking',
        version: answering ? 2 : 1,
        status,
        citations: [{ id: 'report', kind: 'reporter' }],
        outcome: {
          status,
          assessment: {
            provenance: 'mock',
            uncertainties: [],
            repositoryId: 'workspace',
            classification: { value: 'defect', assertionIds: ['a1'] },
            severity: { value: 'P2', functionality: impact, affectedUsers: impact, workaround: impact },
            destination: { value: 'uc03-repair', assertionIds: ['a1'] },
            evidenceIds: ['report'],
            assertions: [{ id: 'a1', text: 'Checkout failed', basis: 'fact', evidenceIds: ['report'] }],
            questions: answering ? [] : [{ id: 'when', reason: 'Impact', text: 'When does this happen?' }],
          },
        },
      };
      send();
    });
    await new Promise(resolve => owner.listen(0, '127.0.0.1', resolve));
    const server = await startWorkspaceUiServer({
      port: 0,
      standalone: true,
      targetUrl: 'http://127.0.0.1:' + owner.address().port,
      token,
      studio: {
        recovery: async ({ taskId, action, version }) => {
          recoveryCalls.push([taskId, action]);
          if (taskId === 'slow') {
            await late.promise;
            return { summary: 'Late task', details: [], version: '2', actions: [] };
          }
          if (action === 'resume') {
            assert.equal(version, '1');
            mutations++;
            paused = false;
          }
          if (action === 'pause') paused = true;
          return {
            summary: paused ? 'Paused' : 'Running',
            details: [...(action === 'compact' ? ['One completed step'] : []), 'Task a · Run ' + (mutations ? 'two' : 'one'), '<img src=x onerror=alert()>'],
            actions: paused ? ['resume'] : ['pause', 'compact'],
            version: '1',
          };
        },
        reviewHost: {
          async current(taskId) {
            if (taskId === 'previous') await previousOperator.promise;
            await gate.promise;
            const version = 'v1',
              ref = 'evidence-12';
            return {
              taskId,
              version,
              verified: true,
              authorizedRefs: [ref],
              review: {
                taskId,
                version,
                status: taskId === 'accepted' ? 'accepted' : taskId === 'failed' ? 'failed' : 'findings',
                evidenceRefs: [ref],
                findings: taskId === 'accepted' ? [] : [{ severity: 'warning', line: 12, evidenceRef: ref }],
              },
            };
          },
        },
      },
    });
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const assertFits = async () => {
      assert.deepEqual(
        await page.evaluate(() => {
          const controls = document.querySelectorAll('button, input, textarea, summary, [role=status], .conv-badge');
          return [...controls]
            .filter(el => {
              const rect = el.getBoundingClientRect();
              return rect.width && (rect.left < 0 || rect.right > innerWidth);
            })
            .map(el => el.id || el.textContent);
        }),
        [],
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    const visible = text => page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
    try {
      // Deliver actual server frames in fragments and replay the first observation.
      await page.addInitScript(() => {
        const request = window.fetch;
        window.fetch = async (...args) => {
          const response = await request(...args);
          if (!response.url.includes('/api/activity/') || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
          let pending = '';
          const body = response.body
            .pipeThrough(new TextDecoderStream())
            .pipeThrough(
              new TransformStream({
                transform(chunk, out) {
                  pending += chunk;
                  let end;
                  while ((end = pending.indexOf('\n\n')) >= 0) {
                    let frame = pending.slice(0, end + 2);
                    // Browser-only defensive cases. The current host has no explicit cancellation or unknown phase.
                    if (frame.includes('"operation":"inspect-diff"')) frame = frame.replace('"phase":"end"', '"phase":"cancelled"');
                    if (frame.includes('"operation":"apply-patch"')) frame = frame.replace('"phase":"end"', '"phase":"unknown"');
                    pending = pending.slice(end + 2);
                    out.enqueue(frame.slice(0, 6));
                    out.enqueue(frame.slice(6));
                    if (frame.includes('Assigned to Investigator.')) window.heartbeat = () => out.enqueue(': heartbeat\n\n');
                    if (frame.startsWith('id: 1\n') || frame.includes('Repository activity')) out.enqueue(frame);
                  }
                },
              }),
            )
            .pipeThrough(new TextEncoderStream());
          return new Response(body, { headers: response.headers, status: response.status });
        };
      });
      await page.goto(new URL('/', server.url).href);
      await visible('Controlled data');
      assert.equal(await page.getByLabel('Verified version').isVisible(), false);
      const navigation = page.getByRole('navigation', { name: 'Workflow navigation' });
      assert.deepEqual(await navigation.getByRole('button').allTextContents(), ['Ask codebase', 'Triage issue', 'Fix bug', 'Inspect approval', 'Task recovery', 'Verified review']);
      assert.equal(await button('Ask codebase').getAttribute('aria-pressed'), 'true');
      const inspector = page.locator('#conv-inspector summary');
      await inspector.press('Enter');
      await page
        .locator('#conv-inspector-body')
        .getByText(/questions/i)
        .waitFor();
      await inspector.press('Space');
      assert.equal(await page.locator('#conv-inspector-body').isVisible(), false);
      assert.equal(await page.getByLabel('Operator token').isVisible(), false);
      const access = page.locator('#conv-operator summary');
      await access.press('Enter');
      assert.ok(await page.getByLabel('Operator token').isVisible());
      await page.getByLabel('Operator token').fill(token);
      await button('Apply token').click();
      await access.press('Space');
      assert.equal(await page.getByLabel('Operator token').isVisible(), false);
      const theme = page.getByLabel('Giao diện');
      const background = () => page.locator('.conv-composer:not(.hidden)').evaluate(el => getComputedStyle(el).backgroundColor);
      const light = await background();
      await theme.selectOption('obsidian');
      assert.notEqual(await background(), light);
      await page.reload();
      assert.equal(await theme.inputValue(), 'obsidian');
      await theme.selectOption('paper');
      await access.click();
      await page.getByLabel('Operator token').fill(token);
      await button('Apply token').click();
      await access.click();
      const shellLayout = () =>
        page.evaluate(() =>
          ['.conv-brand', '.conv-nav', '#conv-operator summary', '.conv-thread', '.conv-composer:not(.hidden)'].map(selector => {
            const element = document.querySelector(selector);
            const { x, y, width } = element.getBoundingClientRect();
            return [x, width, selector.includes('conv-') && !element.closest('aside') ? getComputedStyle(element).borderRadius : y + window.scrollY];
          }),
        );
      const questionLayout = await shellLayout();
      await button('Fix bug').click();
      await page.fill('#conv-repair-repo', 'calc');
      await page.fill('#conv-repair-checkset', 'unit');
      await page.fill('#conv-repair-observed', 'ZeroDivisionError');
      await page.fill('#conv-repair-expected', 'Reject zero');
      await page.fill('#conv-prompt-input', 'Fix division');
      await page.click('#conv-submit-btn');
      const objective = page.locator('.conv-confirmed[data-transition="assignment_start"]');
      await objective.waitFor();
      assert.match(await objective.innerText(), /Investigate the reported bug/);
      const clock = page.locator('.repair-wait');
      await page.waitForFunction(() => /[1-9]\d*s since/.test(document.querySelector('.repair-wait')?.textContent));
      const elapsed = Number((await clock.innerText()).match(/(\d+)s since/)[1]);
      await page.evaluate(() => window.heartbeat());
      await page.waitForFunction(() => /[2-9]\d*s since/.test(document.querySelector('.repair-wait')?.textContent));
      assert.ok(Number((await clock.innerText()).match(/(\d+)s since/)[1]) >= elapsed);
      assert.equal(await clock.count(), 1);
      assert.equal(await objective.count(), 1);
      await assertFits();
      releasePlan.resolve();
      await visible('I will validate the divisor before rounding.');
      const messages = page.locator('.conv-commentary-text');
      assert.deepEqual((await messages.allTextContents()).slice(2), [
        'The denominator can be zero.',
        'Handed off to Coder. Prepare the patch.',
        'Handed off to Reviewer. Review the verified patch.',
        'Review requested changes to the patch.',
        'Handed off to Coder. Address the review findings.',
        'The Coder is responding to review feedback.',
        'Verification check failed; awaiting next step.',
        'I will validate the divisor before rounding.',
      ]);
      await assertFits();
      const history = await page.locator('.repair-steps').innerText();
      assert.match(history, /Review requested changes[\s\S]+Verification check 1 .* failed[\s\S]+I will validate the divisor/);
      const groups = page.locator('.repair-steps .tool-success');
      const initial = ['Runtime · 1 read', 'Runtime · 1 search'];
      await groups.nth(3).waitFor();
      await visible('Coder · Running check · failed');
      assert.deepEqual(await groups.locator('summary').allTextContents(), [...initial, 'Coder · 2 reads, 1 search', 'Coder · 1 check']);
      assert.equal(await groups.locator('li:visible').count(), 0);
      assert.match(await page.locator('.repair-steps').innerText(), /Runtime · 1 read[\s\S]+I will validate the divisor[\s\S]+Runtime · 1 search/);
      const first = groups.nth(2).locator('summary');
      await first.press('Enter');
      assert.deepEqual(await groups.locator('li:visible').allTextContents(), ['Reading file', 'Reading file', 'Searching code']);
      assert.doesNotMatch(await page.locator('.repair-steps').textContent(), /private result|private diagnostic/);
      await first.press('Space');
      assert.equal(await groups.locator('li:visible').count(), 0);
      startOverlap.resolve();
      const current = groups.last().locator('summary');
      await groups.nth(6).waitFor();
      assert.deepEqual(await groups.locator('summary').allTextContents(), [...initial, 'Coder · 2 reads, 1 search', 'Coder · 1 check', 'Coder · 1 check', 'Runtime · 1 read', 'Coder · 1 read']);
      await visible('Coder · Running command · running');
      const timer = page.locator('.tool-history summary');
      await page.waitForFunction(() => /Running command · [1-9]\d*s/.test(document.querySelector('.tool-history summary')?.textContent));
      const seconds = Number((await timer.innerText()).match(/(\d+)s/)[1]);
      await current.press('Enter');
      appendRead.resolve();
      await visible('Coder · 2 reads');
      assert.ok(await current.evaluate(el => el === document.activeElement && el.parentElement.open));
      assert.ok(Number((await timer.innerText()).match(/(\d+)s/)[1]) >= seconds);
      await assertFits();
      await page.keyboard.press('Space');
      assert.equal(await groups.locator('li:visible').count(), 0);
      truncate.resolve();
      await visible('Coder · Inspecting diff · cancelled');
      await visible('Coder · Applying patch · outcome unknown');
      await visible('Partial history');
      assert.equal(await groups.count(), 9);
      await visible('Coder · Running command · outcome unknown');
      finishPlan.resolve();
      await visible('Paused for human approval before continuing.');
      assert.equal(await messages.count(), 11);
      assert.equal(await page.locator('.conv-commentary .conv-tag:text-is("Update")').count(), 1);
      assert.doesNotMatch((await clock.allTextContents()).join(''), /\d+s since/);
      await button('Triage issue').press('Enter');
      assert.deepEqual(await shellLayout(), questionLayout);
      await page.getByLabel('Admitted repository ID').fill('workspace');
      await page.getByLabel('Issue title').fill('   ');
      await page.getByLabel('Issue description').fill('Booking unavailable');
      await button('Assess issue').click();
      await visible('Repository, title and issue description are required.');
      assert.equal(await page.getByLabel('Issue description').inputValue(), 'Booking unavailable');
      assert.equal(reports.length, 0);
      await page.getByLabel('Issue title').fill('Booking failed');
      await button('Assess issue').click();
      await page.getByLabel('Clarification answer').fill('On checkout');
      await button('Send answer').click();
      await visible('Assessment recommendation');
      await visible('Evidence: report');
      assert.equal(reports.length, 2);
      assert.equal(reports[1].expectedVersion, 1);
      assert.equal(reports[1].questionId, 'when');
      assert.deepEqual(reports[1].answers, ['On checkout']);
      await assertFits();
      await page.locator('#rag-new').click();
      assert.equal(await page.getByLabel('Issue description').inputValue(), '');
      const beforeReopen = reads;
      await page
        .locator('#rag-history')
        .getByRole('button', { name: /Booking failed/ })
        .press('Enter');
      await visible('Assessment recommendation');
      assert.equal(reads, beforeReopen + 1);
      assert.equal(reports.length, 2);
      await button('Task recovery').click();
      assert.deepEqual(await shellLayout(), questionLayout);
      await visible('Khôi phục tác vụ');
      await visible('Nhập mã tác vụ để xem trạng thái và các thao tác có thể thực hiện.');
      await assertFits();
      await page.getByLabel('Task ID').fill('   ');
      await button('Inspect task').click();
      await visible('Complete the selection.');
      await page.getByLabel('Task ID').fill('a');
      await button('Inspect task').click();
      await visible('Paused');
      await visible('Trạng thái tác vụ');
      assert.ok(await page.getByLabel('Task ID').evaluate(el => el === document.activeElement));
      await page.locator('#conv-thread summary').first().press('Enter');
      await visible('Request admitted');
      assert.equal(await page.getByText('Request admitted').count(), 1);
      assert.equal(await page.locator('img').count(), 0);
      await button('Resume').click();
      await visible('Task a · Run two');
      assert.equal(await page.getByText('Task a · Run one', { exact: true }).isVisible(), false);
      assert.equal(mutations, 1);
      assert.ok(await page.getByLabel('Task ID').evaluate(el => el === document.activeElement));
      await button('Compact').click();
      await visible('One completed step');
      await button('Pause').click();
      await button('Resume').waitFor();
      assert.equal(paused, true);
      await button('＋ Đoạn chat mới').click();
      assert.equal(await page.getByLabel('Task ID').inputValue(), '');
      await page.locator('#task-history').getByRole('button', { name: 'a', exact: true }).click();
      await button('Resume').waitFor();
      assert.equal(mutations, 1);
      assert.equal(paused, true);
      const stale = await button('Resume').elementHandle();
      await page.getByLabel('Task ID').fill('slow');
      await stale.evaluate(el => el.click());
      assert.deepEqual(
        recoveryCalls.filter(([, action]) => action !== 'inspect'),
        [
          ['a', 'resume'],
          ['a', 'compact'],
          ['a', 'pause'],
        ],
      );
      assert.equal(await page.locator('#conv-prompt-input').isVisible(), false);
      await button('Inspect task').click();
      await visible('Checking task state…');
      await button('Verified review').click();
      await visible('Đánh giá phiên bản');
      await button('＋ Đoạn chat mới').waitFor();
      assert.deepEqual(await shellLayout(), questionLayout);
      await visible('Chỉ đọc');
      late.resolve();
      await page.getByLabel('Task ID').fill('a');
      await page.getByLabel('Verified version').fill('v1');
      await button('Inspect review').click();
      await visible('Checking verified review…');
      await page.locator('#conv-thread summary').press('Enter');
      gate.resolve();
      await visible('Changes requested');
      await visible('Phát hiện và bằng chứng');
      await visible('Evidence: evidence-12');
      assert.ok(
        await page
          .locator('#conv-thread summary')
          .first()
          .evaluate(el => el === document.activeElement),
      );
      await assertFits();
      await page.getByLabel('Verified version').fill('v2');
      await button('Inspect review').click();
      await visible('Review unavailable');
      assert.equal(await page.getByText('Changes requested').count(), 0);
      assert.equal(await page.getByText('Evidence: evidence-12').count(), 0);
      await page.getByLabel('Verified version').fill('v1');
      await button('Inspect review').click();
      await visible('warning at line 12 (evidence-12)');
      assert.equal(await page.getByText('Late task').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const [taskId, summary] of [
        ['accepted', 'Review accepted'],
        ['failed', 'Review failed'],
      ]) {
        await page.getByLabel('Task ID').fill(taskId);
        await button('Inspect review').click();
        await visible(summary);
      }
      await button('Triage issue').click();
      await visible('Assessment recommendation');
      await button('Verified review').click();
      await page.locator('#task-history').getByRole('button', { name: 'a · v1' }).press('Enter');
      await visible('warning at line 12 (evidence-12)');
      assert.equal(await page.locator('#conv-prompt-input').isVisible(), false);
      assert.deepEqual(recoveryCalls.at(-1), ['slow', 'inspect']);
      assert.equal(mutations, 1);
      await page.getByLabel('Task ID').fill('previous');
      await button('Inspect review').click();
      await visible('Checking verified review…');
      await access.click();
      await page.getByLabel('Operator token').fill('different-operator');
      await button('Apply token').click();
      previousOperator.resolve();
      assert.equal(await page.locator('#task-history button').count(), 0);
      assert.equal(await page.getByLabel('Task ID').inputValue(), '');
      assert.equal(await page.getByLabel('Verified version').inputValue(), '');
      await page.getByLabel('Task ID').fill('a');
      await page.getByLabel('Verified version').fill('v1');
      await button('Inspect review').click();
      await visible('Request refused. Check the selection and operator access.');
      await assertFits();
      assert.equal(await page.getByText('Changes requested').count(), 0);
      assert.ok(!(await page.content()).includes(token));
      await page.getByLabel('Operator token').fill(token);
      await button('Apply token').click();
      await page.getByLabel('Task ID').fill('a');
      await page.getByLabel('Verified version').fill('v1');
      await page.route('**/api/activity/*', route => route.fulfill({ contentType: 'text/event-stream', body: 'id: 1\ndata: {}\n\n' }));
      await button('Inspect review').click();
      await visible('Invalid activity. Inspect current state again.');
      assert.equal(await page.locator('#actions button').count(), 0);
      await page.evaluate(() => {
        const request = window.fetch,
          schedule = window.setTimeout;
        window.observed = { delays: [], posts: 0 };
        window.setTimeout = (fn, delay) => {
          window.observed.delays.push(delay);
          return schedule(fn, 0);
        };
        window.fetch = (url, options) => {
          if (options.method === 'POST') {
            window.observed.posts++;
            return request(url, options);
          }
          return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
        };
      });
      await button('Inspect review').click();
      await visible('Connection interrupted. Inspect current state before trying again.');
      assert.deepEqual(await page.evaluate(() => window.observed), { delays: [45000, 1000, 45000, 2000, 45000, 4000, 45000], posts: 1 });
      assert.deepEqual(errors, []);
      console.log('Passed Studio journey at ' + width);
    } catch (error) {
      console.log(await page.locator('body').innerText(), errors, reports.length, reads, recoveryCalls);
      throw error;
    } finally {
      releasePlan.resolve();
      startOverlap.resolve();
      appendRead.resolve();
      truncate.resolve();
      finishPlan.resolve();
      previousOperator.resolve();
      gate.resolve();
      late.resolve();
      await page.close();
      await server.close();
      await new Promise(resolve => owner.close(resolve));
    }
  }
} finally {
  await browser.close();
}
