import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import assert from 'node:assert/strict';

const scenarios = ['answer-reopen', 'answer-revoked'];
const result = (id, identity, status, reason) => ({
  ...identity,
  job: 'assurance-answers',
  path: 'tests/assurance/answers.mjs',
  id,
  status,
  reason,
});

export function verify(rows, identity) {
  for (const key of ['head', 'tree']) assert.match(identity[key], /^[a-f0-9]{40}$/u);
  for (const key of ['run', 'attempt']) assert.match(identity[key], /^[1-9][0-9]*$/u);
  assert.deepEqual(
    rows,
    scenarios.map(id => result(id, identity, 'passed', 'verified')),
  );
}

export function selected(paths, relevant) {
  return relevant(paths) || paths.some(path => /^(?:tests\/assurance\/|scripts\/pilot\/target\/|\.github\/workflows\/assurance-)/u.test(path));
}

async function journey(done) {
  const { openStudio, initialQuestion, followup, verifyAnswer, excerpt, ranges } = await import('./answer-host.mjs');
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const studio = await openStudio();
    try {
      const forbidden = [];
      const questions = '/api/conversations/questions';
      const fresh = async token => {
        const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' });
        page.setDefaultTimeout(30_000);
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin !== studio.url || /experiments|repair|\/api\/studio|\/api\/conversations\/intake/u.test(url.pathname)) {
            forbidden.push('unexpected request');
            return route.abort();
          }
          return route.continue();
        });
        await page.goto(studio.url + '/conversation/questions');
        if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
        await page.fill('#conv-token-input', token);
        await page.click('#conv-btn-token');
        return page;
      };

      const first = await fresh(studio.token);
      const completed = first.waitForResponse(
        response => {
          const url = new URL(response.url());
          return response.request().method() === 'GET' && url.pathname.startsWith(questions + '/') && response.ok();
        },
        { timeout: 90_000 },
      );
      await first.fill('#conv-prompt-input', initialQuestion);
      await first.click('#conv-submit-btn');
      const snapshot = (await (await completed).json()).result;
      verifyAnswer(studio, snapshot, 1);
      await first.locator('.rag-claim').filter({ hasText: snapshot.answer }).waitFor();
      await first.locator('.rag-files summary').first().click();
      for (const [path, start, end] of ranges) {
        await first.getByText(path + ':' + start + '-' + end, { exact: true }).click();
        const panel = first.locator('#rag-panel');
        await panel.getByRole('button', { name: path + ':' + start + '-' + end, exact: true }).waitFor();
        const lines = await panel.locator('.rag-line').evaluateAll(rows =>
          rows.map(row => ({
            number: Number(row.querySelector('i').textContent),
            text: [...row.querySelectorAll('span,mark')].map(part => part.textContent).join(''),
          })),
        );
        const source = excerpt(studio.root, path, start, end).split('\n');
        const indent = Math.min(...source.map(line => line.search(/\S/u)));
        assert.deepEqual(
          lines,
          source.map((line, i) => ({ number: start + i, text: line.slice(indent) })),
        );
        await panel.getByRole('button', { name: 'Close source' }).click();
      }
      await first.close();

      // Studio keeps drafts per tab. Reopen the public session route in a completely fresh context.
      const token = studio.token;
      const page = await fresh(token);
      const session = questions + '/' + encodeURIComponent(snapshot.sessionId);
      const turns = session + '/tasks/' + encodeURIComponent(snapshot.taskId) + '/turns';
      const request = (tab, path, data) =>
        tab.evaluate(
          async ({ token, path, data }) => {
            const response = await fetch(path, {
              method: data ? 'POST' : 'GET',
              headers: { 'x-operator-token': token, 'content-type': 'application/json' },
              ...(data ? { body: JSON.stringify(data) } : {}),
              signal: AbortSignal.timeout(15_000),
              redirect: 'error',
            });
            return { status: response.status, body: await response.json() };
          },
          { token, path, data },
        );
      const before = studio.calls.length;
      const reopened = await request(page, session);
      assert.equal(reopened.status, 200);
      assert.deepEqual(reopened.body.result, snapshot);
      assert.equal(studio.calls.length, before);
      const submit = { question: followup, expectedSessionVersion: snapshot.sessionVersion, expectedTurnId: snapshot.turnId };
      const receipt = await request(page, turns, submit);
      assert.equal(receipt.status, 202);
      const deadline = Date.now() + 90_000;
      let next;
      do {
        assert.ok(Date.now() < deadline, 'follow-up deadline');
        await pause(300);
        const refresh = await request(page, session);
        assert.equal(refresh.status, 200);
        next = refresh.body.result;
      } while (next.status === 'running');
      assert.equal(next.taskId, snapshot.taskId);
      assert.equal(next.sessionId, snapshot.sessionId);
      assert.notEqual(next.turnId, snapshot.turnId);
      assert.ok(next.sessionVersion > snapshot.sessionVersion);
      verifyAnswer(studio, next, 2);
      assert.equal(forbidden.length, 0);
      await page.close();
      done();

      await studio.revoke();
      const count = studio.calls.length;
      const revoked = await fresh(token);
      for (const [path, data] of [[session], [turns, { ...submit, expectedSessionVersion: next.sessionVersion, expectedTurnId: next.turnId }], [questions, { question: initialQuestion }]]) {
        const response = await request(revoked, path, data);
        assert.equal(response.status, 401);
        assert.equal(response.body.ok, false);
        assert.doesNotMatch(JSON.stringify(response.body), /\.py|apply_discount|SAVE10|excerpt|citations/u);
      }
      await revoked.fill('#conv-prompt-input', initialQuestion);
      const refused = revoked.waitForResponse(response => new URL(response.url()).pathname === questions);
      await revoked.click('#conv-submit-btn');
      assert.equal((await refused).status(), 401);
      assert.equal(await revoked.locator('.rag-claim,.rag-line,.rag-ref').count(), 0);
      assert.equal(studio.calls.length, count);
      assert.equal(studio.errors.length, 0);
      assert.equal(forbidden.length, 0);
      await revoked.close();
      // The session still exists under the authorized operator after rotation.
      const persisted = await fetch(studio.url + '/api/uc02/sessions/' + encodeURIComponent(studio.requests[0].identity.sessionId), {
        headers: { origin: studio.url, 'x-operator-token': studio.token },
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(persisted.status, 200);
      assert.equal((await persisted.json()).result.sessionVersion, next.sessionVersion);
      assert.equal(studio.calls.length, count);
      done();
    } finally {
      await studio.close();
    }
  } finally {
    await browser.close();
  }
}

async function main(action) {
  const { PR_HEAD: head, PR_BASE: base, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary } = process.env;
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
  const identity = { head, tree: git('rev-parse', 'HEAD^{tree}'), run, attempt };
  const report = join(temp, 'answers-' + run + '-' + attempt + '.json');
  const print = rows => appendFileSync(summary, rows.map(row => '- ' + JSON.stringify(row) + '\n').join(''));
  if (action === 'select') {
    const { relevant } = await import(pathToFileURL(join(temp, 'base-policy.mjs')));
    const paths = git('diff', '--no-renames', '--name-only', '-z', base + '...' + head)
      .split('\0')
      .filter(Boolean);
    const required = selected(paths, relevant);
    if (!required) print(scenarios.map(id => result(id, identity, 'excluded', 'unrelated')));
    appendFileSync(process.env.GITHUB_OUTPUT, 'required=' + required + '\n');
  } else if (action === 'run') {
    let completed = 0;
    try {
      await journey(() => {
        completed++;
      });
      assert.equal(completed, scenarios.length);
      writeFileSync(report, JSON.stringify(scenarios.map(id => result(id, identity, 'passed', 'verified'))), { flag: 'wx' });
    } catch {
      if (completed === scenarios.length) completed--;
      print(
        scenarios.map((id, i) =>
          result(id, identity, i < completed ? 'passed' : i === completed ? 'failed' : 'blocked', i < completed ? 'verified' : i === completed ? 'journey-failure' : 'prerequisite'),
        ),
      );
      throw new Error('answer journey failed');
    }
  } else {
    assert.equal(action, 'verify');
    const rows = JSON.parse(readFileSync(report, 'utf8'));
    verify(rows, identity);
    print(rows);
  }
}

if (import.meta.main) await main(process.argv[2]);
