import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { repairFixture, positive, high, vetoes, low, unsupported, extract } from './studio-auto-repair-fixture.ts';
import { clear, question } from './studio-auto-fixture.ts';
import { repairUsesVietnamese, token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const repairLabels = new Map([
  ['Auto selected Fix bug for Calculator', 'Tự động chọn Sửa lỗi cho Calculator'],
  ['Final Outcome: completed', 'Kết quả: Đã hoàn tất'],
  ['Final Outcome: failed', 'Kết quả: Thất bại'],
  ['Checks: Verification passed', 'Kiểm thử: Xác minh đã đạt'],
  ['Checks: Verification failed', 'Kiểm thử: Xác minh thất bại'],
  ['Edit your description', 'Sửa mô tả hoặc gửi nguyên văn để bắt đầu.'],
  ['Please provide expected behavior', 'Vui lòng bổ sung kết quả mong đợi.'],
  ['Send uses Groq', 'Mô tả mục tiêu, kết quả thực tế và kết quả mong đợi. Groq có thể trích thông tin và bắt đầu lượt sửa ngay.'],
  ['Cancel draft', 'Hủy bản nháp'],
  ['Inspect exact action', /^Xem (?:kế hoạch|hành động chính xác \(\d+ trang\))$/u],
  ['Page 2 of 2', 'Trang 2 / 2'],
  ['Approve Action', 'Chấp thuận'],
  ['Reject', 'Từ chối'],
  ['Resume task', 'Tiếp tục tác vụ'],
  ['Reload owner state', 'Tải lại trạng thái'],
  ['Reopen experiment', /^Mở lại lượt sửa /u],
  ['Inspection missing', 'Nội dung đối chiếu bị thiếu hoặc không khớp.'],
  ['Rejected .* held', 'Đã từ chối. Tác vụ chờ chỉ dẫn.'],
  ['Cleared by newer patch', 'Đã thay thế bằng bản vá mới'],
  ['Failing check: Subtraction failed', 'Kiểm thử thất bại: Subtraction failed'],
  ['Outcome unknown', 'Chưa rõ kết quả. Kiểm tra trạng thái hoặc liên hệ người vận hành.'],
  ['Check status', 'Kiểm tra trạng thái'],
]);
try {
  for (const width of [390, 1280]) {
    const { ui, policy, counts, options, actions, questions } = await repairFixture();
    options.distinctIds = true;
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    try {
      page.setDefaultTimeout(6000);
      page.on('pageerror', e => console.error(e));
      const prompt = page.locator('#conv-prompt-input'),
        submit = page.locator('#conv-submit-btn'),
        auto = page.locator('#auto-mode');
      await page.goto(ui.url + '/conversation/repair');
      const localized = repairUsesVietnamese(await prompt.getAttribute('aria-label'));
      const label = pattern => (localized ? (repairLabels.get(pattern instanceof RegExp ? pattern.source : pattern) ?? pattern) : pattern);
      const button = name => page.getByRole('button', { name: label(name), exact: true });
      const visible = pattern => page.getByText(label(pattern)).filter({ visible: true }).first().waitFor();
      const authorize = async () => {
        if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
        await page.fill('#conv-token-input', token);
        await page.press('#conv-btn-token', 'Enter');
      };
      const open = async () => {
        await page.goto(ui.url + '/conversation');
        await authorize();
        await page.selectOption('#python-target', { label: 'Calculator' });
        await visible(/Controlled data|Dữ liệu kiểm soát/u);
        await auto.press('Space');
        await visible(/Gemini.*Groq.*(?:immediately|ngay)/u);
      };
      const send = async text => {
        await prompt.fill(text);
        await submit.press('Enter');
      };
      const layout = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await open();
      await layout();
      let selectedBeforeProgress = false;
      await page.route(
        '**/api/activity/*',
        async route => {
          selectedBeforeProgress = await page.getByText(label('Auto selected Fix bug for Calculator'), { exact: true }).isVisible();
          await route.continue();
        },
        { times: 1 },
      );
      await send(positive);
      await visible('Auto selected Fix bug for Calculator');
      await visible('Final Outcome: completed');
      assert.ok(selectedBeforeProgress);
      assert.deepEqual(counts(), [1, 1, 1]);
      assert.deepEqual(actions, []);
      await layout();
      console.log(width, 'positive', counts());
      const check = (before, expected, label) => {
        const delta = counts().map((n, i) => n - before[i]);
        assert.deepEqual(delta, expected, label);
        console.log(width, label, delta);
      };
      let before = counts();
      await open();
      for (const text of vetoes.slice(0, 3)) {
        before = counts();
        await send(text);
        await visible(/Choose Fix bug|chọn Sửa lỗi/);
        assert.ok(await prompt.evaluate(el => el === document.activeElement));
        check(before, [1, 0, 0], text);
        await auto.press('Space');
      }
      policy.decision = unsupported;
      await send('Deploy the site');
      await visible(/Choose a workflow manually|chọn luồng thủ công/);
      policy.decision = clear;
      await page.selectOption('#python-target', { label: 'Other' });
      await auto.press('Space');
      await send(question);
      await visible(/calculator.py:3/);
      await visible(/Auto selected Ask codebase for Other|Chế độ tự động đã chọn Hỏi về mã nguồn cho Other/);
      assert.equal(questions.length, 1);
      check(before, [3, 0, 0], 'veto, unsupported and cited question');
      for (const changeTarget of [false, true]) {
        await open();
        await button(/Fix bug|Sửa lỗi/u).click();
        await prompt.fill('Unsent old repair');
        await button(/Ask codebase|Hỏi về mã nguồn/u).click();
        await auto.check();
        policy.decision = low;
        await send(positive);
        await visible(/Edit your description/);
        assert.equal(await prompt.inputValue(), positive);
        if (changeTarget) await page.selectOption('#python-target', { label: 'Other' });
        else await button('Cancel draft').click();
        await button('Cancel draft').waitFor({ state: 'hidden' });
        assert.equal(await prompt.inputValue(), '');
      }
      for (const partial of [false, true]) {
        await open();
        before = counts();
        policy.decision = partial ? high : low;
        await send(partial ? 'Fix subtraction. Five minus three gives eight' : positive);
        await visible(partial ? /Please provide expected behavior/ : /Edit your description/);
        assert.ok(await prompt.evaluate(el => el === document.activeElement));
        assert.equal(await prompt.inputValue(), partial ? '' : positive);
        check(before, [1, 1, 0], partial ? 'missing' : 'editable');
        await layout();
        if (partial) await prompt.fill('two');
        await submit.press('Enter');
        await visible('Final Outcome: completed');
        check(before, [1, partial ? 2 : 1, 1], partial ? 'reply' : 'unchanged');
      }
      await open();
      before = counts();
      await send('Fix subtraction. Five minus three gives eight');
      await visible(/Please provide expected behavior/);
      await send('unclear');
      await visible(/Send a fresh description|gửi mô tả mới/);
      check(before, [1, 2, 0], 'unresolved');
      await open();
      before = counts();
      const pendingDraft = page.waitForRequest(req => req.url().endsWith('/conversations/intake'));
      await send('Fix subtraction. Five minus three gives eight');
      const stale = (await pendingDraft).postDataJSON();
      await visible(/Please provide expected behavior/);
      await page.selectOption('#python-target', { label: 'Other' });
      await visible(/Send uses Groq/);
      const staleResponse = await page.request.post(ui.url + '/api/conversations/intake', { headers: { 'x-operator-token': token }, data: { ...stale, text: 'two', version: 2 } });
      assert.equal(staleResponse.status(), 409);
      check(before, [1, 1, 0], 'stale reply after target switch');
      await open();
      options.extract = async () => {
        throw Error('controlled failure');
      };
      before = counts();
      await send(positive);
      await visible(/Choose Fix bug|chọn Sửa lỗi/);
      await page.locator('[data-conv-wf="repair"]').press('Enter');
      await visible(/Send uses Groq/);
      assert.equal(await page.locator('#conv-slice-fields input').count(), 0);
      check(before, [1, 1, 0], 'manual recovery');
      await open();
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers();
      options.extract = async input => {
        entered.resolve();
        await release.promise;
        return extract(input);
      };
      before = counts();
      await send(positive);
      await entered.promise;
      await page.locator('#conv-composer-form').evaluate(form => form.requestSubmit());
      await page.selectOption('#python-target', { label: 'Other' });
      await page.waitForFunction(() => !document.getElementById('auto-mode').disabled);
      release.resolve();
      check(before, [1, 1, 0], 'double Send and target switch');
      await open();
      for (const manual of [true, false]) {
        if (manual) await button(/Fix bug|Sửa lỗi/u).press('Enter');
        const extracting = Promise.withResolvers(),
          resume = Promise.withResolvers();
        options.extract = async input => {
          extracting.resolve();
          await resume.promise;
          return extract(input);
        };
        const path = '**/api/conversations/intake';
        let late;
        await page.route(
          path,
          async route => {
            late = route.fetch();
            await extracting.promise;
            await route.abort();
          },
          { times: 1 },
        );
        before = counts();
        const cancelled = page.waitForResponse(response => response.url().endsWith('/conversations/intake') && response.request().postDataJSON().action === 'cancel');
        try {
          await send(positive);
          assert.equal((await (await cancelled).json()).result.state, 'cancelled');
          await page.selectOption('#python-target', { label: 'Other' });
        } finally {
          resume.resolve();
        }
        assert.equal((await (await late).json()).result.state, 'cancelled');
        check(before, [manual ? 0 : 1, 1, 0], 'lost response during extraction and target switch');
        await open();
      }
      options.timeoutMs = 30;
      options.extract = async (input, signal) => {
        await new Promise(resolve => signal.addEventListener('abort', resolve));
        return extract(input);
      };
      before = counts();
      await send(positive);
      await visible(/Choose Fix bug|chọn Sửa lỗi/);
      check(before, [1, 1, 0], 'timeout');
      options.timeoutMs = 5000;
      options.extract = async input => extract(input);
      await open();
      before = counts();
      options.phase = 1;
      let lost = false,
        disconnected = false;
      await page.route(
        '**/api/conversations/intake',
        async route => {
          await route.fetch();
          lost = true;
          await route.abort();
        },
        { times: 1 },
      );
      await send(positive);
      await visible(/Approve plan/);
      assert.ok(lost);
      assert.ok(await submit.isDisabled());
      const inspect = async () => {
        await page
          .locator('summary')
          .filter({ hasText: label(/Inspect exact action/) })
          .press('Enter');
        await visible('Page 2 of 2');
        await page.getByRole('button', { name: label('Approve Action'), exact: true, disabled: false }).waitFor();
      };
      const approve = button('Approve Action');
      assert.equal(await approve.count(), 0);
      assert.ok(await page.locator('.approval-review button.primary').isDisabled());
      await prompt.fill('yes');
      await page.locator('#conv-composer-form').evaluate(form => form.requestSubmit());
      await inspect();
      options.changed = true;
      await approve.press('Enter');
      await visible(/Approval changed|Thông tin phê duyệt đã thay đổi/);
      assert.deepEqual(actions, []);
      options.changed = false;
      await button('Reload owner state').press('Enter');
      for (const phase of [1, 2]) {
        await inspect();
        await approve.press('Enter');
        await button('Resume task').waitFor();
        assert.equal(options.phase, phase);
        if (phase === 2) {
          await page.route(
            '**/api/activity/*',
            async route => {
              await route.fetch();
              disconnected = true;
              await route.abort();
            },
            { times: 1 },
          );
        }
        await button('Resume task').press('Enter');
        if (phase === 1) {
          await visible(/Verify patch/);
          await visible(/return a-b/);
        }
      }
      await visible('Final Outcome: completed');
      await visible('Checks: Verification passed');
      assert.ok(disconnected);
      assert.deepEqual(actions, ['approve', 'resume', 'continue', 'approve', 'resume', 'continue']);
      await page.getByRole('link', { name: label(/Reopen experiment/) }).press('Enter');
      await authorize();
      await visible('Final Outcome: completed');
      check(before, [1, 1, 1], 'lost response, stale inspection, two holds, reconnect and reopen');
      await open();
      options.phase = 1;
      options.missing = true;
      await send(positive);
      await visible(/Inspection missing/);
      assert.ok(await approve.isDisabled());
      options.missing = false;
      await button('Reload owner state').press('Enter');
      await inspect();
      await button('Reject').press('Enter');
      await visible(/Rejected .* held/);
      assert.equal(actions.at(-1), 'reject');
      assert.equal(await button('Resume task').count(), 0);
      await open();
      options.phase = 0;
      options.experiment.status = 'failed';
      options.experiment.milestones = [
        { kind: 'verification_completed', outcome: 'success' },
        { kind: 'patch_applied', outcome: 'success' },
        { kind: 'task_completed', outcome: 'failure', summary: 'Delivery withheld' },
      ];
      options.experiment.workflowReport = { diff: { patch: '+ corrected subtraction' }, failureReasons: ['Delivery withheld'] };
      await send(positive);
      await visible(/Cleared by newer patch/);
      await page.locator('.repair-result .conv-artifact summary').press('Enter');
      await visible(/corrected subtraction/);
      await visible('Final Outcome: failed');
      await open();
      options.experiment.milestones.splice(2, 0, { kind: 'verification_completed', outcome: 'failure', summary: 'Subtraction failed' });
      await send(positive);
      await visible(/Failing check: Subtraction failed/);
      await visible('Checks: Verification failed');
      await visible('Final Outcome: failed');
      console.log(width, 'rejection, current diff, cleared checks and failed verification despite failed delivery');
      await open();
      before = counts();
      options.lose = true;
      await send(positive);
      await visible(/Outcome unknown|Chưa rõ kết quả/);
      await page.reload();
      await authorize();
      await button('Check status').press('Enter');
      await visible(/Outcome unknown|Chưa rõ kết quả/);
      await page.selectOption('#python-target', { label: 'Calculator' });
      assert.equal(await page.isVisible('#conv-repair-observed'), false);
      await prompt.fill('Fix subtraction');
      assert.ok(await submit.isDisabled());
      await page.locator('#conv-composer-form').evaluate(form => form.requestSubmit());
      check(before, [1, 1, 1], 'unknown admission locks manual retry after reload');
      const manual = await repairFixture(false);
      try {
        await page.goto(manual.ui.url + '/conversation');
        await authorize();
        assert.equal(await auto.count(), 0);
        await page.locator('[data-conv-wf="repair"]').press('Enter');
        await page.selectOption('#python-target', { label: 'Calculator' });
        await send(positive);
        await visible('Final Outcome: completed');
        assert.deepEqual(manual.counts(), [0, 1, 1]);
        console.log(width, 'Auto disabled manual calculator', manual.counts());
      } finally {
        await manual.ui.close();
      }
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
