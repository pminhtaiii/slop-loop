/** Run with Playwright and Google Chrome available to Node. Uses only loopback controlled owners. */
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { finishRepairProgress, observeRepair, withRepairProgress } from '../../../src/runtime/repair-progress.ts';
import { observeInvocation } from '../../../src/runtime/repair-tools.ts';
import { observeCommentary, observeSpecialist } from '../../../src/runtime/repair-commentary.ts';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createDeepSeekTransport } from '../../../src/foundation/deepseek-transport.ts';
import { STREAM_REVIEW_PROMPT } from '../../../src/foundation/deepseek-review-profile.ts';
import { GROQ_ENDPOINT } from '../../../src/foundation/groq.ts';
import { GEMINI_ENDPOINT } from '../../../src/foundation/gemini.ts';
import { buildTransportPayload, executeTransport } from '../../../src/foundation/model.ts';
import { createRuntimeReviewer, reviewerContextDigest } from '../../../src/foundation/reviewer.ts';
import { parseCoderProposalWithCommentary } from '../../../src/uc03/agent-proposal.ts';
import { repairUsesVietnamese } from './studio-intake-fixture.ts';
import { createFixtureBugTask, createFixtureProviderRequest, createFixtureTaskState, createFixtureProviderAdmissionContextV02 } from '../support/uc03/port-fixtures.ts';

const navigationLabels = {
  questions: ['Ask codebase', 'Hỏi về mã nguồn'],
  triage: ['Triage issue', 'Phân tích vấn đề'],
  repair: ['Fix bug', 'Sửa lỗi'],
  approval: ['Inspect approval', 'Phê duyệt'],
  recovery: ['Task recovery', 'Khôi phục tác vụ'],
  review: ['Verified review', 'Đánh giá mã nguồn'],
};
const locale = process.env.STUDIO_BROWSER_LABELS ?? 'auto';
assert.ok(['auto', 'base', 'vi-fixture', 'vi'].includes(locale), 'Select a known Studio label contract');
const shellNames = {
  navigation: ['Workflow navigation', 'Điều hướng chức năng'],
  token: ['Operator token (memory only)', 'Mã truy cập (chỉ lưu trong bộ nhớ)'],
  applyToken: ['Apply token', 'Áp dụng'],
  task: ['Task ID', 'Mã tác vụ'],
  version: ['Verified version', 'Phiên bản đã xác minh'],
};
const taskLabels = new Map([
  ['Inspect task', 'Tra cứu tác vụ'],
  ['Inspect review', 'Xem đánh giá'],
  ['Resume', 'Tiếp tục'],
  ['Compact', 'Rút gọn ngữ cảnh'],
  ['Pause', 'Tạm dừng'],
  ['Task a · Run one', 'a · Lượt chạy one'],
  ['Task a · Run two', 'a · Lượt chạy two'],
  ['Nhập mã tác vụ để xem trạng thái và các thao tác có thể thực hiện.', 'Lấy mã tác vụ từ kết quả công việc hoặc hỏi bên quản lý tác vụ, rồi nhập bên dưới để xem trạng thái.'],
  ['Complete the selection.', 'Nhập đủ thông tin tra cứu.'],
  ['Request admitted', 'Đã tiếp nhận yêu cầu'],
  ['Checking task state…', 'Đang tra cứu trạng thái…'],
  ['Checking verified review…', 'Đang tra cứu đánh giá…'],
  ['Changes requested', 'Cần chỉnh sửa'],
  ['Review unavailable', 'Không thể xem đánh giá'],
  ['Review accepted', 'Đánh giá đã chấp nhận'],
  ['Review failed', 'Đánh giá thất bại'],
  ['Request refused. Check the selection and operator access.', 'Yêu cầu bị từ chối. Kiểm tra thông tin và quyền vận hành.'],
  ['Invalid activity. Inspect current state again.', 'Tiến trình không hợp lệ. Hãy tra cứu lại trạng thái hiện tại.'],
  ['Connection interrupted. Inspect current state before trying again.', 'Kết nối bị gián đoạn. Hãy tra cứu trạng thái trước khi thử lại.'],
]);

function scripted(role, first, second, inspect = false, liveStreaming = false, groq = false) {
  const modelId = groq ? 'openai/gpt-oss-120b' : 'gemini-3.5-flash-lite';
  const review = role === 'reviewer';
  const task = createFixtureBugTask();
  const diff = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1 @@\n-old\n+new\n';
  const digest = task.initialRevisionDigest;
  const request = createFixtureProviderRequest({
    providerRequestId: 'req-' + role + (inspect ? '-inspect' : ''),
    runId: 'run1',
    modelId,
    role: review ? 'reviewer' : 'coder',
    purpose: review ? 'final-review' : role === 'coder' ? 'propose-patch' : 'propose-plan',
    maxInputTokens: 16384,
    maxBillableTokens: 20000,
    maxCostUsd: 1,
    ...(review ? { contextDigest: reviewerContextDigest(task, diff, [], digest, { runId: 'run1', expectedTaskStateVersion: 1 }) } : {}),
  });
  const admission = createFixtureProviderAdmissionContextV02({ providerRequest: request, role: 'reviewer', runnableNode: 'Review', runId: 'run1' });
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  let calls = 0,
    aborted = false;
  const transport = createDeepSeekTransport({
    endpoint: groq ? GROQ_ENDPOINT : GEMINI_ENDPOINT,
    apiKey: 'controlled-test-key',
    controlledStreaming: !liveStreaming,
    liveStreaming,
    reviewPrompt: { ...STREAM_REVIEW_PROMPT, maxResponseBytes: 32768, maxOutputBytes: 8192 },
    pricing: { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 },
    fetch: async (_, init) => {
      calls++;
      assert.equal(JSON.parse(init.body).stream, true);
      return new Response(readable);
    },
  });
  const write = data => writer.write(Buffer.from('data: ' + data + '\n\n'));
  const send = (content, finish_reason = null) => write(JSON.stringify({ model: modelId, choices: [{ index: 0, delta: { content, reasoning_content: 'private diagnostic' }, finish_reason }] }));
  const settled = Promise.withResolvers();
  return {
    role,
    get calls() {
      return calls;
    },
    first,
    second,
    send,
    settled,
    async abort() {
      aborted = true;
      await writer.abort(new Error('cancelled'));
      await settled.promise;
    },
    async finish() {
      await send(
        inspect
          ? '"},"kind":"inspect","proposalId":"p1","operation":"read_file","args":{"path":"src/calculator.py"}}'
          : review
            ? '"},"status":"accepted","findings":[]}'
            : role === 'coder'
              ? '"},"kind":"propose-patch","proposalId":"patch","approvedPlanRef":"plan1","targetPaths":["src/calculator.py"],"diff":' + JSON.stringify(diff) + '}'
              : groq
                ? '"},"proposal":{"kind":"stop","proposalId":"p1","reasonCode":"blocked","summary":"blocked","evidenceRefs":[]}}'
                : '"},"kind":"stop","proposalId":"p1","reasonCode":"blocked","summary":"blocked","evidenceRefs":[]}',
        'stop',
      );
      await write(JSON.stringify({ model: modelId, choices: [], usage: { prompt_tokens: 100, completion_tokens: groq ? 50 : 40, total_tokens: 150 } }));
      await write('[DONE]');
      await writer.close();
      await settled.promise;
    },
    async run(tracker) {
      await observeSpecialist(request, async () => {
        if (review) {
          const reviewer = createRuntimeReviewer({
            resolveRepoDigest: () => digest,
            model: { provenance: 'mock', propose: (state, evidence, req) => executeTransport(transport, buildTransportPayload(state, evidence, req), req) },
          });
          const result = await reviewer.review(task, diff, [], request, admission);
          assert.equal(result.status, 'accepted', reviewer.lastFailureReason);
          return result;
        }
        const response = await transport.execute(buildTransportPayload(createFixtureTaskState({ runId: 'run1' }), [], request));
        if (aborted) {
          assert.equal(response.outcome, 'uncertain');
          return;
        }
        assert.ok(response.proposal, JSON.stringify(response));
        assert.equal(response.observedUsage.billableTokens, 150);
        const parsed = parseCoderProposalWithCommentary(response.proposal.content);
        assert.ok(parsed.result.ok, JSON.stringify(parsed.result));
        tracker.onProposal({ role, proposalKind: parsed.result.value.kind, commentary: parsed.commentary });
      });
      assert.equal(calls, 1);
      settled.resolve();
    },
  };
}

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const releaseCancellation = Promise.withResolvers();
    const cancelled = scripted('coder', 'I will prepare the patch.', 'I will check the change.');
    const interrupted = scripted('investigator', 'I will inspect the failure.', 'I will trace the cause.', true);
    const turns = [
      scripted('investigator', 'I will inspect the failure.', 'I will trace the cause.', false, true, width === 390),
      scripted('coder', 'I will prepare the patch.', 'I will check the change.'),
      scripted('reviewer', 'I will review the patch.', 'I will check the requirements.'),
    ];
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
    let answer;
    const firstClause = 'The repair is complete.';
    const secondClause = 'Verification succeeded.';
    const owner = createServer(async (req, res) => {
      const reply = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
      if (req.url === '/api/catalog') return reply({ repositoryIds: ['calc'], checkSetIds: ['unit'] });
      if (answer && req.url === '/api/experiments/' + answer.id) return reply(answer.result);
      if (answer && req.url === '/api/experiments' && req.method === 'POST') {
        const fixture = answer;
        fixture.calls++;
        await withRepairProgress(req, res, async admit => {
          admit(fixture.id);
          await observeCommentary(
            'run1',
            () => {},
            async tracker => {
              tracker.assign('investigator', 'assignment_start');
              await fixture.turn.run(tracker);
              await fixture.confirm.promise;
            },
          );
        });
        fixture.confirmed = true;
        finishRepairProgress(res, 200, { ok: true, result: fixture.result });
        return;
      }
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
                await interrupted.run(tracker);
                await turns[0].run(tracker);
                tracker.onProposal({ role: 'investigator', proposalKind: 'inspect', commentary: { purpose: 'observation', text: 'The denominator can be zero.' } });
                tracker.assign('coder', 'assignment_start');
                await turns[1].run(tracker);
                tracker.assign('reviewer', 'assignment_start');
                await turns[2].run(tracker);
                tracker.confirmed('revision_requested');
                tracker.assign('coder', 'assignment_start');
                tracker.onProposal({ role: 'coder', proposalKind: 'propose-patch' });
                observeRepair('verification_1_fail');
                tracker.confirmed('verification_failed');
                await observeInvocation('read-file', async () => {}, 'runtime');
                const crossing = observeInvocation('search-code', async () => {}, 'runtime');
                tracker.onProposal({ role: 'coder', proposalKind: 'propose-patch', commentary: { purpose: 'direction_change', text: 'I will validate the divisor before rounding.' } });
                await crossing;
                await cancelled.run(tracker);
                await releaseCancellation.promise;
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
        citations: [
          { id: 'report', kind: 'reporter' },
          {
            id: 'code',
            kind: 'repository',
            repository: { repositoryId: 'workspace', snapshotDigest: 'a'.repeat(64), fileDigest: 'b'.repeat(64), path: 'src/booking.py', startLine: 8, endLine: 9 },
            preview: 'first\r\n  second',
          },
          {
            id: 'line',
            kind: 'repository',
            repository: { repositoryId: 'workspace', snapshotDigest: 'a'.repeat(64), fileDigest: 'b'.repeat(64), path: 'src/booking.py', startLine: 11, endLine: 11 },
            preview: 'token:\nSECRET_SENTINEL_PROVIDER',
          },
        ],
        outcome: {
          status,
          assessment: {
            provenance: 'mock',
            uncertainties: [],
            repositoryId: 'workspace',
            repositorySnapshotDigest: 'a'.repeat(64),
            classification: { value: 'defect', assertionIds: ['a1'] },
            severity: { value: 'P2', functionality: impact, affectedUsers: impact, workaround: impact },
            destination: { value: 'uc03-repair', assertionIds: ['a1'] },
            evidenceIds: ['report', 'code', 'line'],
            assertions: [{ id: 'a1', text: 'Checkout failed', basis: 'fact', evidenceIds: ['report'] }],
            questions: answering ? [] : [{ id: 'when', reason: 'Impact', text: 'When does this happen?' }],
          },
        },
      };
      send();
    });
    await new Promise(resolve => owner.listen(0, '127.0.0.1', resolve));
    const targetUrl = 'http://127.0.0.1:' + owner.address().port;
    const baseline = await startWorkspaceUiServer({ port: 0, standalone: true, targetUrl, token });
    const server = await startWorkspaceUiServer({
      port: 0,
      standalone: true,
      activityRegistry: createWorkspaceActivityRegistry({
        controlledAnswer: {
          get signal() {
            return answer?.cancel.signal;
          },
          get timeoutMs() {
            return answer?.mode === 'timeout' ? 2000 : 15000;
          },
          async produce(write) {
            const fixture = answer;
            fixture.produced++;
            fixture.early = !fixture.confirmed;
            write('private diagnostic');
            write('Approval granted.');
            write(firstClause);
            await fixture.more.promise;
            write(secondClause);
            await fixture.end.promise;
          },
        },
      }),
      targetUrl,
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
    let repairLocalized, tasksLocalized;
    let localized = locale === 'vi';
    const shellName = element => shellNames[element][Number(localized)];
    const taskText = label => (tasksLocalized ? (taskLabels.get(label) ?? label) : label);
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const button = name => {
      const nav = Object.entries(navigationLabels).find(([, [original]]) => original === name);
      if (name === 'Apply token') return page.locator('#conv-btn-token').and(page.getByRole('button', { name: shellName('applyToken'), exact: true }));
      if (!nav) return page.getByRole('button', { name: taskText(name), exact: true });
      return page.locator(`#conv-wf-nav button[data-conv-wf="${nav[0]}"]`);
    };
    const field = (id, element) => page.locator(id).and(page.getByLabel(shellName(element), { exact: true }));
    const assertFits = async () => {
      assert.deepEqual(
        await page.evaluate(() => {
          const controls = document.querySelectorAll('button, input, textarea, summary, [role=status], .conv-badge');
          return [...controls]
            .filter(el => {
              const nav = el.closest('.conv-nav');
              if (nav && getComputedStyle(nav).overflowX === 'auto') {
                // Mobile navigation scrolls horizontally. Each button must fit when scrolled into view.
                const previous = nav.scrollLeft;
                nav.scrollLeft += el.getBoundingClientRect().left - nav.getBoundingClientRect().left;
                const bounds = nav.getBoundingClientRect();
                const button = el.getBoundingClientRect();
                nav.scrollLeft = previous;
                return button.left < Math.max(0, bounds.left) - 1 || button.right > Math.min(innerWidth, bounds.right) + 1;
              }
              const rect = el.getBoundingClientRect();
              return rect.width && (rect.left < 0 || rect.right > innerWidth);
            })
            .map(el => el.id || el.textContent);
        }),
        [],
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    const visible = text => page.getByText(taskText(text), { exact: true }).filter({ visible: true }).first().waitFor();
    const reviewFinding = () =>
      tasksLocalized ? page.getByRole('row', { name: 'Cảnh báo · Dòng 12 evidence-12', exact: true }) : page.getByRole('row', { name: 'Warning · Line 12 evidence-12', exact: true });
    try {
      if (locale === 'vi-fixture') {
        await page.addInitScript(
          ({ labels, names }) => {
            window.addEventListener('DOMContentLoaded', () => {
              for (const [workflow, [original, localized]] of Object.entries(labels)) {
                const button = document.querySelector(`#conv-wf-nav button[data-conv-wf="${workflow}"]`);
                if (button?.textContent === original) button.textContent = localized;
                if (button?.getAttribute('aria-label') === original) button.setAttribute('aria-label', localized);
              }
              const navigation = document.getElementById('conv-wf-nav');
              if (navigation?.getAttribute('aria-label') === names.navigation[0]) navigation.setAttribute('aria-label', names.navigation[1]);
              const apply = document.getElementById('conv-btn-token');
              if (apply?.textContent === names.applyToken[0]) apply.textContent = names.applyToken[1];
              for (const [input, name] of [
                ['conv-token-input', 'token'],
                ['task', 'task'],
                ['version', 'version'],
              ]) {
                const label = document.getElementById(input)?.labels?.[0];
                if (label?.firstChild?.textContent === names[name][0]) label.firstChild.textContent = names[name][1];
              }
            });
          },
          { labels: navigationLabels, names: shellNames },
        );
      }
      // Deliver actual server frames in fragments and replay the first observation.
      await page.addInitScript(() => {
        const request = window.fetch;
        window.fetch = async (...args) => {
          const response = await request(...args);
          if (!response.url.includes('/api/activity/') || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
          window.connections = (window.connections || 0) + 1;
          let pending = '';
          const body = response.body
            .pipeThrough(new TextDecoderStream())
            .pipeThrough(
              new TransformStream({
                start(out) {
                  window.disconnect = () => out.terminate();
                  window.inject = frame => out.enqueue(frame);
                },
                transform(chunk, out) {
                  pending += chunk;
                  let end;
                  while ((end = pending.indexOf('\n\n')) >= 0) {
                    let frame = pending.slice(0, end + 2);
                    // Browser-only defensive cases. The current host has no explicit cancellation or unknown phase.
                    if (frame.includes('"operation":"inspect-diff"')) frame = frame.replace('"phase":"end"', '"phase":"cancelled"');
                    if (frame.includes('"operation":"apply-patch"')) frame = frame.replace('"phase":"end"', '"phase":"unknown"');
                    pending = pending.slice(end + 2);
                    if (frame.startsWith('event: preview')) {
                      if (!window.previews) {
                        const first = JSON.parse(frame.split('data: ')[1]);
                        const foreign = { ...first, runId: 'foreign', eventId: first.eventId.replace(first.runId, 'foreign'), text: 'I will trace the cause.' };
                        out.enqueue('event: preview\ndata: ' + JSON.stringify(foreign) + '\n\n');
                      }
                      (window.previews ??= []).push(frame);
                    }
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
      if (locale === 'auto' || locale === 'vi-fixture') {
        const currentLabel = await button('Ask codebase').getAttribute('aria-label');
        assert.ok(navigationLabels.questions.includes(currentLabel), 'The question workflow has an accessible name');
        if (locale === 'vi-fixture') assert.equal(currentLabel, navigationLabels.questions[1]);
        localized = currentLabel === navigationLabels.questions[1];
      }
      const tokenInput = field('#conv-token-input', 'token');
      const taskInput = field('#task', 'task');
      const versionInput = field('#version', 'version');
      await visible('Controlled data');
      assert.equal(await versionInput.count(), 1);
      assert.equal(await versionInput.isVisible(), false);
      const navigation = page.locator('#conv-wf-nav').and(page.getByRole('navigation', { name: shellName('navigation'), exact: true }));
      assert.deepEqual(
        await navigation.getByRole('button').allTextContents(),
        Object.values(navigationLabels).map(labels => labels[Number(localized)]),
      );
      for (const [workflow, labels] of Object.entries(navigationLabels)) {
        const navButton = button(labels[0]);
        const accessibleName = RegExp(`^(?:[☵◎⚒↺✓]\\s*)?${labels[Number(localized)]}$`, 'u');
        assert.equal(await navButton.and(navigation.getByRole('button', { name: accessibleName })).count(), 1, await navButton.ariaSnapshot());
      }
      assert.equal(await button('Ask codebase').getAttribute('aria-pressed'), 'true');
      const inspector = page.locator('#conv-inspector summary');
      await inspector.press('Enter');
      await page
        .locator('#conv-inspector-body')
        .getByText(/Workflow=Ask codebase/i)
        .waitFor();
      await inspector.press('Space');
      assert.equal(await page.locator('#conv-inspector-body').isVisible(), false);
      assert.equal(await tokenInput.isVisible(), false);
      const access = page.locator('#conv-operator summary');
      await access.press('Enter');
      assert.ok(await tokenInput.isVisible());
      await tokenInput.fill(token);
      await button('Apply token').click();
      await access.press('Space');
      assert.equal(await tokenInput.isVisible(), false);
      const theme = page.getByLabel('Theme');
      const background = () => page.locator('.conv-composer:not(.hidden)').evaluate(el => getComputedStyle(el).backgroundColor);
      const light = await background();
      await theme.selectOption('obsidian');
      assert.notEqual(await background(), light);
      await page.reload();
      assert.equal(await theme.inputValue(), 'obsidian');
      await theme.selectOption('paper');
      await access.click();
      await tokenInput.fill(token);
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
      async function startRepair() {
        await button('Fix bug').click();
        repairLocalized = repairUsesVietnamese(await page.locator('#conv-prompt-input').getAttribute('aria-label'));
        await page.fill('#conv-prompt-input', 'Fix division');
        if (!(await page.locator('#conv-repair-observed').isVisible())) {
          const next = page.locator('#conv-submit-btn').and(page.getByRole('button', { name: 'Continue', exact: true }));
          await next.click();
        }
        for (const [id, value] of [
          ['#conv-repair-repo', 'calc'],
          ['#conv-repair-checkset', 'unit'],
        ]) {
          await page.locator(id).waitFor({ state: 'visible' });
          const select = page.locator(`select${id}`);
          if (await select.count()) await select.selectOption(value);
          else await page.fill(id, value);
          assert.equal(await page.locator(id).inputValue(), value);
        }
        await page.fill('#conv-repair-observed', 'ZeroDivisionError');
        await page.fill('#conv-repair-expected', 'Reject zero');
        await page.click('#conv-submit-btn');
      }
      async function connect(url) {
        await page.goto(new URL('/', url).href);
        await access.click();
        await tokenInput.fill(token);
        await button('Apply token').click();
        await access.click();
      }
      let baselineControls;
      await connect(baseline.url);
      for (const mode of ['whole', 'settle', 'disconnect', 'cancel', 'timeout']) {
        const id = 'answer-' + mode;
        answer = {
          id,
          mode,
          cancel: new AbortController(),
          calls: 0,
          produced: 0,
          turn: scripted('investigator', 'I will inspect the failure.', 'I will trace the cause.', true),
          result: { id, version: 1, runId: 'run1', status: 'completed', milestones: [{ kind: 'verification_completed', outcome: 'success' }] },
          confirm: Promise.withResolvers(),
          more: Promise.withResolvers(),
          end: Promise.withResolvers(),
        };
        await startRepair();
        await page.locator('.conv-confirmed[data-transition="assignment_start"]').waitFor({ state: 'attached' });
        const row = page.locator('[data-provisional]');
        await answer.turn.send('{"commentary":{"purpose":"intention","text":"I will inspect the failure.');
        await row.getByText(answer.turn.first).waitFor();
        await answer.turn.finish();
        await row.waitFor({ state: 'detached' });
        assert.equal(answer.produced, 0);
        const approvalNames = repairLocalized ? ['Chấp thuận', 'Từ chối', 'Tiếp tục tác vụ'] : ['Approve Action', 'Reject', 'Resume task'];
        const controls = () => page.getByRole('button', { name: RegExp(`^(?:${approvalNames.join('|')})$`, 'u') }).evaluateAll(buttons => buttons.map(button => [button.textContent, button.disabled]));
        const before = await controls();
        answer.confirm.resolve();
        if (mode !== 'whole') {
          await row.getByText(firstClause, { exact: true }).waitFor();
          assert.equal(answer.early, false);
          assert.equal(await row.getAttribute('data-role'), 'assistant');
          assert.equal(await row.getAttribute('aria-live'), 'off');
          await row.evaluate(el => (window.answerCard = el));
          await page.evaluate(() => {
            const data = JSON.parse(window.previews[0].split('data: ')[1]);
            data.cursor = JSON.parse(window.previews.at(-1).split('data: ')[1]).cursor;
            data.revision = 999;
            window.inject('event: preview\ndata: ' + JSON.stringify(data) + '\n\n');
          });
          await assertFits();
          assert.deepEqual(await controls(), before);
          assert.equal(await row.locator('p').innerText(), firstClause);
          if (mode === 'disconnect') {
            const count = await page.evaluate(() => window.connections);
            await page.evaluate(() => window.disconnect());
            await row.waitFor({ state: 'detached' });
            await page.waitForFunction(n => window.connections > n, count);
          }
          if (mode === 'cancel') answer.cancel.abort();
          if (mode === 'cancel' || mode === 'timeout') await visible('Confirmed outcome: completed.');
          answer.more.resolve();
          if (mode === 'settle') {
            await row.getByText(firstClause + ' ' + secondClause, { exact: true }).waitFor();
            assert.equal(await page.locator('[data-announcement]').filter({ hasText: firstClause }).count(), 0);
          }
          answer.end.resolve();
        }
        await visible('Confirmed outcome: completed.');
        assert.equal(await page.locator('.conv-confirmed[data-role=assistant][data-transition=terminal]').count(), 1);
        assert.equal(await row.count(), 0);
        if (mode !== 'whole') assert.equal(await page.evaluate(() => window.answerCard.isConnected), mode !== 'disconnect');
        if (mode === 'settle') assert.equal(await page.locator('[aria-live=polite] [data-announcement]').filter({ hasText: 'Confirmed outcome: completed.' }).count(), 1);
        const previews = await page.evaluate(() => window.previews);
        assert.equal(previews.filter(frame => frame.includes('"kind":"answer"')).length, mode === 'whole' ? 0 : mode === 'settle' ? 2 : 1);
        assert.doesNotMatch(previews.join(''), /private diagnostic|Approval granted/);
        assert.deepEqual([answer.calls, answer.turn.calls, answer.produced], [1, 1, mode === 'whole' ? 0 : 1]);
        await visible(repairLocalized ? 'Không có yêu cầu chờ phê duyệt.' : 'No pending approval.');
        if (mode === 'whole') baselineControls = await controls();
        else assert.deepEqual(await controls(), baselineControls);
        answer = undefined;
        await connect(server.url);
      }
      await startRepair();
      const objective = page.locator('.conv-confirmed[data-transition="assignment_start"]');
      await page.locator('.repair-toggle').press('Enter');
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
      const draft = page.locator('.conv-commentary[data-provisional]');
      await interrupted.send('{"commentary":{"purpose":"intention","text":"I will inspect the failure. I will tra');
      await draft.waitFor();
      assert.equal(await draft.locator('p').innerText(), 'I will inspect the failure.');
      for (let i = 0; i < 2; i++) {
        const connections = await page.evaluate(() => window.connections);
        await page.evaluate(() => window.disconnect());
        await draft.waitFor({ state: 'detached' });
        await page.waitForFunction(count => window.connections > count, connections);
        await page.evaluate(() => window.inject(window.previews[0]));
        assert.equal(await draft.count(), 0);
      }
      await interrupted.send('ce the cause.');
      await interrupted.finish();
      for (const turn of turns) {
        const row = page.locator('.conv-commentary[data-provisional]');
        const start = '{"commentary":{"purpose":"intention","text":"';
        if (turn.role === 'investigator') {
          await turn.send(start + 'I will');
          await row.getByText('I will', { exact: true }).waitFor();
          await row.evaluate(el => (window.partial = el));
          await turn.send(' inspect');
          await row.getByText('I will inspect', { exact: true }).waitFor();
          assert.ok(await row.evaluate(el => el === window.partial));
          await turn.send(' the failure');
        } else {
          await turn.send(start + turn.first.slice(0, -1));
          assert.equal(await row.count(), 0);
        }
        await turn.send('.');
        await row.getByText(turn.first, { exact: true }).waitFor();
        assert.equal(await row.getAttribute('data-role'), turn.role);
        await row.evaluate(el => (window.draft = el));
        if (turn.role === 'investigator') assert.ok(Number((await clock.innerText()).match(/(\d+)s since/)[1]) >= elapsed);
        await turn.send(' ' + turn.second);
        const full = turn.first + ' ' + turn.second;
        await row.getByText(full, { exact: true }).waitFor();
        assert.ok(await row.evaluate(el => el === window.draft));
        await page.evaluate(() => {
          const first = window.previews.at(-2);
          const data = JSON.parse(first.split('data: ')[1]);
          window.inject(first);
          for (const change of [{ activityId: 'foreign' }, { runId: 'foreign', eventId: data.eventId.replace(data.runId, 'foreign') }, { assignment: 80 }, { nonce: 'another-operator' }])
            window.inject('event: preview\ndata: ' + JSON.stringify({ ...data, revision: 100, ...change }) + '\n\n');
        });
        assert.equal(await row.locator('p').innerText(), full);
        await assertFits();
        await turn.finish();
        await row.waitFor({ state: 'detached' });
        await page.locator('.conv-commentary-text').filter({ hasText: full }).waitFor();
        assert.ok(await page.evaluate(() => window.draft.isConnected && !window.draft.hasAttribute('data-provisional')));
        assert.equal(await page.locator('.conv-commentary-text').filter({ hasText: full }).count(), 1);
        assert.equal(await page.locator('[aria-live="polite"] [data-announcement]').filter({ hasText: full }).count(), 1);
      }
      await visible('I will validate the divisor before rounding.');
      assert.equal(await page.locator('[aria-live="polite"] [data-announcement]').filter({ hasText: 'I will validate the divisor before rounding.' }).count(), 1);
      await cancelled.send('{"commentary":{"purpose":"intention","text":"I will prepare the patch.');
      await draft.waitFor();
      const latePreview = await page.evaluate(() => window.previews.at(-1));
      await cancelled.abort();
      await draft.waitFor({ state: 'detached' });
      await page.evaluate(frame => window.inject(frame), latePreview);
      assert.equal(await draft.count(), 0);
      releaseCancellation.resolve();
      const wire = await page.evaluate(() => window.previews);
      assert.doesNotMatch(wire.join(''), /private diagnostic|reasoning_content|targetPaths|proposalId|^id:/m);
      assert.equal(await draft.count(), 0);
      console.log(width, 'preview frames', wire.length, 'connections', await page.evaluate(() => window.connections));
      const messages = page.locator('.conv-commentary-text');
      assert.deepEqual((await messages.allTextContents()).slice(2), [
        turns[0].first + ' ' + turns[0].second,
        'The denominator can be zero.',
        'Handed off to Coder. Prepare the patch.',
        turns[1].first + ' ' + turns[1].second,
        'Handed off to Reviewer. Review the verified patch.',
        turns[2].first + ' ' + turns[2].second,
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
      const initial = ['System · 1 file reads', 'System · 1 code searches'];
      await groups.nth(3).waitFor();
      await visible('Coder · Running checks · error');
      assert.deepEqual(await groups.locator('summary').allTextContents(), [...initial, 'Coder · 2 file reads, 1 code searches', 'Coder · 1 checks']);
      assert.equal(await groups.locator('li:visible').count(), 0);
      assert.match(await page.locator('.repair-steps').innerText(), /System · 1 file reads[\s\S]+I will validate the divisor[\s\S]+System · 1 code searches/);
      const first = groups.nth(2).locator('summary');
      await first.press('Enter');
      assert.deepEqual(await groups.locator('li:visible').allTextContents(), ['Reading file', 'Reading file', 'Searching code']);
      assert.doesNotMatch(await page.locator('.repair-steps').textContent(), /private result|private diagnostic/);
      await first.press('Space');
      assert.equal(await groups.locator('li:visible').count(), 0);
      startOverlap.resolve();
      const current = groups.last().locator('summary');
      await groups.nth(6).waitFor();
      assert.deepEqual(await groups.locator('summary').allTextContents(), [
        ...initial,
        'Coder · 2 file reads, 1 code searches',
        'Coder · 1 checks',
        'Coder · 1 checks',
        'System · 1 file reads',
        'Coder · 1 file reads',
      ]);
      await visible('Coder · Running command · running');
      const timer = page.locator('.tool-history summary');
      await page.waitForFunction(() => /Running command · [1-9]\d*s/.test(document.querySelector('.tool-history summary')?.textContent));
      const seconds = Number((await timer.innerText()).match(/(\d+)s/)[1]);
      await current.press('Enter');
      appendRead.resolve();
      await visible('Coder · 2 file reads');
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
      assert.equal(await messages.count(), 14);
      assert.equal(await messages.filter({ hasText: 'Paused for human approval before continuing.' }).count(), 1);
      assert.ok(await page.evaluate(() => window.previews.every(frame => !frame.includes('"kind":"answer"'))));
      assert.equal(await page.locator('.conv-commentary .conv-tag:text-is("Update")').count(), 1);
      assert.doesNotMatch((await clock.allTextContents()).join(''), /\d+s since/);
      await button('Triage issue').press('Enter');
      assert.deepEqual(await shellLayout(), questionLayout);
      await page.getByLabel('Admitted repository ID').fill('workspace');
      await visible('What issue are you facing?');
      await button('Use example').click();
      assert.match(await page.getByLabel('Issue description').inputValue(), /SGN to DAD/u);
      assert.equal(reports.length, 0);
      await page.getByLabel('Issue title').fill('   ');
      await page.getByLabel('Issue description').fill('Booking unavailable');
      await page
        .locator('#conv-submit-btn')
        .and(page.getByRole('button', { name: 'Analyze issue', exact: true }))
        .click();
      await visible('Repository, title and issue description are required.');
      assert.equal(await page.getByLabel('Issue description').inputValue(), 'Booking unavailable');
      assert.equal(reports.length, 0);
      await page.getByLabel('Issue title').fill('Booking failed');
      await page
        .locator('#conv-submit-btn')
        .and(page.getByRole('button', { name: 'Analyze issue', exact: true }))
        .click();
      await page.getByLabel('Clarification answer').fill('On checkout');
      await button('Submit answer').click();
      await visible('Assessment recommendation');
      const reply = page.locator('.tri-reply').last();
      await reply.getByText('Slop Loop', { exact: true }).waitFor();
      const citation = reply.getByRole('button', { name: 'Citation 1' });
      await citation.click();
      await page.locator('#rag-panel').getByText('Reporter evidence · report', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'src/booking.py:8-9' }).click();
      assert.deepEqual(await page.locator('#rag-panel .rag-line i').allTextContents(), ['8', '9']);
      assert.equal(await page.locator('#rag-panel .rag-line span').last().textContent(), '  second');
      await page.getByLabel('Line number', { exact: true }).fill('9');
      await button('Go to line').click();
      assert.equal(await page.locator('#rag-panel .tri-current i').innerText(), '9');
      await page.getByRole('button', { name: 'src/booking.py:11-11' }).click();
      assert.match(await page.locator('#rag-panel pre').innerText(), /redacted/u);
      assert.doesNotMatch(await page.locator('#rag-panel').innerText(), /SECRET_SENTINEL_PROVIDER/u);
      await assertFits();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#rag-panel').isVisible(), false);
      assert.ok(await citation.evaluate(el => el === document.activeElement));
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
      const lookupName = await page.locator('#task-submit').textContent();
      assert.ok(lookupName === 'Inspect task' || lookupName === 'Tra cứu tác vụ', 'The task lookup has an accessible name');
      tasksLocalized = lookupName === 'Tra cứu tác vụ';
      const expectedTaskLocale = process.env.STUDIO_BROWSER_TASK_LABELS ?? (locale === 'vi' ? 'vi' : undefined);
      if (expectedTaskLocale) assert.equal(tasksLocalized ? 'vi' : 'base', expectedTaskLocale);
      assert.deepEqual(await shellLayout(), questionLayout);
      await visible(tasksLocalized ? 'Khôi phục tác vụ' : 'Resume your task');
      await visible(tasksLocalized ? 'Nhập mã tác vụ để xem trạng thái và các thao tác có thể thực hiện.' : 'Enter the task ID from the result, or ask the task owner for it.');
      await assertFits();
      await taskInput.fill('   ');
      await button('Inspect task').click();
      await visible('Complete the selection.');
      await taskInput.fill('a');
      await button('Inspect task').click();
      await visible('Paused');
      await visible(tasksLocalized ? 'Trạng thái tác vụ' : 'Task state');
      assert.ok(await taskInput.evaluate(el => el === document.activeElement));
      await page.locator('#conv-thread summary').first().press('Enter');
      await visible('Request admitted');
      assert.equal(await page.getByText(taskText('Request admitted'), { exact: true }).count(), 1);
      assert.equal(await page.locator('img').count(), 0);
      await button('Resume').click();
      await visible(tasksLocalized ? 'Task a · Run two' : 'a · Run two');
      assert.equal(await page.getByText(tasksLocalized ? taskText('Task a · Run one') : 'a · Run one', { exact: true }).isVisible(), false);
      assert.equal(mutations, 1);
      assert.ok(await taskInput.evaluate(el => el === document.activeElement));
      await button('Compact').click();
      await visible('One completed step');
      await button('Pause').click();
      await button('Resume').waitFor();
      assert.equal(paused, true);
      await button(tasksLocalized ? '＋ Đoạn chat mới' : 'New chat').click();
      assert.equal(await taskInput.inputValue(), '');
      const beforeRecent = recoveryCalls.length;
      await page.locator('#task-history').getByRole('button', { name: 'a', exact: true }).click();
      {
        assert.equal(await taskInput.inputValue(), 'a');
        assert.equal(recoveryCalls.length, beforeRecent);
        assert.equal(await page.locator('#actions button').count(), 0);
        await button('Inspect task').press('Enter');
      }
      await button('Resume').waitFor();
      assert.equal(mutations, 1);
      assert.equal(paused, true);
      const stale = await button('Resume').elementHandle();
      await taskInput.fill('slow');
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
      await visible(tasksLocalized ? 'Đánh giá phiên bản' : 'Inspect a verified review');
      await button(tasksLocalized ? '＋ Đoạn chat mới' : 'New chat').waitFor();
      assert.deepEqual(await shellLayout(), questionLayout);
      await visible(tasksLocalized ? 'Chỉ đọc' : 'Read-only');
      late.resolve();
      await taskInput.fill('a');
      await versionInput.fill('v1');
      await button('Inspect review').click();
      await visible('Checking verified review…');
      await page.locator('#conv-thread summary').press('Enter');
      gate.resolve();
      await visible('Changes requested');
      await visible(tasksLocalized ? 'Phát hiện và bằng chứng' : 'Findings and evidence');
      const evidence = tasksLocalized ? page.getByRole('row', { name: 'Bằng chứng evidence-12', exact: true }) : page.getByRole('row', { name: 'Evidence evidence-12', exact: true });
      await evidence.waitFor();
      assert.ok(
        await page
          .locator('#conv-thread summary')
          .first()
          .evaluate(el => el === document.activeElement),
      );
      await assertFits();
      await versionInput.fill('v2');
      await button('Inspect review').click();
      await visible('Review unavailable');
      assert.equal(await page.getByText(taskText('Changes requested'), { exact: true }).count(), 0);
      assert.equal(await evidence.count(), 0);
      if (tasksLocalized) await visible('Chọn đúng phiên bản hiện tại đã xác minh.');
      await versionInput.fill('v1');
      await button('Inspect review').click();
      await reviewFinding().waitFor();
      assert.equal(await page.getByText('Late task').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const [taskId, summary] of [
        ['accepted', 'Review accepted'],
        ['failed', 'Review failed'],
      ]) {
        await taskInput.fill(taskId);
        await button('Inspect review').click();
        await visible(summary);
      }
      await button('Triage issue').click();
      await visible('Assessment recommendation');
      await button('Verified review').click();
      await page.locator('#task-history').getByRole('button', { name: 'a · v1' }).press('Enter');
      {
        assert.equal(await taskInput.inputValue(), 'a');
        assert.equal(await versionInput.inputValue(), 'v1');
        assert.equal(await reviewFinding().count(), 0);
        await button('Inspect review').press('Enter');
      }
      await reviewFinding().waitFor();
      assert.equal(await page.locator('#conv-prompt-input').isVisible(), false);
      assert.deepEqual(recoveryCalls.at(-1), ['slow', 'inspect']);
      assert.equal(mutations, 1);
      await taskInput.fill('previous');
      await button('Inspect review').click();
      await visible('Checking verified review…');
      await access.click();
      await tokenInput.fill('different-operator');
      await button('Apply token').click();
      previousOperator.resolve();
      assert.equal(await page.locator('#task-history button').count(), 0);
      assert.equal(await taskInput.inputValue(), '');
      assert.equal(await versionInput.inputValue(), '');
      await taskInput.fill('a');
      await versionInput.fill('v1');
      await button('Inspect review').click();
      await visible('Request refused. Check the selection and operator access.');
      await assertFits();
      assert.equal(await page.getByText(taskText('Changes requested'), { exact: true }).count(), 0);
      assert.ok(!(await page.content()).includes(token));
      await tokenInput.fill(token);
      await button('Apply token').click();
      await taskInput.fill('a');
      await versionInput.fill('v1');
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
      releaseCancellation.resolve();
      releasePlan.resolve();
      startOverlap.resolve();
      appendRead.resolve();
      truncate.resolve();
      finishPlan.resolve();
      previousOperator.resolve();
      gate.resolve();
      late.resolve();
      await page.close();
      await baseline.close();
      await server.close();
      await new Promise(resolve => owner.close(resolve));
    }
  }
} finally {
  await browser.close();
}
