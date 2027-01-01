import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { activityFixture } from './thread-activity-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';

// Hold only the browser-facing activity feed. Sign-in, admission and the
// experiment request still go through Studio and its controlled repair host.
function controlledFeed() {
  const request = window.fetch;
  window.fetch = (url, init) => {
    if (!String(url).startsWith('/api/activity/')) return request(url, init);
    const activityId = decodeURIComponent(url.split('/').pop());
    const nonce = init.headers['x-studio-preview'];
    return new Response(
      new ReadableStream({
        start(controller) {
          let cursor = 0;
          const send = text => controller.enqueue(new TextEncoder().encode(text + '\n\n'));
          const identity = { runId: 'run1', experimentId: 'task1' };
          const turn = { ...identity, role: 'investigator', eventId: 'run1:preview:1:2:investigator', assignment: 1, turn: 2 };
          function event(stage, summary, details) {
            send('data: ' + JSON.stringify({ activityId, sequence: ++cursor, kind: 'progress', stage, summary, details }));
          }
          function frame(name, data) {
            send('event: ' + name + '\ndata: ' + JSON.stringify({ activityId, nonce, cursor, ...turn, ...data }));
          }
          function assign(index, role, summary, confirmedOutcome = true) {
            event('confirmed_transition', summary, {
              ...identity,
              role: 'runtime',
              confirmedOutcome,
              turn: index,
              transition: index === 1 ? 'assignment_start' : 'handoff',
              eventId: 'run1:assign:' + index + ':' + role,
            });
          }
          assign(1, 'investigator', 'Assigned to Investigator. Inspect the failure.');
          event('specialist_turn', 'Specialist turn started.', turn);
          frame('repair-run', {});
          frame('preview', { kind: 'specialist', revision: 1, text: 'I will inspect' });
          window.advanceVoice = () => {
            const next = { kind: 'specialist', revision: 2, text: 'I will inspect the' };
            frame('preview', next);
            frame('preview', { ...next, revision: 3, text: 'I will trace the cause.' });
            frame('preview', { ...next, revision: 3, nonce: 'wrong', text: 'I will inspect the failure.' });
            frame('preview', { ...next, revision: 1, text: 'I will inspect the failure.' });
            frame('preview', { ...next, revision: 3, text: 'private-text' });
            event('verification_1_fail', 'Confirmed by the repair host.', identity);
          };
          window.finishVoice = () => {
            event('commentary', 'I will inspect the failure.', { ...turn, speaker: 'Investigator', confirmedOutcome: false });
            assign(2, 'coder', 'Handed off to Coder. Prepare the patch.');
            assign(3, 'reviewer', 'Handed off to Reviewer. Review the patch.');
            assign(4, 'coder', 'Handed off to Coder. Apply revisions.');
            assign(5, 'reviewer', 'Unconfirmed handoff', false);
            event('confirmed_transition', 'Review requested changes to the patch.', {
              ...identity,
              role: 'runtime',
              confirmedOutcome: true,
              transition: 'revision_requested',
            });
          };
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
}

const browser = await chromium.launch({ channel: 'chrome' });
const session = '.agent-work/2026-12-31/studio36';
try {
  for (const width of [1280, 390])
    for (const lang of ['en', 'vi']) {
      const vi = lang === 'vi';
      const f = await activityFixture({ stop: true });
      const p = await browser.newPage({ locale: lang, viewport: { width, height: width === 390 ? 820 : 840 } });
      try {
        await p.addInitScript(controlledFeed);
        await p.goto(f.ui.url + '/conversation/thread?lang=' + lang);
        const login = p.getByPlaceholder(vi ? 'Mã truy cập' : 'Operator token');
        await login.fill(token);
        await login.press('Enter');
        const prompt = p.getByRole('textbox', { name: vi ? 'Nhắn cho Studio' : 'Message Studio' });
        await prompt.fill(positive);
        await prompt.press('Enter');
        const feed = p.getByRole('article');
        const assignments = feed.getByText(vi ? 'Phân công' : 'Assignments', { exact: true });
        const marker = vi ? 'Bản nháp' : 'Draft';
        await feed.getByText('I will inspect', { exact: true }).waitFor();
        assert.doesNotMatch(await feed.innerText(), /System|Hệ thống|Investigator/);
        await assignments.press('Enter');
        await feed.getByText(/Assigned to Investigator/).waitFor();
        await p.evaluate(() => window.advanceVoice());
        await feed
          .getByRole('paragraph')
          .filter({ hasText: /1 · fail/ })
          .waitFor();
        assert.equal(await feed.getByText(marker, { exact: true }).count(), 1);
        await feed.getByText('I will inspect the', { exact: true }).waitFor();
        assert.doesNotMatch(await feed.innerText(), /private-|trace the cause|inspect the failure\./);
        await p.evaluate(() => window.finishVoice());
        await feed.getByText('Review requested changes to the patch.').waitFor();
        const expanded = await feed.innerText();
        assert.match(expanded, /Investigator.*Inspect[\s\S]*Coder.*Prepare[\s\S]*Reviewer.*Review[\s\S]*Coder.*Apply/);
        assert.doesNotMatch(expanded, /Unconfirmed handoff|Draft|Bản nháp/);
        await assignments.press('Space');
        const visible = await feed.innerText();
        assert.doesNotMatch(visible, /System|Hệ thống|Investigator|Coder|Reviewer|private-/);
        assert.equal(visible.match(/I will inspect/g)?.length, 1);
        assert.match(visible, /1 · fail[\s\S]*I will inspect the failure\.[\s\S]*Review requested changes/);
        if (existsSync(session)) await p.screenshot({ path: session + '/voice-' + lang + '-' + width + '.png' });
        assert.deepEqual(f.effects, ['/api/experiments']);
        assert.deepEqual(f.stopped, []);
        console.log('PASS confirmed assignments, preview binding and review visibility', lang, width);
      } finally {
        await p.close();
        await f.close();
      }
    }
} finally {
  await browser.close();
}
