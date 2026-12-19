import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture, token, text } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const { ui, starts, options, actions } = await fixture();
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => console.error(e));
    const thread = page.locator('#conv-thread');
    const see = pattern => thread.getByText(pattern).first().waitFor();
    const reload = () => page.getByRole('button', { name: 'Reload owner state' }).click();
    const inspect = async () => {
      const summary = thread.locator('.conv-artifact summary');
      await summary.press('Enter');
      assert.match(await summary.innerText(), /calculator.py/);
      assert.equal(await thread.locator('.conv-artifact pre').innerText(), '+ <img src=x>');
      assert.equal(await thread.locator('.conv-artifact img').count(), 0);
    };
    const patch = { kind: 'patch_applied', outcome: 'success' };
    const milestones = [
      { kind: 'investigation_completed', outcome: 'success', summary: 'Baseline reproduced and test protection digest computed' },
      { kind: 'plan_proposed', outcome: 'info', summary: 'Pending plan' },
      patch,
      { kind: 'verification_completed', outcome: 'success' },
      { kind: 'review_completed', outcome: 'success' },
    ];
    const exp = {
      id: 'exp1',
      version: 2,
      status: 'completed',
      milestones,
      workflowReport: { diff: { changedFiles: ['calculator.py'], patch: '+ <img src=x>' } },
      diff: { patch: '+ old' },
    };
    options.experiment = exp;
    async function authenticate() {
      if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
      await page.fill('#conv-token-input', token);
      await page.click('#conv-btn-token');
    }
    try {
      await page.goto(ui.url + '/conversation/repair');
      await authenticate();
      await page.selectOption('#python-target', { label: 'Calculator' });
      await page.fill('#conv-prompt-input', text);
      await page.click('#conv-submit-btn');
      await see('Final Outcome: completed');
      const facts = thread.locator('.repair-result');
      await see(/Baseline failed/);
      await inspect();
      const artifact = thread.locator('.conv-artifact');
      const background = () => artifact.evaluate(element => getComputedStyle(element).backgroundColor);
      const lightBackground = await background();
      await page.getByLabel('Giao diện').selectOption('obsidian');
      assert.notEqual(await background(), lightBackground);
      await page.getByLabel('Giao diện').selectOption('paper');
      const before = await facts.innerText();
      assert.match(before, /Applied Patch/);
      assert.match(before, /Verification passed/);
      assert.match(before, /Review completed/);
      assert.doesNotMatch(await thread.innerText(), /Pending|Running|Proposed plan|\+ old/);
      await page.getByRole('link', { name: /Reopen experiment/ }).click();
      await authenticate();
      await see('Final Outcome: completed');
      await inspect();
      assert.equal(await facts.innerText(), before);
      const beforeFacts = await facts.textContent();
      for (const changed of [{ version: 1 }, { id: 'foreign' }, { workflowReport: { diff: { patch: 'secret' } } }, null]) {
        options.readExperiment = changed ? { ...exp, ...changed } : undefined;
        options.ownerStatus = changed ? 200 : 503;
        await reload();
        await page
          .getByText(/Status uncertain/)
          .first()
          .waitFor();
        assert.equal(await facts.textContent(), beforeFacts);
        assert.ok(await page.locator('#conv-submit-btn').isDisabled());
        options.ownerStatus = 200;
        options.readExperiment = exp;
        await reload();
        await page
          .getByText(/Status uncertain/)
          .first()
          .waitFor({ state: 'hidden' });
      }
      options.readExperiment = { id: 'exp1', version: 3, status: 'implemented-unverified', milestones: [...milestones, patch], diff: exp.workflowReport.diff };
      await reload();
      await see('Final Outcome: implemented-unverified');
      await inspect();
      assert.doesNotMatch(await facts.innerText(), /Verification passed|Review completed/);
      assert.match(await facts.innerText(), /Cleared by newer patch/);
      options.readExperiment = {
        id: 'exp1',
        version: 4,
        status: 'incomplete',
        milestones: [{ kind: 'task_failed', outcome: 'failure', summary: 'Budget reached' }],
        workflowReport: { safeNextAction: 'Inspect check' },
      };
      await reload();
      await see('Final Outcome: incomplete');
      await see('Baseline evidence unavailable');
      await see('Budget reached');
      await see(/Inspect check/);
      await see('Diff unavailable');
      options.readExperiment = {
        id: 'exp1',
        version: 5,
        status: 'failed',
        milestones: [{ kind: 'investigation_completed', summary: 'Baseline passed', outcome: 'success' }],
        diff: exp.workflowReport.diff,
      };
      await reload();
      await see('Final Outcome: failed');
      await see('Baseline passed');
      await see(/Proposed Patch/);
      await inspect();
      assert.equal(starts.length, 1);
      assert.deepEqual(actions, []);
      console.log(width, 'terminal evidence, inert diff, replay, four unsafe reads, patch reset, incomplete and failed');
    } finally {
      await page.close();
      await ui.close();
    }
  }
} finally {
  await browser.close();
}
