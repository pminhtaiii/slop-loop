/** Run with Playwright and Google Chrome available to Node. Uses only loopback controlled owners. */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const gate = Promise.withResolvers();
    const late = Promise.withResolvers();
    const previousOperator = Promise.withResolvers();
    let mutations = 0,
      paused = true;
    const token = 'controlled-studio-token';
    const server = await startWorkspaceUiServer({
      port: 0,
      standalone: true,
      token,
      studio: {
        recovery: async ({ taskId, action, version }) => {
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
          if (!response.headers.get('content-type')?.includes('text/event-stream')) return response;
          let pending = '';
          const body = response.body
            .pipeThrough(new TextDecoderStream())
            .pipeThrough(
              new TransformStream({
                transform(chunk, out) {
                  pending += chunk;
                  let end;
                  while ((end = pending.indexOf('\n\n')) >= 0) {
                    const frame = pending.slice(0, end + 2);
                    pending = pending.slice(end + 2);
                    out.enqueue(frame.slice(0, 6));
                    out.enqueue(frame.slice(6));
                    if (frame.startsWith('id: 1\n')) out.enqueue(frame);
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
      await page.getByLabel('Task ID').fill('slow');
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
    } finally {
      previousOperator.resolve();
      gate.resolve();
      late.resolve();
      await page.close();
      await server.close();
    }
  }
} finally {
  await browser.close();
}
