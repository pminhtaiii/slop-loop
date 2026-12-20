import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { repairUsesVietnamese } from './studio-intake-fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const token = 'controlled-decisions-token';
const digest = 'sha256:' + 'a'.repeat(64);
const group = { questionId: 'clarify', questionDigest: digest, questions: [{ text: 'Which behavior?' }, { text: 'Which module?' }] };
const labels = new Map([
  ['Inspect exact action', 'Xem hành động chính xác'],
  ['Resume task', 'Tiếp tục tác vụ'],
  ['Approve Action', 'Chấp thuận'],
  ['Reject', 'Từ chối'],
  ['Submit Answer', 'Gửi câu trả lời'],
  ['Clarification answer 1', 'Câu trả lời làm rõ 1'],
  ['Clarification answer 2', 'Câu trả lời làm rõ 2'],
  ['Answer every question before submitting.', 'Trả lời tất cả câu hỏi trước khi gửi.'],
  ['Reload owner state', 'Tải lại trạng thái'],
  ['Control: runnable', 'Trạng thái điều khiển: runnable'],
  ['Control: expired', 'Trạng thái điều khiển: expired'],
  ['Inspection missing or mismatched', 'Nội dung đối chiếu bị thiếu hoặc không khớp.'],
  ['Invalid request version', 'Phiên bản yêu cầu không hợp lệ.'],
  ['Revise task', 'Điều chỉnh tác vụ'],
  ['Final Outcome: completed', 'Kết quả: Đã hoàn tất'],
  ['Final Outcome: incomplete', 'Kết quả: Chưa hoàn tất'],
  ['End intake and edit', 'Kết thúc tiếp nhận và chỉnh sửa'],
]);
try {
  for (const width of [1280, 390]) {
    let status = 'waiting-info',
      version = 1,
      mode = 'runnable',
      pages = ['first page', 'second page'],
      requestVersion = 1,
      answers = [],
      taskVersion = 1;
    let intake = false;
    const writes = [];
    const state = () => ({
      id: 'exp',
      status,
      version,
      taskId: intake ? null : 'task',
      milestones: width === 390 ? [{ kind: 'plan_proposed' }] : {},
      control: { controlVersion: 3, taskVersion },
      answers,
      ...(intake ? { submission: { questions: [{ questionId: 'q-intent', questionDigest: digest, text: 'Goal?' }] } } : status === 'waiting-info' ? { workflowClarification: group } : {}),
      workflowReport: { diff: { patch: '+ preview' } },
    });
    const host = createServer(async (req, res) => {
      const send = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
      const path = req.url;
      if (path === '/api/catalog') return send({ repositoryIds: ['repo'], checkSetIds: ['unit'] });
      if (path === '/api/experiments/exp') return send(state());
      if (path.endsWith('/approval'))
        return send({
          control: { mode, version: 3 },
          presentation: {
            presentationDigest: digest,
            requestVersion,
            page: { pageCount: 2 },
            elements: { action: 'Edit code', necessity: 'Fix calculation', targets: ['a.py'], consequences: 'Change', verificationStatus: 'Pending' },
          },
          inspection: { presentationDigest: digest, pages },
        });
      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        writes.push({ path, body });
        if (path.endsWith('/answers')) {
          answers = [body];
          version++;
          return send({ experiment: state() });
        }
        if (path.endsWith('/decision')) {
          mode = body.decision === 'approve' ? 'approved' : 'rejected';
          return send({ outcome: mode === 'approved' ? 'ok' : 'paused', eventRef: mode });
        }
        if (path.endsWith('/directions') && body.kind === 'end') {
          status = 'incomplete';
          version++;
        }
        if (path.endsWith('/directions')) return send({ experiment: state(), receipt: { receiptRef: 'receipt' } });
        if (path.endsWith('/continue')) {
          status = 'completed';
          version++;
          return send({ experiment: state() });
        }
      }
      res.writeHead(404).end();
    });
    await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
    const ui = await startWorkspaceUiServer({ port: 0, targetUrl: 'http://127.0.0.1:' + host.address().port, token });
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(12000);
    await page.goto(ui.url + '/conversation/repair');
    const localized = repairUsesVietnamese(await page.locator('#conv-prompt-input').getAttribute('aria-label'));
    const label = original => (localized ? (labels.get(original) ?? original) : original);
    const button = name => page.getByRole('button', { name: label(name), exact: true });
    const open = async () => {
      await page.goto(ui.url + '/conversation/repair?experimentId=exp');
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
    };
    const inspect = async () => {
      const summary = page.locator('summary').filter({ hasText: width === 390 ? 'Xem kế hoạch' : label('Inspect exact action') });
      const inline = page.locator('.inline-approval');
      await inline.getByText('Edit code', { exact: true }).waitFor();
      assert.ok(await inline.getByText('a.py', { exact: true }).isVisible());
      assert.ok(await inline.getByText('Change', { exact: true }).isVisible());
      assert.equal(await inline.locator('button.primary:visible').count(), 0);
      const beforeReview = writes.length;
      await summary.press('Enter');
      assert.equal(writes.length, beforeReview);
      assert.ok(await inline.locator('button.primary').isVisible());
      assert.equal(await inline.locator('.conv-kv').isVisible(), false);
      await inline.locator('.approval-meta > summary').click();
      assert.ok(await inline.locator('.conv-kv').isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByText('second page', { exact: true }).waitFor();
    };
    const twice = async locator =>
      locator.evaluate(el => {
        el.click();
        el.click();
      });
    const resume = button('Resume task'),
      approve = button('Approve Action'),
      reject = button('Reject'),
      submit = button('Submit Answer');
    try {
      await open();
      const first = page.getByLabel(label('Clarification answer 1'), { exact: true });
      await first.fill('Round up');
      await submit.click();
      await page.getByText(label('Answer every question before submitting.'), { exact: true }).waitFor();
      assert.equal(writes.length, 0);
      await button('Reload owner state').click();
      await page.getByText(label('Control: runnable')).waitFor();
      assert.equal(await first.inputValue(), 'Round up');
      assert.equal(await resume.count(), 0);
      await page.getByLabel(label('Clarification answer 2'), { exact: true }).fill('Calendar');
      await twice(submit);
      await resume.waitFor();
      assert.equal(writes.length, 1);
      assert.deepEqual(writes[0].body.answers, ['Round up', 'Calendar']);
      console.log(width, 'grouped answers, one submission');
      answers = [{ ...writes[0].body, answers: ['Round up'] }];
      version++;
      await open();
      await page.getByText(label('Control: runnable')).waitFor();
      assert.equal(await resume.count(), 0);
      status = 'waiting-approval';
      version++;
      mode = 'expired';
      await open();
      await page.getByText(label('Control: expired')).waitFor();
      assert.ok((await approve.isDisabled()) && (await reject.isDisabled()));
      mode = 'waiting';
      pages = ['first page'];
      await open();
      await page.getByText(label('Inspection missing or mismatched')).waitFor();
      assert.ok((await approve.isDisabled()) && (await reject.isDisabled()));
      pages.push('second page');
      requestVersion = 0;
      await open();
      await page.getByText(label('Invalid request version')).waitFor();
      assert.ok(await approve.isDisabled());
      requestVersion = 1;
      await open();
      if (width === 1280) {
        await page.click('[data-conv-wf=approval]');
        await page.fill('#experiment', 'exp');
        const read = page.waitForRequest('**/api/conversations/repairs/exp');
        const release = Promise.withResolvers();
        await page.route(
          '**/api/conversations/repairs/exp',
          async route => {
            const response = await route.fetch();
            await release.promise;
            await route.fulfill({ response });
          },
          { times: 1 },
        );
        try {
          await page.getByRole('button', { name: /^(Open approval|Mở phê duyệt)$/u }).click();
          await read;
          await page.click('[data-conv-wf=questions]');
          await page.fill('#conv-prompt-input', 'Unrelated draft');
          const received = page.waitForResponse('**/api/conversations/repairs/exp');
          release.resolve();
          await received;
          assert.equal(await page.inputValue('#conv-prompt-input'), 'Unrelated draft');
          assert.equal(await approve.count(), 0);
          assert.equal(writes.length, 1);
        } finally {
          release.resolve();
        }
        await page.click('[data-conv-wf=repair]');
      }
      await inspect();
      await page.getByText('Fix calculation', { exact: true }).waitFor();
      pages[1] = 'changed page';
      await approve.click();
      await page.getByText(/Approval changed|Thông tin phê duyệt đã thay đổi/).waitFor();
      assert.equal(writes.length, 1);
      assert.ok(await approve.isDisabled());
      pages[1] = 'second page';
      await open();
      await inspect();
      await twice(reject);
      await button('Revise task').waitFor();
      assert.equal(await resume.count(), 0);
      assert.equal(writes.length, 2);
      assert.equal(writes[1].body.decision, 'reject');
      mode = 'waiting';
      version++;
      requestVersion = 2;
      await open();
      await inspect();
      await page.route(
        '**/api/conversations/repairs/exp/decision',
        async route => {
          await route.fetch();
          await route.abort();
        },
        { times: 1 },
      );
      await twice(approve);
      await page
        .getByText(/Outcome unknown|Chưa rõ kết quả/)
        .first()
        .waitFor();
      assert.ok(await approve.isDisabled());
      assert.equal(writes.length, 3);
      assert.equal(writes[2].body.decision, 'approve');
      for (const i of [1, 2]) {
        assert.equal(writes[i].body.presentationDigest, digest);
        assert.equal(writes[i].body.expectedVersion, i);
      }
      await button('Reload owner state').click();
      await resume.waitFor();
      taskVersion = 0;
      await open();
      await page.getByText(/Control versions unavailable|Phiên bản điều khiển không có hoặc đã thay đổi/).waitFor();
      assert.equal(await resume.count(), 0);
      taskVersion = 1;
      await open();
      await resume.waitFor();
      assert.equal(writes.length, 3);
      await twice(resume);
      await page.getByText(label('Final Outcome: completed'), { exact: true }).waitFor();
      assert.deepEqual(
        writes.slice(3).map(w => w.path),
        ['/api/experiments/exp/directions', '/api/experiments/exp/continue'],
      );
      console.log(width, 'inspection, rejection, lost approval, replay, explicit continuation');
      intake = true;
      status = 'waiting-info';
      version++;
      answers = [];
      await open();
      await button('End intake and edit').click();
      await page.getByText(label('Final Outcome: incomplete'), { exact: true }).waitFor();
      assert.deepEqual(
        writes.slice(5).map(w => w.body.kind),
        ['end'],
      );
      console.log(width, 'end intake without continuing');
    } finally {
      await page.close();
      await ui.close();
      host.close();
    }
  }
} finally {
  await browser.close();
}
