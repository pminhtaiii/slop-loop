import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, copyFileSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startWorkspaceUiServer } from '../../src/cli/workspace-ui.ts';

export const initialQuestion = 'How does Store.checkout calculate the order total with SAVE10 using price and apply_discount?';
export const followup = 'Why does it apply the discount twice?';
const claims = ['Checkout applies SAVE10 twice.', 'The price already includes the discount before checkout discounts it again.'];
export const ranges = [
  ['orders.py', 9, 10],
  ['pricing.py', 4, 5],
  ['discounts.py', 1, 2],
];
const model = 'gemini-3.5-flash-lite';
const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/' + model;

export function excerpt(root, path, start, end) {
  assert.ok(ranges.some(([file, lo, hi]) => file === path && start === lo && end === hi));
  const lines = readFileSync(join(root, path), 'utf8').split(/\r?\n/u);
  return lines.slice(start - 1, end).join('\n');
}

function answer(request, root) {
  if (request.phase === 'rewrite') {
    if (request.question === initialQuestion) return { kind: 'unchanged' };
    assert.equal(request.question, followup);
    assert.ok(request.conversation.some(message => message.role === 'user' && message.text === initialQuestion));
    assert.ok(request.conversation.some(message => message.role === 'assistant' && message.text.includes(claims[0])));
    return { kind: 'rewritten', query: 'Why does Store.checkout apply the SAVE10 discount twice using price and apply_discount?' };
  }
  assert.equal(request.evidence.trust, 'untrusted-source');
  const evidence = ranges.map(([path, startLine, endLine]) => {
    const span = request.evidence.spans.find(item => item.path === path && item.range.startLine <= startLine && item.range.endLine >= endLine);
    assert.ok(span, 'missing source ' + path);
    assert.ok(span.excerpt.replaceAll('\r\n', '\n').includes(excerpt(root, path, startLine, endLine)), 'provider source mismatch');
    return { evidenceId: span.evidenceId, range: { startLine, endLine } };
  });
  return { kind: 'answer', claims: [{ claimId: 'discount', kind: 'observation', text: claims[Number(request.question === followup)], evidence }], limitations: [] };
}

// Only the Gemini transport is redirected. Studio and UC-02 still speak authenticated HTTP.
export async function openStudio() {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'answers-')));
  const root = join(work, 'checkout');
  const state = join(tmpdir(), 'slop-loop-uc02-live', createHash('sha256').update(root).digest('hex').slice(0, 16));
  const calls = [],
    requests = [],
    errors = [];
  let ui,
    token = randomUUID(),
    ownsState = false;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      res.setHeader('Content-Type', 'application/json');
      calls.push(req.url);
      if (req.url === '/countTokens') return res.end(JSON.stringify({ totalTokens: 1500 }));
      assert.equal(req.url, '/generateContent');
      const request = JSON.parse(body.contents[0].parts[0].text);
      requests.push(request);
      const decision = answer(request, root);
      res.end(
        JSON.stringify({
          modelVersion: model,
          usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 120, totalTokenCount: 1620 },
          candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(decision) }] } }],
        }),
      );
    } catch (error) {
      errors.push(error);
      res.writeHead(400).end();
    }
  });
  const transport = async (url, init) => {
    const address = new URL(url);
    if (address.hostname === '127.0.0.1' && address.protocol === 'http:' && address.pathname.startsWith('/api/uc02/')) {
      return fetch(url, { ...init, redirect: 'error' });
    }
    if (![endpoint + ':countTokens', endpoint + ':generateContent'].includes(address.href)) {
      const error = new Error('unexpected transport destination');
      errors.push(error);
      throw error;
    }
    return fetch('http://127.0.0.1:' + server.address().port + '/' + address.href.split(':').at(-1), {
      method: init.method,
      body: init.body,
      signal: init.signal,
      redirect: 'error',
    });
  };
  const start = () =>
    startWorkspaceUiServer({
      live: true,
      port: 0,
      repoRoot: root,
      storeRoot: join(work, 'studio'),
      token,
      env: { GOOGLE_API_KEY: 'local-only', GEMINI_MODEL_ID: model },
      fetch: transport,
      studio: {},
    });
  const close = async () => {
    try {
      await ui?.close();
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
      if (ownsState) rmSync(state, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  };
  try {
    mkdirSync(root);
    for (const [file] of ranges) copyFileSync(join('scripts/pilot/target', file), join(root, file));
    mkdirSync(join(tmpdir(), 'slop-loop-uc02-live'), { recursive: true });
    mkdirSync(state);
    ownsState = true;
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    ui = await start();
    return {
      root,
      state,
      calls,
      requests,
      errors,
      close,
      get url() {
        return ui.url;
      },
      get token() {
        return token;
      },
      async revoke() {
        await ui.close();
        ui = undefined;
        token = randomUUID();
        ui = await start();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export function verifyAnswer(studio, snapshot, turn) {
  if (studio.errors.length) throw studio.errors[0];
  assert.equal(snapshot.kind, 'answered');
  assert.equal(snapshot.answer, claims[turn - 1]);
  assert.equal(snapshot.citations.length, 3);
  const dir = join(studio.state, 'index');
  const files = readdirSync(dir).filter(file => file.endsWith('.sqlite'));
  assert.equal(files.length, 1);
  const db = new DatabaseSync(join(dir, files[0]), { readOnly: true });
  try {
    assert.deepEqual(
      db
        .prepare('SELECT DISTINCT path FROM chunks ORDER BY path')
        .all()
        .map(row => row.path),
      ranges.map(([path]) => path).sort(),
    );
  } finally {
    db.close();
  }
  const records = join(studio.state, 'store', 'records');
  const stored = readdirSync(records)
    .filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(join(records, name), 'utf8')).payload);
  assert.equal(stored.length, 1);
  const session = stored[0];
  const rewrites = studio.requests.filter(request => request.phase === 'rewrite');
  assert.equal(rewrites.length, turn);
  assert.equal(rewrites.at(-1).question, turn === 1 ? initialQuestion : followup);
  for (const request of studio.requests) {
    assert.equal(request.identity.sessionId, session.sessionId);
    assert.equal(request.identity.taskId, snapshot.taskId);
  }
  const op = session.operations.find(row => row.turnId === snapshot.turnId);
  assert.equal(op.taskId, snapshot.taskId);
  assert.equal(op.kind, turn === 1 ? 'start-task' : 'continue-task');
  assert.equal(op.result.citations.length, 3);
  assert.equal(op.status, 'completed');
  assert.equal(session.operations.length, turn);
  for (const [path, startLine, endLine] of ranges) {
    const citation = snapshot.citations.find(c => c.path === path);
    assert.equal(citation.startLine, startLine);
    assert.equal(citation.endLine, endLine);
    assert.equal(citation.excerpt, excerpt(studio.root, path, startLine, endLine));
    const source = op.result.citations.find(c => c.path === path);
    assert.equal(source.evidenceId, citation.evidenceId);
    assert.deepEqual(source.range, { startLine, endLine });
  }
}
