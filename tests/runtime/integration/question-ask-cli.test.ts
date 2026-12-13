import { controlledRewrite } from '../support/questions/rewrite-wire.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runQuestionAskCli } from '../../../src/cli/question-ask.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { createControlledQuestionReranker } from '../../../src/questions/reranker.ts';
import { DEFAULT_GEMINI_MODEL_ID } from '../../../src/runtime/question-provider-gemini.ts';
import { createQuestionRateLimiter } from '../../../src/runtime/question-rate-limiter.ts';

test('question-ask CLI supports single-turn cited Q&A on uncommitted files without git commit or secrets leakage', async () => {
  const ws = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-single-')));
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-state-')));
  try {
    await writeFile(join(ws, 'math.py'), 'def multiply(a: int, b: int) -> int:\n    return a * b\n', 'utf8');
    const fakeKey = 'AIzaSyAskCliSingleTurnFakeKey987654';
    const stdout: string[] = [];
    const stderr: string[] = [];
    let clock = Date.now() - 100_000;
    const limiter = createQuestionRateLimiter({
      maxRpm: 1,
      maxTpm: 220_000,
      maxRpd: 480,
      now: () => clock,
      async sleep(ms) {
        clock += ms;
      },
    });
    // Prime 1 slot so the answer turn incurs a visible 60s wait in rateLimitWaitMs output
    await limiter.acquireGenerate(50, new AbortController().signal, clock + 200_000);

    const res = await runQuestionAskCli(['--workspace', ws, '--state-dir', stateDir, '--question', 'What does multiply do?'], {
      env: { GEMINI_API_KEY: fakeKey },
      rateLimiter: limiter,
      createModels: () => ({
        embedding: createControlledQuestionEmbedding(
          { id: 'embed-ask/1', dimension: 4, maxTokens: 512 },
          () => [2],
          () => [1, 0, 0, 0],
        ),
        reranker: createControlledQuestionReranker({ id: 'rerank-ask/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
      }),
      fetch: async (url, init) => {
        if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 210 });
        const rewrite = controlledRewrite(init, 210);
        if (rewrite) return rewrite;
        const body = JSON.parse(String(init?.body)) as { contents: [{ parts: [{ text: string }] }] };
        const envelope = JSON.parse(body.contents[0].parts[0].text) as { evidence: { spans: { evidenceId: string }[] } };
        const evId = envelope.evidence.spans[0]?.evidenceId ?? '';
        return Response.json({
          modelVersion: DEFAULT_GEMINI_MODEL_ID,
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: 'answer',
                      claims: [{ claimId: 'c1', text: 'multiply returns the product a * b.', kind: 'inference', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 2 } }] }],
                      limitations: [],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 210, candidatesTokenCount: 25, totalTokenCount: 235 },
        });
      },
      stdout: l => stdout.push(l),
      stderr: l => stderr.push(l),
    });

    assert.equal(res.exitCode, 0, stderr.join(';'));
    const joined = stdout.join('\n');
    assert.equal(joined.includes('Outcome: answered'), true, joined);
    assert.match(joined, /Inference: multiply returns the product/);
    assert.equal(joined.includes('math.py:1-2'), true, joined);
    assert.equal(joined.includes('rateLimitWaitMs=120002'), true, joined);
    assert.equal(joined.includes('calls=2 inputTokens=420 outputTokens=35'), true, joined);
    assert.equal(joined.includes('Remaining Budget: modelCalls='), true, joined);
    assert.equal(/elapsedMs=\d+/u.test(joined), true, joined);
    assert.equal(joined.includes(fakeKey), false);
  } finally {
    await rm(ws, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('question-ask REPL handles clarification continuation and /rebind after uncommitted local edits', async () => {
  const ws = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-repl-')));
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-rstate-')));
  try {
    await writeFile(join(ws, 'calc.py'), 'def compute(x: int) -> int:\n    return x + 1\n', 'utf8');
    const fakeKey = 'AIzaSyAskReplFakeKey1234567890';
    const stdout: string[] = [];
    const stderr: string[] = [];
    let genCall = 0;

    async function* scriptedLines() {
      yield 'How does it work?';
      yield 'I mean compute in calc.py.';
      // Edit local file WITHOUT git commit -> next follow-up fails closed / stale until /rebind!
      await writeFile(join(ws, 'calc.py'), 'def compute(x: int) -> int:\n    return x * 10\n', 'utf8');
      yield 'What does compute return now?';
      yield '/rebind';
      yield 'What does compute return now?';
      yield '/status';
      yield '/quit';
    }

    let clock = Date.now() - 100_000;
    const limiter = createQuestionRateLimiter({
      maxRpm: 12,
      maxTpm: 220_000,
      maxRpd: 480,
      now: () => clock,
      async sleep(ms) {
        clock += ms;
      },
    });

    const res = await runQuestionAskCli(['--workspace', ws, '--state-dir', stateDir], {
      env: { GEMINI_API_KEY: fakeKey },
      rateLimiter: limiter,
      stdinLines: scriptedLines(),
      createModels: () => ({
        embedding: createControlledQuestionEmbedding(
          { id: 'embed-repl/1', dimension: 4, maxTokens: 512 },
          () => [2],
          () => [1, 0, 0, 0],
        ),
        reranker: createControlledQuestionReranker({ id: 'rerank-repl/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
      }),
      fetch: async (url, init) => {
        if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 200 });
        const rewrite = controlledRewrite(init, 200);
        if (rewrite) return rewrite;
        genCall += 1;
        const body = JSON.parse(String(init?.body)) as { contents: [{ parts: [{ text: string }] }] };
        const envelope = JSON.parse(body.contents[0].parts[0].text) as { evidence: { spans: { evidenceId: string; excerpt: string }[] } };
        const ev = envelope.evidence.spans[0];
        assert.ok(ev);
        if (genCall === 1) {
          return Response.json({
            modelVersion: DEFAULT_GEMINI_MODEL_ID,
            candidates: [
              { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'clarify', question: 'Which function?', explanation: 'Intent unclear.', unresolvedReferents: ['it'] }) }] } },
            ],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20, totalTokenCount: 220 },
          });
        }
        return Response.json({
          modelVersion: DEFAULT_GEMINI_MODEL_ID,
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: 'answer',
                      claims: [
                        {
                          claimId: 'c1',
                          text: ev.excerpt.includes('x * 10') ? 'compute returns x * 10.' : 'compute returns x + 1.',
                          kind: 'observation',
                          evidence: [{ evidenceId: ev.evidenceId, range: { startLine: 1, endLine: 2 } }],
                        },
                      ],
                      limitations: [],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 25, totalTokenCount: 225 },
        });
      },
      stdout: l => stdout.push(l),
      stderr: l => stderr.push(l),
    });

    assert.equal(res.exitCode, 0, stderr.join(';'));
    const joined = stdout.join('\n');
    assert.equal(joined.includes('Outcome: awaiting-clarification'), true, joined);
    assert.equal(joined.includes('compute returns x + 1.'), true, joined);
    assert.equal(joined.includes('Outcome: stale-repository') || joined.includes('Outcome: blocked'), true, joined);
    assert.equal(joined.includes('Rebound workspace snapshot:'), true, joined);
    assert.equal(joined.includes('compute returns x * 10.'), true, joined);
    assert.equal(joined.includes(fakeKey), false);
  } finally {
    await rm(ws, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('question-ask surfaces redacted Gemini HTTP error diagnostics instead of silent owner-unavailable', async () => {
  const ws = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-diag-ws-')));
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-diag-state-')));
  try {
    await writeFile(join(ws, 'app.py'), 'def ping() -> str:\n    return "pong"\n', 'utf8');
    const fakeKey = 'AIzaSyAskDiagSecretKeyForRedaction99';
    const stdout: string[] = [];
    const stderr: string[] = [];
    const res = await runQuestionAskCli(['--workspace', ws, '--state-dir', stateDir, '--question', 'What does ping return?'], {
      env: { GEMINI_API_KEY: fakeKey },
      rateLimiter: createQuestionRateLimiter(),
      createModels: () => ({
        embedding: createControlledQuestionEmbedding(
          { id: 'embed-diag/1', dimension: 4, maxTokens: 512 },
          () => [2],
          () => [1, 0, 0, 0],
        ),
        reranker: createControlledQuestionReranker({ id: 'rerank-diag/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
      }),
      fetch: async () => new Response(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: `Unsupported field near ${fakeKey}` } }), { status: 400 }),
      stdout: l => stdout.push(l),
      stderr: l => stderr.push(l),
    });
    assert.equal(res.exitCode, 0);
    const joined = stdout.join('\n');
    assert.equal(joined.includes('Outcome: blocked'), true, joined);
    assert.equal(joined.includes('Reason Code: owner-unavailable'), true, joined);
    assert.equal(joined.includes('Provider Diagnostic: stage=countTokens model=gemini-3.5-flash-lite http=400 apiStatus=INVALID_ARGUMENT'), true, joined);
    assert.equal(/elapsedMs=\d+/u.test(joined), true, joined);
    assert.equal(joined.includes(fakeKey), false);
    assert.equal(stderr.join('\n').includes(fakeKey), false);
  } finally {
    await rm(ws, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('question-ask REPL /quit exits child process cleanly even while stdin pipe stays open', async () => {
  const ws = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-quit-ws-')));
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'slop-ask-quit-state-')));
  try {
    await writeFile(join(ws, 'app.py'), 'def ok() -> int:\n    return 1\n', 'utf8');
    const isTs = import.meta.url.endsWith('.ts');
    const ext = isTs ? 'ts' : 'js';
    const cliHref = new URL(`../../../src/cli/question-ask.${ext}`, import.meta.url).href;
    const embedHref = new URL(`../../../src/questions/embedding.${ext}`, import.meta.url).href;
    const rerankHref = new URL(`../../../src/questions/reranker.${ext}`, import.meta.url).href;
    const script = `
      import { runQuestionAskCli } from ${JSON.stringify(cliHref)};
      import { createControlledQuestionEmbedding } from ${JSON.stringify(embedHref)};
      import { createControlledQuestionReranker } from ${JSON.stringify(rerankHref)};
      const res = await runQuestionAskCli(['--workspace', ${JSON.stringify(ws)}, '--state-dir', ${JSON.stringify(stateDir)}], {
        env: { GEMINI_API_KEY: 'AIzaSyFakeKeyForChildExitTest12345' },
        createModels: () => ({
          embedding: createControlledQuestionEmbedding({ id: 'embed-quit/1', dimension: 4, maxTokens: 512 }, () => [2], () => [1, 0, 0, 0]),
          reranker: createControlledQuestionReranker({ id: 'rerank-quit/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
        }),
      });
      process.exitCode = res.exitCode;
    `;
    const nodeArgs = [...(isTs ? ['--experimental-strip-types'] : []), '--input-type=module', '-e', script];
    const outcome = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, nodeArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      let sentQuit = false;
      child.stdout.on('data', d => {
        out += String(d);
        if (!sentQuit && out.includes('Session=')) {
          sentQuit = true;
          // Intentionally keep child.stdin open after /quit to prove process does not hang waiting for EOF
          child.stdin.write('/quit\n');
        }
      });
      child.stderr.on('data', d => {
        err += String(d);
      });
      // Send /status once REPL starts reading so we know readline is active before /quit
      const starter = setTimeout(() => child.stdin.write('/status\n'), 150);
      const timer = setTimeout(() => {
        clearTimeout(starter);
        child.kill('SIGKILL');
        reject(new Error(`question-ask did not exit after /quit; stdout=${out}; stderr=${err}`));
      }, 10_000);
      child.on('exit', (code, signal) => {
        clearTimeout(starter);
        clearTimeout(timer);
        resolve({ code, signal, stdout: out, stderr: err });
      });
    });
    assert.equal(outcome.code, 0, `stderr=${outcome.stderr}`);
    assert.equal(outcome.signal, null);
    assert.equal(outcome.stdout.includes('Session='), true, outcome.stdout);
  } finally {
    await rm(ws, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  }
});
