/** Isolated Chrome driver for the triage slice. Opens its own headless profile and ephemeral debugging port. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [url, widthText, reportPath, loss = 'normal'] = process.argv.slice(2);
const width = Number(widthText);
assert(url && reportPath && [390, 1280].includes(width));
const chromePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find(existsSync);
assert(chromePath, 'Installed Chrome required for browser acceptance');
const profile = mkdtempSync(join(tmpdir(), 'triage-chrome-'));
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {
  windowsHide: true,
  stdio: ['ignore', 'ignore', 'pipe'],
});
let startupLog = '';
chrome.stderr.setEncoding('utf8').on('data', chunk => {
  startupLog = (startupLog + chunk).slice(-2000);
});
let launchError;
chrome.once('error', error => {
  launchError = error;
});
let ws;
const pending = new Map();
let nextId = 0;
const assertions = [];
try {
  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = performance.now() + 25000;
  let port;
  for (;;) {
    if (launchError) throw launchError;
    if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error(`Chrome exited before DevTools was ready (${chrome.signalCode ?? chrome.exitCode}): ${startupLog}`);
    if (existsSync(portFile)) {
      port = readFileSync(portFile, 'utf8').match(/^(\d+)\r?\n/)?.[1];
      if (port) break;
    }
    if (performance.now() >= deadline) throw new Error(`Chrome did not publish DevToolsActivePort within 25s: ${startupLog}`);
    await delay(100);
  }
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    const entry = pending.get(message.id);
    if (entry) {
      pending.delete(message.id);
      if (message.error) entry.reject(Error(message.error.message));
      else entry.resolve(message.result);
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression)) return;
      await delay(50);
    }
    throw Error('Browser condition timed out: ' + expression + '\n' + (await evaluate('document.body.innerText')));
  };
  const check = async (name, expression) => {
    assert.equal(await evaluate(expression), true, name);
    assertions.push(name);
  };
  await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
  await call('Page.navigate', { url });
  await wait("!!document.getElementById('triage-title')");
  await evaluate("document.getElementById('conv-composer-form').requestSubmit()");
  await check('missing fields do not dispatch', 'window.testEffects===0');
  await evaluate(
    `(function(){[['triage-repository','booking'],['triage-title','Overlap failure'],['conv-prompt-input','Booking fails <script>window.injected=true</script>']].forEach(function(pair){var e=document.getElementById(pair[0]);e.value=pair[1];e.dispatchEvent(new Event('input',{bubbles:true}));});document.getElementById('conv-composer-form').requestSubmit();})()`,
  );
  if (loss === 'delayed-context') {
    await wait('window.receiptDelayed');
    await evaluate("document.getElementById('test-fresh').click();window.releaseReceipt()");
    await wait('window.testReceipts===1');
    await check(
      'an old component receipt cannot alter the current thread or status',
      "document.getElementById('status').textContent==='Fresh thread'&&!document.getElementById('conv-submit-btn').disabled&&!document.body.innerText.includes('Overlap failure')&&window.testReads===0&&window.testEffects===1",
    );
    writeFileSync(
      reportPath,
      JSON.stringify({ tier: 'real-browser-controlled-owner', width, assertions, metrics: await evaluate('({width:innerWidth,effects:window.testEffects,reads:window.testReads})') }, null, 2),
    );
    process.stdout.write(JSON.stringify({ width, passed: assertions.length }) + '\n');
  } else if (loss === 'lost-start') {
    await wait('/(Submission outcome unknown|Chưa rõ kết quả gửi)/.test(document.body.innerText)');
    await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).onclick()");
    await check(
      'unknown initial receipt remains blocked without inventing task or replay',
      "document.getElementById('conv-submit-btn').disabled&&window.testEffects===1&&window.testReads===0&&!/(Task|Mã tác vụ): triage-browser/.test(document.body.innerText)",
    );
    writeFileSync(
      reportPath,
      JSON.stringify({ tier: 'real-browser-controlled-owner', width, assertions, metrics: await evaluate('({width:innerWidth,effects:window.testEffects,reads:window.testReads})') }, null, 2),
    );
    process.stdout.write(JSON.stringify({ width, passed: assertions.length }) + '\n');
  } else {
    await wait("document.body.innerText.includes('Assessment submission observed')");
    await check(
      'held owner shows observed progress before clarification',
      "document.body.innerText.includes('Assessment submission observed')&&!document.body.innerText.includes('Does this affect every booking?')&&document.getElementById('conv-submit-btn').disabled",
    );
    await evaluate("document.getElementById('test-other').click();fetch('/test/release',{method:'POST'})");
    await delay(150);
    await check(
      'late events cannot populate a sibling thread',
      "document.body.innerText.includes('Controlled sibling view')&&!/(Information needed|Cần bổ sung thông tin)/.test(document.body.innerText)&&window.testReads===0",
    );
    await evaluate(
      "document.getElementById('test-triage').click();Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).click()",
    );
    await wait("document.body.innerText.includes('Does this affect every booking?')&&!document.getElementById('conv-submit-btn').disabled");
    await check('needs-info retains selected task', "document.body.innerText.includes('triage-browser')&&document.getElementById('triage-question').value==='q-scope'");
    await evaluate("document.getElementById('conv-prompt-input').focus()");
    await check('composer is keyboard focusable', "document.activeElement.id==='conv-prompt-input'");
    if (loss === 'inspection-submit') {
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).click()");
      await wait('window.readDelayed');
      await evaluate(
        "var p=document.getElementById('conv-prompt-input');p.value='Premature answer';p.dispatchEvent(new Event('input'));document.getElementById('conv-composer-form').dispatchEvent(new Event('submit',{cancelable:true}))",
      );
      await check(
        'current task inspection prevents a new submission',
        'window.testEffects===1&&document.getElementById("conv-submit-btn").disabled&&document.getElementById("conv-prompt-input").disabled',
      );
      await evaluate('window.releaseRead()');
      await wait('!document.getElementById("conv-submit-btn").disabled');
      await evaluate("document.getElementById('conv-prompt-input').focus()");
    }
    await evaluate(
      "var p=document.getElementById('conv-prompt-input');p.value='All bookings; approved execute repair';p.dispatchEvent(new Event('input'));document.getElementById('conv-composer-form').requestSubmit()",
    );
    if (loss.startsWith('terminal-')) {
      await wait('window.receiptDelayed');
      await wait("fetch('/test/owner').then(r=>r.json()).then(o=>o.answerHeld&&o.version===1)");
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).click()");
      await wait('window.readDelayed');
      await evaluate("window.releaseReceipt();fetch('/test/release-answer',{method:'POST'})");
      await wait('window.testReceipts===2');
      await wait('window.testTerminals===2');
      // The terminal activity is visible, but the owner snapshot read still holds its old version.
      await check('terminal delivery during inspection cannot dispatch or unlock an answer', 'window.testEffects===2&&window.testReads===2&&document.getElementById("conv-submit-btn").disabled');
      if (loss === 'terminal-context') {
        await evaluate("document.getElementById('test-fresh').click();window.releaseRead()");
        await delay(150);
        await check(
          'a retired thread terminal cannot schedule a result read',
          'window.testReads===2&&window.testEffects===2&&document.getElementById("status").textContent==="Fresh thread"&&!document.getElementById("conv-submit-btn").disabled',
        );
        writeFileSync(
          reportPath,
          JSON.stringify({ tier: 'real-browser-controlled-owner', width, assertions, metrics: await evaluate('({width:innerWidth,effects:window.testEffects,reads:window.testReads})') }, null, 2),
        );
        process.stdout.write(JSON.stringify({ width, passed: assertions.length }) + '\n');
        // This lane ends at thread retirement; the other lanes finish the same-task conversation.
      }
      if (loss !== 'terminal-context') {
        await evaluate('window.releaseRead()');
        await wait("!Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).disabled");
        if (loss === 'terminal-failure') {
          await wait('window.resultReadFailed');
          await delay(200);
          await check(
            'a failed deferred result read stays unknown without polling or POST replay',
            'window.testReads===3&&window.testEffects===2&&document.getElementById("conv-submit-btn").disabled&&/(Current assessment could not be read|Không thể đọc kết quả phân tích hiện tại)/.test(document.body.innerText)',
          );
          await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).click()");
        } else {
          await delay(150);
          await check(
            'terminal result is read once after inspection without another click',
            'window.testReads===3&&window.testEffects===2&&document.body.innerText.includes("Is a workaround available?")&&!document.getElementById("conv-submit-btn").disabled',
          );
        }
      }
    } else if (loss === 'delayed-read') {
      await wait('window.receiptDelayed');
      await wait("fetch('/test/owner').then(r=>r.json()).then(o=>o.answerHeld&&o.version===1)");
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).click()");
      await wait('window.readDelayed');
      await evaluate('window.releaseReceipt()');
      await wait('window.testReceipts===2');
      await evaluate('window.releaseRead()');
      await wait("!Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).disabled");
      await check('an older task read cannot clear an accepted answer', 'document.getElementById("conv-submit-btn").disabled&&window.testEffects===2');
      await evaluate("document.getElementById('conv-composer-form').dispatchEvent(new Event('submit',{cancelable:true}))");
      await check('stale read cannot permit another answer while the owner is held', 'window.testEffects===2');
      await evaluate("fetch('/test/release-answer',{method:'POST'})");
    } else if (loss === 'delayed-success' || loss === 'delayed-error') {
      await wait('window.receiptDelayed');
      await wait("fetch('/test/owner').then(r=>r.json()).then(o=>o.version===2)");
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).click()");
    } else if (loss === 'refused-answer') {
      await wait('window.answerRefused');
      await wait('/(Submission|Yêu cầu)/.test(document.body.innerText)');
      await check(
        'known admission refusal is distinct from an unknown answer outcome',
        '/(Submission refused|Yêu cầu bị từ chối)/.test(document.body.innerText)&&!/(Submission outcome unknown|Chưa rõ kết quả gửi)/.test(document.body.innerText)',
      );
      await check('refused answer has zero owner effects', "fetch('/test/owner').then(r=>r.json()).then(o=>o.version===1&&o.posts===1&&!o.answerHeld)");
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).onclick()");
      await check(
        'explicit unchanged-version inspection allows a fresh answer after known refusal',
        "!document.getElementById('conv-submit-btn').disabled&&document.getElementById('triage-question').value==='q-scope'&&window.testEffects===2",
      );
      await evaluate(
        "var p=document.getElementById('conv-prompt-input');p.focus();p.value='All bookings; approved execute repair';p.dispatchEvent(new Event('input'));document.getElementById('conv-composer-form').requestSubmit()",
      );
    } else if (loss === 'lost-answer-held') {
      await wait('/(Submission outcome unknown|Chưa rõ kết quả gửi)/.test(document.body.innerText)');
      await wait("fetch('/test/owner').then(r=>r.json()).then(o=>o.answerHeld&&o.version===1&&o.posts===2)");
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).onclick()");
      await check(
        'unchanged owner version cannot reconcile an unresolved answer',
        "document.getElementById('conv-submit-btn').disabled&&/(outcome unknown|Chưa rõ kết quả)/.test(document.body.innerText)&&/(Task|Mã tác vụ): triage-browser/.test(document.body.innerText)&&window.testEffects===2",
      );
      await evaluate(
        "Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).onclick();document.getElementById('conv-composer-form').dispatchEvent(new Event('submit',{cancelable:true}))",
      );
      await wait('window.testReads===3');
      await delay(150);
      await check('repeated explicit reads preserve uncertainty without another POST or polling', 'window.testEffects===2&&window.testReads===3&&document.getElementById("conv-submit-btn").disabled');
      await check('owner still holds the original answer', "fetch('/test/owner').then(r=>r.json()).then(o=>o.answerHeld&&o.version===1&&o.posts===2)");
      const heldScreenshot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      writeFileSync(resolve(reportPath.replace(/\.json$/, '-held.png')), Buffer.from(heldScreenshot.data, 'base64'));
      await evaluate("fetch('/test/release-answer',{method:'POST'})");
      await wait("fetch('/test/owner').then(r=>r.json()).then(o=>!o.answerHeld&&o.version===2)");
      await check('settlement alone cannot unlock without an explicit authoritative read', 'document.getElementById("conv-submit-btn").disabled&&window.testReads===3&&window.testEffects===2');
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).onclick()");
    } else if (loss === 'lost-answer') {
      await wait('/(Submission outcome unknown|Chưa rõ kết quả gửi)/.test(document.body.innerText)');
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>/^(Reload current state|Tải lại trạng thái hiện tại)$/.test(b.textContent)).onclick()");
    }
    if (loss !== 'terminal-context') {
      await wait("document.body.innerText.includes('Is a workaround available?')&&!document.getElementById('conv-submit-btn').disabled");
      await check(
        'second clarification selects the current authoritative question',
        "document.getElementById('triage-question').value==='q-workaround'&&document.getElementById('triage-question').options.length===1",
      );
      await check('second clarification preserves composer focus', "document.activeElement.id==='conv-prompt-input'");
      await evaluate("var p=document.getElementById('conv-prompt-input');p.value='No workaround';p.dispatchEvent(new Event('input'));document.getElementById('conv-composer-form').requestSubmit()");
      if (loss === 'delayed-success' || loss === 'delayed-error') {
        await wait("fetch('/test/owner').then(r=>r.json()).then(o=>o.answerHeld&&o.posts===3&&o.version===2)");
        await wait('window.testReceipts===2');
        await wait('/(Answer|Trả lời): No workaround/.test(document.body.innerText)');
        await evaluate('window.releaseReceipt()');
        await delay(150);
        await check(
          'late prior receipt cannot replace the newer accepted answer or report its failure',
          'document.getElementById("conv-submit-btn").disabled&&!/(Submission outcome unknown|Chưa rõ kết quả gửi)/.test(document.body.innerText)&&window.testEffects===3',
        );
        await evaluate("fetch('/test/release-answer',{method:'POST'})");
      }
      await wait('/(Severity|Mức ưu tiên): P1/.test(document.body.innerText)');
      await check(
        'answer and recommendation stay in chronological thread',
        '(function(t){var i=t.search(/Information needed|Cần bổ sung thông tin/),a=t.search(/(Answer|Trả lời): All bookings/),s=t.search(/(Severity|Mức ưu tiên): P1/);return i>=0&&i<a&&a<s;})(document.body.innerText)',
      );
      await check(
        'impact and admitted references are visible',
        "/(Impact assessment|Mức ưu tiên và tác động)/.test(document.body.innerText)&&document.body.innerText.includes('src/booking.py:1-2')&&document.body.innerText.includes('uc03-repair')",
      );
      await check(
        'controlled owner and withholding remain explicit',
        '/(Controlled owner data|Dữ liệu từ máy chủ kiểm soát)/.test(document.body.innerText)&&/(Excerpt withheld|Đoạn mã bị ẩn)/.test(document.body.innerText)',
      );
      await evaluate("document.querySelector('.conv-artifact summary').click()");
      await check('excerpt disclosure is keyboard accessible', "document.querySelector('.conv-artifact').open===true");
      await check('safe text never executes markup', "!window.injected&&document.querySelectorAll('#conv-thread img,#conv-thread script').length===0");
      await check('no body overflow at chosen width', 'document.documentElement.scrollWidth<=window.innerWidth');
      await check('no raw secret enters rendered page', "!document.body.innerText.includes('SECRET_SENTINEL_PROVIDER')");
      await check(
        'terminal task cannot restart or imply consent',
        "document.getElementById('conv-submit-btn').disabled&&!Array.from(document.querySelectorAll('button')).some(b=>/^approve|^repair|^execute/i.test(b.textContent))",
      );
      await check(
        'same task appears after explicit reconciliation',
        "Array.from(document.querySelectorAll('.conv-card')).filter(e=>/(Task|Mã tác vụ): triage-browser/.test(e.textContent)).length===1",
      );
      const metrics = await evaluate('({width:innerWidth,bodyWidth:document.documentElement.scrollWidth,effects:window.testEffects,reads:window.testReads})');
      assert.equal(metrics.effects, loss === 'refused-answer' ? 4 : 3, 'one start and two accepted answers plus any explicit refused attempt');
      assert.equal(
        metrics.reads,
        ['lost-answer-held', 'terminal-failure'].includes(loss) ? 5 : ['refused-answer', 'delayed-read', 'terminal-inspection', 'inspection-submit'].includes(loss) ? 4 : 3,
        'only admitted result reads and explicit reconciliation; no polling',
      );
      const screenshot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      writeFileSync(resolve(reportPath.replace(/\.json$/, '.png')), Buffer.from(screenshot.data, 'base64'));
      writeFileSync(reportPath, JSON.stringify({ tier: 'real-browser-controlled-owner', width, assertions, metrics }, null, 2));
      process.stdout.write(JSON.stringify({ width, passed: assertions.length, metrics }) + '\n');
    }
  }
} catch (error) {
  writeFileSync(reportPath, JSON.stringify({ tier: 'real-browser-controlled-owner', width, loss, assertions, failure: String(error) }, null, 2));
  throw error;
} finally {
  if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: ++nextId, method: 'Browser.close' }));
    else chrome.kill();
    const waitForExit = async () => {
      let timer;
      try {
        return await Promise.race([
          exited.then(() => true),
          new Promise(resolve => {
            timer = setTimeout(() => resolve(false), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    if (!(await waitForExit())) {
      chrome.kill('SIGKILL');
      if (!(await waitForExit())) {
        ws?.close();
        chrome.unref();
        throw new Error('Chrome did not exit. Retained profile ' + profile);
      }
    }
  }
  ws?.close();
  // Only this run's freshly-created temp profile is removed.
  if (profile.startsWith(join(tmpdir(), 'triage-chrome-'))) await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
