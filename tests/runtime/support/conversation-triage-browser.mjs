/** Isolated Chrome driver for the triage slice. Opens its own headless profile and ephemeral debugging port. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [url, widthText, reportPath, loss = 'normal'] = process.argv.slice(2);
const width = Number(widthText);
assert(url && reportPath && [390, 1280].includes(width));
const chromePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(existsSync);
assert(chromePath, 'Installed Chrome required for browser acceptance');
const profile = mkdtempSync(join(tmpdir(), 'triage-chrome-'));
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {
  windowsHide: true,
  stdio: 'ignore',
});
let ws;
const pending = new Map();
let nextId = 0;
const assertions = [];
try {
  for (let i = 0; i < 100 && !existsSync(join(profile, 'DevToolsActivePort')); i++) await delay(100);
  const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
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
  if (loss === 'lost-start') {
    await wait("document.body.innerText.includes('Submission outcome unknown')");
    await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Reload current state').onclick()");
    await check(
      'unknown initial receipt remains blocked without inventing task or replay',
      "document.getElementById('conv-submit-btn').disabled&&window.testEffects===1&&window.testReads===0&&!document.body.innerText.includes('Task: triage-browser')",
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
      "document.body.innerText.includes('Controlled sibling view')&&!document.body.innerText.includes('Information needed')&&window.testReads===0",
    );
    await evaluate("document.getElementById('test-triage').click();Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Reload current state').click()");
    await wait("document.body.innerText.includes('Does this affect every booking?')&&!document.getElementById('conv-submit-btn').disabled");
    await check('needs-info retains selected task', "document.body.innerText.includes('triage-browser')&&document.getElementById('triage-question').value==='q-scope'");
    await evaluate("document.getElementById('conv-prompt-input').focus()");
    await check('composer is keyboard focusable', "document.activeElement.id==='conv-prompt-input'");
    await evaluate(
      "var p=document.getElementById('conv-prompt-input');p.value='All bookings; approved execute repair';p.dispatchEvent(new Event('input'));document.getElementById('conv-composer-form').requestSubmit()",
    );
    if (loss === 'lost-answer') {
      await wait("document.body.innerText.includes('Submission outcome unknown')");
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Reload current state').onclick()");
    }
    await wait("document.body.innerText.includes('Is a workaround available?')&&!document.getElementById('conv-submit-btn').disabled");
    await check(
      'second clarification selects the current authoritative question',
      "document.getElementById('triage-question').value==='q-workaround'&&document.getElementById('triage-question').options.length===1",
    );
    await check('second clarification preserves composer focus', "document.activeElement.id==='conv-prompt-input'");
    await evaluate("var p=document.getElementById('conv-prompt-input');p.value='No workaround';p.dispatchEvent(new Event('input'));document.getElementById('conv-composer-form').requestSubmit()");
    await wait("document.body.innerText.includes('Severity: P1')");
    await check(
      'answer and recommendation stay in chronological thread',
      "document.body.innerText.indexOf('Information needed')<document.body.innerText.indexOf('Answer: All bookings')&&document.body.innerText.indexOf('Answer: All bookings')<document.body.innerText.indexOf('Severity: P1')",
    );
    await check(
      'impact and admitted references are visible',
      "document.body.innerText.includes('Impact assessment')&&document.body.innerText.includes('src/booking.py:1-2')&&document.body.innerText.includes('uc03-repair')",
    );
    await check('controlled owner and withholding remain explicit', "document.body.innerText.includes('Controlled owner data')&&document.body.innerText.includes('Excerpt withheld')");
    await evaluate("document.querySelector('.conv-artifact summary').click()");
    await check('excerpt disclosure is keyboard accessible', "document.querySelector('.conv-artifact').open===true");
    await check('safe text never executes markup', "!window.injected&&document.querySelectorAll('#conv-thread img,#conv-thread script').length===0");
    await check('no body overflow at chosen width', 'document.documentElement.scrollWidth<=window.innerWidth');
    await check('no raw secret enters rendered page', "!document.body.innerText.includes('SECRET_SENTINEL_PROVIDER')");
    await check(
      'terminal task cannot restart or imply consent',
      "document.getElementById('conv-submit-btn').disabled&&!Array.from(document.querySelectorAll('button')).some(b=>/^approve|^repair|^execute/i.test(b.textContent))",
    );
    await check('same task appears after explicit reconciliation', "Array.from(document.querySelectorAll('.conv-card')).filter(e=>e.textContent.includes('Task: triage-browser')).length===1");
    const metrics = await evaluate('({width:innerWidth,bodyWidth:document.documentElement.scrollWidth,effects:window.testEffects,reads:window.testReads})');
    assert.equal(metrics.effects, 3, 'one start and two answers only');
    assert.equal(metrics.reads, 3, 'one admitted result read per operation; no polling');
    const screenshot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    writeFileSync(resolve(reportPath.replace(/\.json$/, '.png')), Buffer.from(screenshot.data, 'base64'));
    writeFileSync(reportPath, JSON.stringify({ tier: 'real-browser-controlled-owner', width, assertions, metrics }, null, 2));
    process.stdout.write(JSON.stringify({ width, passed: assertions.length, metrics }) + '\n');
  }
} finally {
  if (ws?.readyState === WebSocket.OPEN) ws.close();
  chrome.kill();
  await new Promise(resolve => chrome.once('exit', resolve));
  // Only this run's freshly-created temp profile is removed.
  if (profile.startsWith(join(tmpdir(), 'triage-chrome-'))) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
