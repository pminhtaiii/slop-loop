import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createPilot } from '../../../src/runtime/issue-pilot-live.ts';
import { summarizePilot } from '../../../src/runtime/issue-pilot-replay.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import { setup, reply } from './issue-replay-fixture.ts';
import { answerFixture } from './issue-answer-fixture.ts';
import { repairFixture } from './issue-repair-fixture.ts';
import { ambiguityFixture } from './issue-ambiguity-fixture.ts';
const cases = JSON.parse(readFileSync('scripts/pilot/cases.json', 'utf8'));
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
async function run(id) {
  if (id === 'pricing') return answerFixture();
  if (id === 'double-discount') return repairFixture();
  if (id.startsWith('checkout')) return ambiguityFixture();
  const f = issueFixture();
  const pilot = createPilot(setup(f, async () => reply('other', false)));
  const ui = await startWorkspaceUiServer({ port: 0, standalone: true, token: issueToken, studio: { issues: pilot.issues } });
  return {
    ...f,
    ui,
    pilot,
    close: async () => {
      await ui.close();
      await pilot.close();
      f.close();
    },
  };
}
const attempts = [];
try {
  for (const id of [...Object.keys(cases), 'pricing', 'double-discount']) {
    const f = await run(id);
    const page = await browser.newPage({ viewport: { width: attempts.length >= 6 ? 390 : 1280, height: 880 } });
    const start = performance.now();
    try {
      f.issue.body = cases[id].body;
      f.comments.splice(0, f.comments.length, ...cases[id].comments);
      await page.goto(f.ui.url + '/conversation/issues');
      await page.locator('#token').fill(issueToken);
      await page.locator('#issue-url').fill(f.url);
      const click = async name => {
        const response = page.waitForResponse(r => r.url().endsWith('/api/conversations/issues') && r.request().postDataJSON()?.action);
        await page.getByRole('button', { name, exact: true }).click();
        const { result } = await (await response).json();
        await page.locator('#journey h2').filter({ hasText: result.message }).waitFor();
        return result;
      };
      let result = await click('Open issue');
      if (id === 'double-discount') {
        assert.equal(f.calls.length, 0);
        for (const button of ['Start isolated repair', 'Approve', 'Resume', 'Approve', 'Resume']) result = await click(button);
        assert.equal(result.message, 'Completed');
        assert.deepEqual(f.calls, ['start', 'decision', 'resume', 'decision', 'resume']);
      }
      if (cases[id].expected.sources) {
        for (const path of cases[id].expected.sources) {
          const c = result.sources.find(c => c.label.startsWith(path + ':'));
          const [from, to] = c.label.split(':')[1].split('–').map(Number);
          const target = { 'orders.py': 10, 'pricing.py': 5, 'discounts.py': 2 }[path];
          assert.ok(from <= target && to >= target);
          assert.equal(
            c.excerpt,
            readFileSync(join(f.source, path), 'utf8')
              .trimEnd()
              .split(/\r?\n/)
              .slice(from - 1, to)
              .join('\n'),
          );
        }
      }
      if (id === 'checkout') assert.ok(result.question);
      else assert.equal(result.question, undefined);
      if (id === 'withdrawn') assert.equal(f.pilot.budget.snapshot().calls, 0);
      if (id === 'unsupported') {
        assert.equal(f.pilot.budget.snapshot().calls, 1);
        await page.screenshot({ path: '.agent-work/replay8.png', fullPage: true, mask: [page.locator('#token')] });
      }
      attempts.push({
        id,
        attempt: String(attempts.length),
        result,
        elapsedMs: Math.round(performance.now() - start),
        repairStarts: f.stats?.repair ?? f.calls.filter(c => c === 'start').length,
        writes: 0,
        calls: f.pilot?.budget.snapshot().entries ?? [],
      });
    } finally {
      await page.close();
      await f.close();
    }
  }
  const report = summarizePilot('controlled', 'a'.repeat(40), attempts);
  assert.equal(report.total, 8);
  assert.equal(report.ready, false);
  assert.equal(report.falseRepairs + report.unnecessaryPrompts, 0);
  for (const row of report.rows) {
    assert.equal(row.observed, cases[row.id].expected.route, row.id);
    console.log('PASS Chrome', row.id, row.observed, row.elapsedMs);
  }
  console.log('Controlled rehearsals only. Live acceptance open.');
} finally {
  await browser.close();
}
