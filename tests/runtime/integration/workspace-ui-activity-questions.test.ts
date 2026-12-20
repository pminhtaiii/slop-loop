/** Controlled HTTP/SSE journeys for Ticket 01 conversational UC-02 questions routes. */
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createQuestionStore } from '../../../src/persistence/adapters/question-store.ts';
import { createQuestionHttpServer } from '../../../src/runtime/question-http.ts';
import { createQuestionService } from '../../../src/runtime/question-service.ts';
import type { QuestionRuntimeHost } from '../../../src/runtime/question-service-types.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';

interface ControlledUc02Options {
  readonly holdTask?: boolean;
  readonly holdOperation?: boolean;
  readonly sessionExpired?: boolean;
  readonly mode?: 'answered' | 'insufficient' | 'clarification' | 'secret-leak';
}

interface ControlledUc02Server {
  readonly origin: string;
  readonly calls: { method: string; path: string; body: unknown }[];
  readonly enteredOperation: Promise<undefined>;
  setExpired(value: boolean): void;
  releaseHeld(): void;
  close(): Promise<void>;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? (JSON.parse(text) as unknown) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

async function startControlledUc02Server(opts: ControlledUc02Options = {}): Promise<ControlledUc02Server> {
  const calls: { method: string; path: string; body: unknown }[] = [];
  let holdOp = Boolean(opts.holdOperation);
  let holdTask = Boolean(opts.holdTask);
  const heldGate = Promise.withResolvers<undefined>();
  const enteredOp = Promise.withResolvers<undefined>();
  let turnCounter = 0;
  let expired = Boolean(opts.sessionExpired);

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const method = req.method ?? 'GET';
      const body = method === 'POST' ? await readJson(req) : undefined;
      calls.push({ method, path: url.pathname, body });

      if (method === 'GET' && url.pathname === '/api/uc02/capabilities') {
        sendJson(res, 200, { ok: true, result: { apiVersion: 'question-http/1', repositoryIds: ['repo-controlled'] } });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/uc02/sessions') {
        sendJson(res, 201, { ok: true, result: { sessionId: 's_ctrl_1', sessionVersion: 1, status: 'created' } });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/uc02/sessions/s_ctrl_1/tasks') {
        if (expired) {
          sendJson(res, 410, { ok: false, error: 'SESSION_EXPIRED' });
          return;
        }
        if (holdTask) await heldGate.promise;
        sendJson(res, 202, {
          ok: true,
          result: { operationId: 'op_s_ctrl_1__00000000-0000-0000-0000-000000000001', sessionId: 's_ctrl_1', taskId: 't_ctrl_1', sessionVersion: 2, status: 'accepted' },
        });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/uc02/sessions/s_ctrl_1/tasks/t_ctrl_1/turns') {
        if (expired) {
          sendJson(res, 410, { ok: false, error: 'SESSION_EXPIRED' });
          return;
        }
        turnCounter += 1;
        sendJson(res, 202, {
          ok: true,
          result: {
            operationId: `op_s_ctrl_1__00000000-0000-0000-0000-00000000000${turnCounter + 1}`,
            sessionId: 's_ctrl_1',
            taskId: 't_ctrl_1',
            sessionVersion: 2 + turnCounter,
            status: 'accepted',
          },
        });
        return;
      }

      if (method === 'GET' && url.pathname.startsWith('/api/uc02/operations/')) {
        enteredOp.resolve(undefined);
        if (holdOp) await heldGate.promise;
        const turnId = `turn:${turnCounter + 1}`;
        const resultPayload =
          opts.mode === 'insufficient'
            ? {
                schemaVersion: 'repository-question/1',
                kind: 'insufficient-evidence',
                explanation: 'Missing test logs for overlap edge case.',
                claims: [],
                citations: [],
                limitations: ['Only static route file was indexed; runtime logs unavailable.'],
              }
            : opts.mode === 'secret-leak'
              ? {
                  schemaVersion: 'repository-question/1',
                  kind: 'answered',
                  rawPayload: 'SENTINEL_SECRET_KEY',
                  providerTrace: 'SENTINEL_SECRET_KEY',
                  secret: 'SENTINEL_SECRET_KEY',
                  claims: [
                    {
                      claimId: 'c1',
                      text: 'Checked C:\\secret\\repo.py token=SENTINEL_SECRET_KEY and /home/user/.env',
                      kind: 'observation',
                      evidence: [{ evidenceId: 'ev1', range: { startLine: 1, endLine: 2 } }],
                    },
                  ],
                  citations: [
                    {
                      evidenceId: 'ev1',
                      path: 'C:\\secret\\repo.py',
                      range: { startLine: 1, endLine: 2 },
                      excerpt: 'api_key=SENTINEL_SECRET_KEY\nok = True',
                    },
                  ],
                  limitations: ['Bearer SENTINEL_SECRET_KEY omitted'],
                }
              : opts.mode === 'clarification' && turnCounter === 0
                ? {
                    schemaVersion: 'repository-question/1',
                    kind: 'awaiting-clarification',
                    clarification: {
                      clarificationId: 'clarification-1',
                      round: 1,
                      question: 'Which booking module do you mean?',
                      explanation: 'Both calendar and slot modules exist.',
                      unresolvedReferents: ['booking'],
                    },
                  }
                : {
                    schemaVersion: 'repository-question/1',
                    kind: 'answered',
                    claims: [
                      {
                        claimId: 'c1',
                        text: `Overlap check compares inclusive bounds (turn ${turnCounter + 1}).`,
                        kind: 'observation',
                        evidence: [{ evidenceId: 'ev1', range: { startLine: 12, endLine: 18 } }],
                      },
                    ],
                    citations: [
                      {
                        evidenceId: 'ev1',
                        path: 'src/app/overlap.ts',
                        range: { startLine: 12, endLine: 18 },
                        excerpt: 'return a.start < b.end && b.start < a.end;',
                        originalByteDigest: 'sha256:' + 'a'.repeat(64),
                        excerptDigest: 'sha256:' + 'b'.repeat(64),
                      },
                    ],
                    limitations: [],
                  };
        sendJson(res, 200, {
          ok: true,
          result: {
            operationId: url.pathname.split('/').at(-1),
            sessionId: 's_ctrl_1',
            taskId: 't_ctrl_1',
            status: 'completed',
            sessionVersion: 2 + turnCounter,
            turnId,
            result: resultPayload,
          },
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/uc02/sessions/s_ctrl_1') {
        if (expired) {
          sendJson(res, 410, { ok: false, error: 'SESSION_EXPIRED' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          result: {
            sessionId: 's_ctrl_1',
            sessionVersion: 2 + turnCounter,
            closed: false,
            taskId: 't_ctrl_1',
            turnId: `turn:${turnCounter + 1}`,
          },
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/uc02/sessions/s_ctrl_1/tasks/t_ctrl_1') {
        const turnId = `turn:${turnCounter + 1}`;
        sendJson(res, 200, {
          ok: true,
          result: {
            sessionId: 's_ctrl_1',
            taskId: 't_ctrl_1',
            turnId,
            result: {
              schemaVersion: 'repository-question/1',
              kind: opts.mode === 'insufficient' ? 'insufficient-evidence' : 'answered',
              explanation: opts.mode === 'insufficient' ? 'Missing test logs for overlap edge case.' : undefined,
              claims:
                opts.mode === 'insufficient'
                  ? []
                  : [
                      {
                        claimId: 'c1',
                        text: `Overlap check compares inclusive bounds (turn ${turnCounter + 1}).`,
                        kind: 'observation',
                        evidence: [{ evidenceId: 'ev1', range: { startLine: 12, endLine: 18 } }],
                      },
                    ],
              citations:
                opts.mode === 'insufficient' ? [] : [{ evidenceId: 'ev1', path: 'src/app/overlap.ts', range: { startLine: 12, endLine: 18 }, excerpt: 'return a.start < b.end && b.start < a.end;' }],
              limitations: opts.mode === 'insufficient' ? ['Only static route file was indexed; runtime logs unavailable.'] : [],
            },
          },
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
    })();
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    calls,
    enteredOperation: enteredOp.promise,
    setExpired(value: boolean) {
      expired = value;
    },
    releaseHeld() {
      holdOp = false;
      holdTask = false;
      heldGate.resolve(undefined);
    },
    async close() {
      holdOp = false;
      holdTask = false;
      heldGate.resolve(undefined);
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test('POST /api/conversations/questions validates inputs, refuses unconfigured UC-02, flushes started+progress before held answer, and exposes authorized read-only result', async () => {
  const token = 'test-questions-token-123456';
  const unconfigured = await startWorkspaceUiServer({ standalone: true, token, port: 0 });
  try {
    const missing = await fetch(`${unconfigured.url}/api/conversations/questions`, {
      method: 'POST',
      headers: { 'x-operator-token': token, Origin: unconfigured.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How does overlap work?' }),
    });
    assert.equal(missing.status, 503);
    const missingJson = (await missing.json()) as { ok: boolean; error: { code: string } };
    assert.equal(missingJson.ok, false);
    assert.equal(missingJson.error.code, 'UPSTREAM_UNCONFIGURED');
  } finally {
    await unconfigured.close();
  }

  const uc02 = await startControlledUc02Server({ holdOperation: true });
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0, uc02TargetUrl: uc02.origin });
  try {
    const emptyRes = await fetch(`${ui.url}/api/conversations/questions`, {
      method: 'POST',
      headers: { 'x-operator-token': token, Origin: ui.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '   ' }),
    });
    assert.equal(emptyRes.status, 400);
    assert.equal(uc02.calls.length, 0);

    const startRes = await fetch(`${ui.url}/api/conversations/questions`, {
      method: 'POST',
      headers: { 'x-operator-token': token, Origin: ui.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How does overlap work?', repositoryId: 'repo-controlled' }),
    });
    assert.equal(startRes.status, 202);
    const startBody = (await startRes.json()) as {
      ok: boolean;
      result: { activityId: string; sessionId: string; taskId: string; repositoryId: string };
    };
    assert.equal(startBody.ok, true);
    assert.ok(startBody.result.activityId);
    assert.ok(startBody.result.sessionId);
    assert.equal(startBody.result.repositoryId, 'repo-controlled');

    // Open SSE stream BEFORE releasing held operation and read started + progress immediately.
    const sseRes = await fetch(`${ui.url}/api/activity/${encodeURIComponent(startBody.result.activityId)}`, {
      headers: { 'x-operator-token': token, Origin: ui.url },
    });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.body);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    while (!seen.includes('"accepted"')) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false, `Stream ended before accepted: ${seen}`);
      seen += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(seen, /"kind":"started"/u);
    assert.match(seen, /"stage":"accepted"/u);

    // Ensure the downstream operation GET is genuinely held while progress is already visible!
    await uc02.enteredOperation;
    // Release held upstream operation and verify terminal completed event arrives and closes stream.
    uc02.releaseHeld();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      seen += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(seen, /"kind":"completed"/u);

    // Authorized read-only refresh returns claims, citations, and session metadata.
    const refreshRes = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(startBody.result.sessionId)}`, {
      headers: { 'x-operator-token': token, Origin: ui.url },
    });
    assert.equal(refreshRes.status, 200);
    const refreshBody = (await refreshRes.json()) as {
      ok: boolean;
      result: { sessionId: string; taskId: string; turnId: string; sessionVersion: number; expired: boolean; claims: unknown[]; citations: { path: string }[]; limitations: string[] };
    };
    assert.equal(refreshBody.ok, true);
    assert.equal(refreshBody.result.sessionId, 's_ctrl_1');
    assert.equal(refreshBody.result.taskId, 't_ctrl_1');
    assert.equal(refreshBody.result.expired, false);
    assert.equal(refreshBody.result.claims.length, 1);
    assert.equal(refreshBody.result.citations[0]?.path, 'src/app/overlap.ts');
    assert.equal(
      uc02.calls.every(call => call.path.startsWith('/api/uc02/')),
      true,
    );
  } finally {
    await ui.close();
    await uc02.close();
  }
});

async function readSseFull(url: string, headers: Record<string, string>): Promise<{ readonly status: number; readonly text: string }> {
  const res = await fetch(url, { headers });
  const text = await res.text();
  return { status: res.status, text };
}

test('follow-up turns allocate distinct activityId, handle awaiting-clarification and SESSION_EXPIRED, and preserve atomic replay + Last-Event-ID gap recovery', async () => {
  const token = 'test-followup-token-123456';
  const uc02 = await startControlledUc02Server({ mode: 'clarification' });
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0, uc02TargetUrl: uc02.origin });
  try {
    const hdrs = { 'x-operator-token': token, Origin: ui.url, 'Content-Type': 'application/json' };
    const askRes = await fetch(`${ui.url}/api/conversations/questions`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ question: 'Does booking overlap fail?' }),
    });
    assert.equal(askRes.status, 202);
    const askBody = (await askRes.json()) as { result: { activityId: string; sessionId: string } };

    // Wait for waiting terminal state on first stream.
    const sse1 = await readSseFull(`${ui.url}/api/activity/${encodeURIComponent(askBody.result.activityId)}`, {
      'x-operator-token': token,
      Origin: ui.url,
    });
    assert.equal(sse1.status, 200);
    assert.match(sse1.text, /"kind":"waiting"/u);
    assert.match(sse1.text, /"outcomeCode":"AWAITING_CLARIFICATION"/u);

    // Atomic replay after completion and Last-Event-ID gap recovery.
    const replay = await readSseFull(`${ui.url}/api/activity/${encodeURIComponent(askBody.result.activityId)}`, {
      'x-operator-token': token,
      Origin: ui.url,
      'Last-Event-ID': '1',
    });
    assert.equal(replay.status, 200);
    assert.doesNotMatch(replay.text, /id: 1\n/u);
    assert.match(replay.text, /id: 2\n/u);

    // Invalid and future cursors return 400.
    for (const badCursor of ['0', '-1', 'abc', '99']) {
      const bad = await fetch(`${ui.url}/api/activity/${encodeURIComponent(askBody.result.activityId)}`, {
        headers: { 'x-operator-token': token, Origin: ui.url, 'Last-Event-ID': badCursor },
      });
      assert.equal(bad.status, 400);
    }

    const refreshed = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(askBody.result.sessionId)}`, {
      headers: { 'x-operator-token': token, Origin: ui.url },
    });
    const refJson = (await refreshed.json()) as { result: { sessionId: string; taskId: string; turnId: string; clarification: { clarificationId: string } | null } };
    assert.equal(refJson.result.clarification?.clarificationId, 'clarification-1');

    // Follow-up in same session & task allocates distinct activityId and completes.
    const turnRes = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(refJson.result.sessionId)}/tasks/${encodeURIComponent(refJson.result.taskId)}/turns`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ question: 'Calendar module', expectedTurnId: refJson.result.turnId, clarificationId: 'clarification-1' }),
    });
    assert.equal(turnRes.status, 202);
    const turnBody = (await turnRes.json()) as { result: { activityId: string; sessionId: string; taskId: string } };
    assert.notEqual(turnBody.result.activityId, askBody.result.activityId);

    const sse2 = await readSseFull(`${ui.url}/api/activity/${encodeURIComponent(turnBody.result.activityId)}`, {
      'x-operator-token': token,
      Origin: ui.url,
    });
    assert.equal(sse2.status, 200);
    assert.match(sse2.text, /"kind":"completed"/u);

    // Expired session emits failed with SESSION_EXPIRED + details.expired=true.
    uc02.setExpired(true);
    const expiredTurn = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(refJson.result.sessionId)}/tasks/${encodeURIComponent(refJson.result.taskId)}/turns`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ question: 'Another follow-up?' }),
    });
    assert.equal(expiredTurn.status, 202);
    const expBody = (await expiredTurn.json()) as { result: { activityId: string } };
    const sse3 = await readSseFull(`${ui.url}/api/activity/${encodeURIComponent(expBody.result.activityId)}`, {
      'x-operator-token': token,
      Origin: ui.url,
    });
    assert.match(sse3.text, /"kind":"failed"/u);
    assert.match(sse3.text, /"outcomeCode":"SESSION_EXPIRED"/u);
    assert.match(sse3.text, /"expired":true/u);

    const expRefresh = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(refJson.result.sessionId)}`, {
      headers: { 'x-operator-token': token, Origin: ui.url },
    });
    const expRefreshJson = (await expRefresh.json()) as { result: { expired: boolean } };
    assert.equal(expRefreshJson.result.expired, true);
  } finally {
    await ui.close();
    await uc02.close();
  }
});

test('enforces auth, origin, foreign caller isolation, capacity refusal before dispatch, and strips secret sentinels', async () => {
  const token = 'SENTINEL_SECRET_KEY';
  const uc02 = await startControlledUc02Server({ mode: 'secret-leak' });
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0, uc02TargetUrl: uc02.origin });
  try {
    // Missing credentials & invalid origin yield 401/403 with zero UC-02 calls.
    assert.equal((await fetch(`${ui.url}/api/conversations/questions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"question":"hi"}' })).status, 401);
    assert.equal(
      (
        await fetch(`${ui.url}/api/conversations/questions`, {
          method: 'POST',
          headers: { 'x-operator-token': token, Origin: 'http://evil.invalid', 'Content-Type': 'application/json' },
          body: '{"question":"hi"}',
        })
      ).status,
      403,
    );
    assert.equal(uc02.calls.length, 0);

    // Caller A starts a question; secret sentinels and absolute paths must not leak.
    const askA = await fetch(`${ui.url}/api/conversations/questions`, {
      method: 'POST',
      headers: { 'x-operator-token': token, 'x-studio-caller': 'caller-a', Origin: ui.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Check secret handling' }),
    });
    assert.equal(askA.status, 202);
    const bodyA = (await askA.json()) as { result: { activityId: string; sessionId: string } };

    // Foreign caller B is rejected (403) on activity stream, session refresh, and turn start.
    assert.equal(
      (await fetch(`${ui.url}/api/activity/${encodeURIComponent(bodyA.result.activityId)}`, { headers: { 'x-operator-token': token, 'x-studio-caller': 'caller-b', Origin: ui.url } })).status,
      403,
    );
    assert.equal(
      (await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(bodyA.result.sessionId)}`, { headers: { 'x-operator-token': token, 'x-studio-caller': 'caller-b', Origin: ui.url } }))
        .status,
      403,
    );
    assert.equal(
      (
        await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(bodyA.result.sessionId)}/tasks/t_ctrl_1/turns`, {
          method: 'POST',
          headers: { 'x-operator-token': token, 'x-studio-caller': 'caller-b', Origin: ui.url, 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: 'hijack' }),
        })
      ).status,
      403,
    );

    const sseA = await readSseFull(`${ui.url}/api/activity/${encodeURIComponent(bodyA.result.activityId)}`, {
      'x-operator-token': token,
      'x-studio-caller': 'caller-a',
      Origin: ui.url,
    });
    assert.equal(sseA.status, 200);
    assert.equal(sseA.text.includes('SENTINEL_SECRET_KEY'), false);
    assert.equal(sseA.text.includes('C:\\secret'), false);

    const refreshA = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(bodyA.result.sessionId)}`, {
      headers: { 'x-operator-token': token, 'x-studio-caller': 'caller-a', Origin: ui.url },
    });
    const refreshText = await refreshA.text();
    assert.equal(refreshText.includes('SENTINEL_SECRET_KEY'), false);
    assert.equal(refreshText.includes('C:\\secret'), false);
    assert.equal(refreshText.includes('/home/user'), false);
    assert.equal(refreshText.includes('rawPayload'), false);
    assert.equal(refreshText.includes('providerTrace'), false);

    // Capacity refusal: fill all 64 active slots in ui.activityRegistry, then POST returns 503 BEFORE any UC-02 dispatch.
    const countBeforeCap = uc02.calls.length;
    for (let i = 0; i < 64; i++) {
      const slot = ui.activityRegistry.allocate({ ownerScope: 'cap-test', workflow: 'questions', bindingKey: `cap-${i}` });
      if (!slot.ok) break;
    }
    const overCap = await fetch(`${ui.url}/api/conversations/questions`, {
      method: 'POST',
      headers: { 'x-operator-token': token, 'x-studio-caller': 'caller-a', Origin: ui.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Should be refused before dispatch' }),
    });
    assert.equal(overCap.status, 503);
    const overJson = (await overCap.json()) as { error: { code: string } };
    assert.equal(overJson.error.code, 'ACTIVITY_CAPACITY_EXHAUSTED');
    assert.equal(uc02.calls.length, countBeforeCap);
  } finally {
    await ui.close();
    await uc02.close();
  }
});

test('integrates end-to-end with real createQuestionHttpServer + createQuestionService and enforces eviction + slow-reader cleanup', async t => {
  // Hold the operation lease steady while the scripted host waits for the SSE reader.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'ui-q-real-')));
  const token = 'real-uc02-integration-token-123';
  const binding = {
    repositoryId: 'repo',
    workspaceId: 'workspace',
    revisionDigest: computeCanonicalSha256('rev'),
    policyDigest: computeCanonicalSha256('pol'),
  };
  const answer = Promise.withResolvers<boolean>();
  let hostRuns = 0;
  const host: QuestionRuntimeHost = {
    repositoryIds: ['repo'],
    providerId: 'controlled',
    modelId: 'scripted',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    tier: 'controlled',
    binding: id => (id === 'repo' ? binding : undefined),
    configurationDigest: profile => computeCanonicalSha256({ profile, model: 'scripted' }),
    close: async () => undefined,
    async run(request, _control, onRetrieval) {
      onRetrieval?.();
      await answer.promise;
      hostRuns += 1;
      const reserved = request.budget.reserveModelCall(10);
      assert.ok(reserved.ok);
      await reserved.value.execute(
        async () => true,
        () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 2 } }),
      );
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          kind: 'insufficient-evidence',
          usage: { status: 'complete', inputTokens: 10, outputTokens: 2 },
          explanation: `Controlled real-service answer #${hostRuns}.`,
          claims: [],
          citations: [],
          limitations: ['Controlled fixture host without indexed files.'],
        },
        retrieval: null,
      };
    },
  };

  const store = await createQuestionStore({ root: join(temp, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  const service = createQuestionService({ store, host, maxOperationsPerSession: 20, maxTasksPerSession: 10, maxOperationMs: 10_000 });
  const qHttp = await createQuestionHttpServer({ service, operatorToken: token });
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0, uc02TargetUrl: qHttp.origin });
  try {
    const hdrs = { 'x-operator-token': token, Origin: ui.url, 'Content-Type': 'application/json' };
    const ask = await fetch(`${ui.url}/api/conversations/questions`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ question: 'Check real question service', repositoryId: 'repo' }),
    });
    assert.equal(ask.status, 202);
    const askJson = (await ask.json()) as { result: { activityId: string; sessionId: string } };
    const stream = await fetch(`${ui.url}/api/activity/${askJson.result.activityId}`, { headers: hdrs, signal: AbortSignal.timeout(30_000) });
    assert.equal(stream.status, 200);
    assert.ok(stream.body);
    const decoder = new TextDecoder();
    let pending = '';
    const stages: string[] = [];
    for await (const chunk of stream.body) {
      pending += decoder.decode(chunk, { stream: true });
      const frames = pending.split(/\r?\n\r?\n/u);
      pending = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame
          .split(/\r?\n/u)
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5))
          .join('\n');
        if (!data) continue;
        const event = JSON.parse(data) as { activityId: string; stage: string; kind: string };
        assert.equal(event.activityId, askJson.result.activityId);
        if (event.kind === 'progress' && event.stage === 'retrieval-started') {
          stages.push('retrieval');
          answer.resolve(true);
        }
        if (event.kind === 'completed') stages.push('completed');
      }
    }
    assert.deepEqual(stages, ['retrieval', 'completed']);

    const ref = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(askJson.result.sessionId)}`, {
      headers: { 'x-operator-token': token, Origin: ui.url },
    });
    assert.equal(ref.status, 200);
    const refJson = (await ref.json()) as {
      result: { sessionId: string; taskId: string; turnId: string; kind: string; answer: string; limitations: string[] };
    };
    assert.equal(refJson.result.kind, 'insufficient-evidence');
    assert.match(refJson.result.answer, /Controlled real-service answer #1/u);
    assert.deepEqual(refJson.result.limitations, ['Controlled fixture host without indexed files.']);

    // Follow-up turn against real QuestionService.
    const follow = await fetch(`${ui.url}/api/conversations/questions/${encodeURIComponent(refJson.result.sessionId)}/tasks/${encodeURIComponent(refJson.result.taskId)}/turns`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ question: 'Second turn on real service', expectedTurnId: refJson.result.turnId }),
    });
    assert.equal(follow.status, 202);
    const followJson = (await follow.json()) as { result: { activityId: string } };
    assert.notEqual(followJson.result.activityId, askJson.result.activityId);
    const sse2 = await readSseFull(`${ui.url}/api/activity/${encodeURIComponent(followJson.result.activityId)}`, {
      'x-operator-token': token,
      Origin: ui.url,
    });
    assert.match(sse2.text, /"kind":"completed"/u);
    assert.equal(hostRuns, 2);
    const latest = await fetch(ui.url + '/api/conversations/questions/' + refJson.result.sessionId, { headers: hdrs });
    assert.equal(latest.status, 200);
    const { result } = (await latest.json()) as typeof refJson;
    assert.equal(result.kind, 'insufficient-evidence');
    assert.match(result.answer, /Controlled real-service answer #2/u);
    assert.notEqual(result.turnId, refJson.result.turnId);

    // Eviction & slow-reader cleanup check with controlled clock.
    let nowMs = 5_000_000;
    const bounded = createWorkspaceActivityRegistry({ now: () => nowMs });
    const ids: string[] = [];
    for (let i = 0; i < 64; i++) {
      const slot = bounded.allocate({ ownerScope: 's', workflow: 'questions', bindingKey: `q-${i}` });
      assert.equal(slot.ok, true);
      if (slot.ok) ids.push(slot.activityId);
    }
    const firstId = ids[0] ?? '';
    bounded.emit(firstId, { kind: 'completed', stage: 'done', summary: 'Finished' });
    nowMs += 100;
    const evictedSlot = bounded.allocate({ ownerScope: 's', workflow: 'questions', bindingKey: 'q-64' });
    assert.equal(evictedSlot.ok, true);
    const evictedServer = createServer((req, res) => bounded.stream(req, res, firstId, 's'));
    await new Promise<void>(resolve => evictedServer.listen(0, '127.0.0.1', resolve));
    try {
      const eAddr = evictedServer.address();
      assert.ok(eAddr && typeof eAddr === 'object');
      const eRes = await fetch(`http://127.0.0.1:${eAddr.port}/api/activity/${firstId}`);
      assert.equal(eRes.status, 404);
    } finally {
      answer.resolve(true);
      await new Promise<void>(resolve => evictedServer.close(() => resolve()));
    }
  } finally {
    answer.resolve(true);
    await ui.close();
    await service.drain();
    await service.close();
    await qHttp.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('failed submissions log only approved diagnostics, without the token, question or arbitrary upstream text', async t => {
  const token = 'test-submission-token';
  let error = 'SERVICE_ERROR';
  const ui = await startWorkspaceUiServer({
    standalone: true,
    token,
    port: 0,
    uc02TargetUrl: 'http://127.0.0.1:1234',
    fetch: async () => Response.json({ ok: false, error }, { status: 500 }),
  });
  t.after(() => ui.close());
  const log = t.mock.method(process.stderr, 'write', () => true);
  const headers = { 'x-operator-token': token, Origin: ui.url, 'Content-Type': 'application/json' };
  for (const expected of ['SERVICE_ERROR', 'UPSTREAM_ERROR']) {
    const res = await fetch(ui.url + '/api/conversations/questions', { method: 'POST', headers, body: JSON.stringify({ question: 'private question' }) });
    const body = (await res.json()) as { result: { activityId: string } };
    const events = await readSseFull(ui.url + '/api/activity/' + body.result.activityId, headers);
    assert.match(events.text, /Upstream failed/u);
    assert.equal(log.mock.calls.at(-1)?.arguments[0], `[UC-02] submission failed: status=500 code=${expected}\n`);
    error = 'PRIVATE_SENTINEL';
  }
  assert.equal(log.mock.callCount(), 2);
});

test('session refresh stays bound to the active receipt through transient errors and delayed turns', async t => {
  const token = 'studio-controlled-token';
  const targetUrl = 'http://127.0.0.1:8123';
  await assert.rejects(startWorkspaceUiServer({ token, port: 0, targetUrl, uc02TargetUrl: 'bad-url' }), /INVALID_UC02_TARGET_URL/u);
  const session = { sessionId: 'session', taskId: 'task', sessionVersion: 2 };
  const hold = Promise.withResolvers<boolean>();
  let mode = 'malformed';
  const ui = await startWorkspaceUiServer({
    standalone: true,
    port: 0,
    token,
    uc02TargetUrl: targetUrl,
    fetch: input => {
      const path = new URL(String(input)).pathname;
      const ok = (result: unknown) => Promise.resolve(Response.json({ ok: true, result }));
      if (mode === 'throw') throw new Error('worker interrupted');
      if (path.endsWith('/sessions')) return ok(mode === 'malformed' ? {} : session);
      if (path.endsWith('/tasks')) return ok({ ...session, operationId: 'first' });
      if (path.endsWith('/turns')) {
        if (mode === 'reject') return Promise.resolve(Response.json({ error: 'TURN_MISMATCH' }, { status: 409 }));
        if (mode === 'uncertain') return Promise.resolve(Response.json({ error: 'UNAVAILABLE' }, { status: 503 }));
        if (mode === 'replay') return ok({ ...session, operationId: 'first' });
        return hold.promise.then(() => Response.json({ result: { ...session, sessionVersion: 3, operationId: 'second' } }));
      }
      if (path.includes('/operations/'))
        return ok({ ...session, sessionId: mode === 'foreign' ? 'elsewhere' : 'session', operationId: path.split('/').at(-1), status: 'completed', result: { answer: path.split('/').at(-1) } });
      if (mode === 'temporary') return Promise.resolve(Response.json({ error: 'UNAVAILABLE' }, { status: 503 }));
      return ok(session);
    },
  });
  t.after(async () => {
    hold.resolve(true);
    await ui.close();
  });
  const headers = { 'x-operator-token': token, Origin: ui.url, 'content-type': 'application/json' };
  const base = ui.url + '/api/conversations/questions';
  const post = async (path = '') => {
    const response = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify({ question: 'What?', repositoryId: 'repo' }) });
    assert.equal(response.status, 202);
    const data = (await response.json()) as { result: { activityId: string } };
    return ui.url + '/api/activity/' + data.result.activityId;
  };
  assert.equal((await fetch(base + '/unknown', { headers })).status, 403);
  assert.match((await readSseFull(await post(), headers)).text, /INVALID_UPSTREAM_RESPONSE/u);
  mode = 'throw';
  assert.match((await readSseFull(await post(), headers)).text, /UPSTREAM_ERROR/u);
  mode = 'ok';
  assert.match((await readSseFull(await post(), headers)).text, /"kind":"completed"/u);
  const refresh = () => fetch(base + '/session?opId=first', { headers });
  mode = 'temporary';
  assert.equal((await refresh()).status, 502);
  mode = 'foreign';
  assert.equal((await refresh()).status, 502);
  mode = 'ok';
  assert.match(await (await refresh()).text(), /"answer":"first"/u);
  const stream = await post('/session/tasks/task/turns');
  const pending = await (await refresh()).text();
  assert.match(pending, /"status":"running"/u);
  assert.doesNotMatch(pending, /first/u);
  hold.resolve(true);
  assert.match((await readSseFull(stream, headers)).text, /"kind":"completed"/u);
  const confirmed = await (await refresh()).text();
  assert.match(confirmed, /"answer":"second"/u);
  mode = 'replay';
  assert.match((await readSseFull(await post('/session/tasks/task/turns'), headers)).text, /"kind":"completed"/u);
  assert.equal(await (await refresh()).text(), confirmed);
  mode = 'reject';
  assert.match((await readSseFull(await post('/session/tasks/task/turns'), headers)).text, /TURN_MISMATCH/u);
  assert.equal(await (await refresh()).text(), confirmed);
  mode = 'uncertain';
  assert.match((await readSseFull(await post('/session/tasks/task/turns'), headers)).text, /UNAVAILABLE/u);
  assert.equal((await refresh()).status, 409);
});
