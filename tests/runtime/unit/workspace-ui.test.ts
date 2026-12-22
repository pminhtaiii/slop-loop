import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseWorkspaceUiArgs, startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { dispatchConsoleUc06Route } from '../../../src/runtime/reviewer-http.ts';
import { UC04_SCHEMA_VERSION } from '../../../src/persistence/contracts.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { createDurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { computeCanonicalSha256 as hash } from '../../../src/contracts/foundation/uc03.ts';
import type { ReviewObservationV1 } from '../../../src/contracts/review.ts';
import { renderWorkspaceUiHtml, WORKSPACE_UI_CSP } from '../../../src/runtime/workspace-ui-html.ts';
import { WORKSPACE_UI_SCRIPT } from '../../../src/runtime/workspace-ui-script.ts';
import { WORKSPACE_UI_UC_VIEW_SCRIPT } from '../../../src/runtime/workspace-ui-uc-view.ts';
import { WORKSPACE_UI_WIDGETS_SCRIPT } from '../../../src/runtime/workspace-ui-widgets.ts';
import { WORKSPACE_UI_VIEW_SCRIPT } from '../../../src/runtime/workspace-ui-view.ts';

const OPERATOR_TOKEN = 'controlled-workspace-test-token';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

describe('Workspace UI rendering & security invariants', () => {
  it('renders 3-pane HTML with obsidian, slate, and paper themes and zero innerHTML', () => {
    const html = renderWorkspaceUiHtml();
    assert.ok(html.includes('data-theme="obsidian"'));
    assert.ok(html.includes('[data-theme="slate"]'));
    assert.ok(html.includes('[data-theme="paper"]'));
    assert.ok(html.includes('data-wf="fix"'));
    assert.ok(html.includes('data-wf="triage"'));
    assert.ok(html.includes('data-wf="rag"'));
    assert.ok(html.includes('data-wf="review"'));
    assert.ok(html.includes('data-wf="recovery"'));
    assert.ok(html.includes('id="review-range-row"'));
    assert.ok(html.includes('id="theme-modal"'));
    assert.ok(html.includes('id="tab-files"'));
    assert.ok(html.includes('id="tab-btn-files"'));
    assert.ok(WORKSPACE_UI_CSP.includes("img-src 'self' data: blob:"));
    assert.equal(WORKSPACE_UI_WIDGETS_SCRIPT.includes('innerHTML'), false);
    assert.ok(html.includes('class="sidebar"'));
    assert.ok(html.includes('class="center-pane'));
    assert.ok(html.includes('class="right-pane'));
    assert.equal(WORKSPACE_UI_SCRIPT.includes('innerHTML'), false);
    assert.equal(WORKSPACE_UI_UC_VIEW_SCRIPT.includes('innerHTML'), false);
    assert.equal(WORKSPACE_UI_VIEW_SCRIPT.includes('innerHTML'), false);
    assert.ok(WORKSPACE_UI_CSP.includes("connect-src 'self'"));
    assert.ok(WORKSPACE_UI_CSP.includes("default-src 'none'"));
  });
});

describe('Workspace UI CLI argument parser', () => {
  it('parses valid --target and --port arguments', () => {
    const parsed = parseWorkspaceUiArgs(['--target', 'http://127.0.0.1:8080', '--port', '4200']);
    assert.equal(parsed.targetUrl, 'http://127.0.0.1:8080');
    assert.equal(parsed.hostPath, undefined);
    assert.equal(parsed.port, 4200);
  });

  it('parses valid --host argument with default port', () => {
    const parsed = parseWorkspaceUiArgs(['--host', './host.json']);
    assert.equal(parsed.hostPath, './host.json');
    assert.equal(parsed.port, 4173);
  });

  it('parses --repo-root and rejects empty or missing directory', async () => {
    const parsed = parseWorkspaceUiArgs(['--live', '--repo-root', '../other-repo']);
    assert.equal(parsed.repoRoot, '../other-repo');
    assert.throws(() => parseWorkspaceUiArgs(['--live', '--repo-root', '   ']), /INVALID_REPO_ROOT/);
    await assert.rejects(() => startWorkspaceUiServer({ standalone: true, port: 0, repoRoot: join(tmpdir(), `missing-repo-${Date.now()}`) }), /INVALID_REPO_ROOT/);
  });

  it('rejects missing, conflicting, or invalid arguments', () => {
    assert.throws(() => parseWorkspaceUiArgs([]), /MISSING_TARGET_OR_HOST/);
    assert.throws(() => parseWorkspaceUiArgs(['--target', 'http://127.0.0.1:1', '--host', 'h.json']), /CONFLICTING_TARGET_AND_HOST/);
    assert.throws(() => parseWorkspaceUiArgs(['--target', 'http://127.0.0.1:1', '--port', '99999']), /INVALID_PORT/);
  });
});

describe('Workspace UI HTTP server & proxy', () => {
  it('serves UI with CSP and proxies /api/* and /classic to upstream', async () => {
    const upstream = createServer(async (req, res) => {
      const body = await readBody(req);
      if (req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('classic-console-root');
        return;
      }
      if (req.url === '/api/catalog' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            auth: req.headers['x-operator-token'] ?? null,
            origin: req.headers['origin'] ?? null,
            result: { cases: [{ caseId: 'C01' }] },
          }),
        );
        return;
      }
      if (req.url === '/api/experiments' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, received: JSON.parse(body) }));
        return;
      }
      res.writeHead(404);
      res.end('not-found');
    });

    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', () => resolve()));
    const upAddr = upstream.address();
    assert.ok(upAddr && typeof upAddr !== 'string');
    const targetUrl = `http://127.0.0.1:${upAddr.port}`;

    const ui = await startWorkspaceUiServer({ targetUrl, token: OPERATOR_TOKEN, port: 0 });
    try {
      const pageRes = await fetch(`${ui.url}/`);
      assert.equal(pageRes.status, 200);
      assert.equal(pageRes.headers.get('content-security-policy'), WORKSPACE_UI_CSP);
      assert.equal(pageRes.headers.get('x-content-type-options'), 'nosniff');
      const html = await pageRes.text();
      assert.ok(html.includes('slop-loop — Conversational Agent Studio'));

      const autoRes = await fetch(`${ui.url}/api/catalog`);
      assert.equal(autoRes.status, 401, 'The proxy cannot issue operator authority to an unauthenticated caller');

      const catRes = await fetch(`${ui.url}/api/catalog`, {
        headers: { 'x-operator-token': OPERATOR_TOKEN, Origin: ui.url },
      });
      assert.equal(catRes.status, 200);
      const catJson = (await catRes.json()) as {
        ok: boolean;
        auth: string;
        origin: string;
        result: { cases: { caseId: string }[] };
      };
      assert.equal(catJson.auth, OPERATOR_TOKEN);
      assert.equal(catJson.origin, targetUrl);
      assert.equal(catJson.result.cases[0]?.caseId, 'C01');

      const postRes = await fetch(`${ui.url}/api/experiments`, {
        method: 'POST',
        headers: { 'x-operator-token': OPERATOR_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId: 'C01' }),
      });
      assert.equal(postRes.status, 201);
      const postJson = (await postRes.json()) as { ok: boolean; received: { caseId: string } };
      assert.equal(postJson.received.caseId, 'C01');

      const classicRes = await fetch(`${ui.url}/classic`, { headers: { 'x-operator-token': OPERATOR_TOKEN } });
      assert.equal(classicRes.status, 200);
      assert.equal(await classicRes.text(), 'classic-console-root');

      const missingRes = await fetch(`${ui.url}/unknown`);
      assert.equal(missingRes.status, 404);

      await new Promise<void>(resolve => upstream.close(() => resolve()));
      const downRes = await fetch(`${ui.url}/api/catalog`, { headers: { 'x-operator-token': OPERATOR_TOKEN } });
      assert.equal(downRes.status, 502);
      const downJson = (await downRes.json()) as { ok: boolean; error: { code: string } };
      assert.equal(downJson.error.code, 'UPSTREAM_UNREACHABLE');
    } finally {
      await ui.close();
    }
  });

  it('refuses unbound review and inspects existing local evidence without granting runtime authority', async () => {
    const storeDir = mkdtempSync(join(tmpdir(), 'ws-ui-uc04-uc06-'));
    const ui = await startWorkspaceUiServer({ standalone: true, token: OPERATOR_TOKEN, port: 0, storeRoot: storeDir });
    const headers = { 'x-operator-token': OPERATOR_TOKEN, 'Content-Type': 'application/json' };
    try {
      const denied = await fetch(ui.url + '/api/uc06/review', { method: 'POST', headers, body: '{}' });
      assert.equal(denied.status, 503);
      assert.match(await denied.text(), /REVIEW_ROUTE_UNCONFIGURED/u);

      // Seed an already issued controlled observation through the owner port. UI only looks it up.
      const digest = 'sha256:' + 'a'.repeat(64);
      const authority = { taskStateVersion: 1, controlVersion: 2, epoch: 1, decisionAuthorityGeneration: 1, planDecisionRef: 'D1', planBindingDigest: digest };
      const binding = {
        taskId: 'existing-review-task',
        runId: 'run-1',
        repositoryId: 'slop-loop',
        workspaceId: 'local-workspace',
        baseRevisionDigest: digest,
        headRevisionDigest: digest,
        diffDigest: digest,
        criteriaDigest: digest,
        checkSetDigest: digest,
        verificationDigest: digest,
        conventionsDigest: digest,
        evidenceDigest: digest,
        profileDigest: digest,
      };
      const observation: ReviewObservationV1 = {
        schemaVersion: 'uc06-review-observation/1',
        contextDigest: digest,
        binding,
        authority,
        reviewId: 'review-existing',
        providerRequestId: 'provider-existing',
        status: 'accepted',
        reasonCode: 'OK',
        result: {
          reviewId: 'review-existing',
          reviewerRoleConfigId: 'reviewer',
          repoDigest: digest,
          diffDigest: digest,
          checkSetDigest: digest,
          status: 'accepted',
          findings: [],
          iterationReservationRef: 'reservation-existing',
        },
        accountingRefs: ['reservation-existing'],
        evidenceTier: 'controlled',
      };
      const persisted = await createDurableReviewEvidenceStore(storeDir).persistObservation({
        observation,
        observationDigest: hash(observation),
        expectedAuthority: authority,
        idempotencyKey: 'existing-review',
      });
      assert.equal(persisted.outcome, 'acknowledged');
      if (persisted.outcome !== 'acknowledged') throw new Error('Controlled owner fixture was not stored');

      const statusResponse = await fetch(ui.url + '/api/uc04/status', { headers });
      assert.equal(statusResponse.status, 200);
      const status = (await statusResponse.json()) as {
        readonly ok: boolean;
        readonly result: { readonly reviewEvidenceCount: number; readonly controlScope: string; readonly reviewAvailable: boolean };
      };
      assert.equal(status.ok, true);
      assert.equal(status.result.reviewEvidenceCount, 1);
      assert.equal(status.result.controlScope, 'workspace-local');
      assert.equal(status.result.reviewAvailable, false);

      const recoverResponse = await fetch(ui.url + '/api/uc04/recover', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          taskId: binding.taskId,
          workspaceId: binding.workspaceId,
          repositoryId: binding.repositoryId,
          headRevisionDigest: binding.headRevisionDigest,
          diffDigest: binding.diffDigest,
          expectedAuthority: authority,
        }),
      });
      assert.equal(recoverResponse.status, 200);
      const recovered = (await recoverResponse.json()) as {
        readonly ok: boolean;
        readonly authorityGranted: boolean;
        readonly result: { readonly outcome: string; readonly ack: { readonly receiptId: string } };
      };
      assert.equal(recovered.ok, true);
      assert.equal(recovered.result.outcome, 'found');
      assert.equal(recovered.result.ack.receiptId, persisted.ack.receiptId);
      assert.equal(recovered.authorityGranted, false);

      const csrf = await fetch(ui.url + '/api/uc06/review', { method: 'POST', headers: { ...headers, Origin: 'https://evil.invalid' }, body: '{}' });
      assert.equal(csrf.status, 403);
      const text = await fetch(ui.url + '/api/uc06/review', { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body: '{}' });
      assert.equal(text.status, 415);
      const unknown = await fetch(ui.url + '/api/uc06/review', { headers });
      assert.equal(unknown.status, 404);
      const badTask = await fetch(ui.url + '/api/uc04/tasks/bad%20id/pause', { method: 'POST', headers, body: '{}' });
      assert.equal(badTask.status, 400);
      const missingTask = await fetch(ui.url + '/api/uc04/tasks/missing-task/pause', { method: 'POST', headers, body: '{}' });
      assert.equal(missingTask.status, 404);

      const store = new DurableStore(storeDir);
      await store.init();
      await store.saveTaskState({
        schemaVersion: UC04_SCHEMA_VERSION,
        taskId: 'uc04-ui-task-1',
        runId: 'run-1',
        repositoryId: 'slop-loop',
        workspaceId: 'local-workspace',
        taskType: 'bugfix',
        stateVersion: 1,
        goal: 'Verify UC-04 pause and compact from UI',
        constraints: ['Read-only'],
        acceptanceCriteria: ['Task pauses and compacts'],
        status: 'running',
        currentStepIndex: 0,
        plan: [{ id: 'step-1', title: 'Inspect', description: 'Inspect repo', status: 'doing' }],
        openRisks: [],
        nextAction: 'Continue inspection',
        budgetLedgers: [],
        changedFiles: [],
        workspaceBaseline: { commitHash: '0'.repeat(40), branch: 'development', isClean: true, trackedFilesHash: 'a'.repeat(64) },
      });
      const pause = await fetch(ui.url + '/api/uc04/tasks/uc04-ui-task-1/pause', { method: 'POST', headers, body: '{}' });
      assert.equal(pause.status, 200);
      const pauseJson = (await pause.json()) as { readonly ok: boolean; readonly result: { readonly action: string } };
      assert.equal(pauseJson.ok, true);
      assert.equal(pauseJson.result.action, 'pause');
      const compact = await fetch(ui.url + '/api/uc04/tasks/uc04-ui-task-1/compact', { method: 'POST', headers, body: '{}' });
      assert.equal(compact.status, 200);
      const compactJson = (await compact.json()) as { readonly ok: boolean; readonly result: { readonly output: string } };
      assert.equal(compactJson.ok, true);
      assert.match(compactJson.result.output, /Compacted Task Context/u);
    } finally {
      await ui.close();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it('proxies POST /api/uc06/review to upstream console when --target is configured and renders UC-01 triage wiring', async () => {
    const token = 'controlled-uc06-proxy-token';
    let forwardedBody = '';
    const upstream = createServer((req, res) => {
      if (req.url === '/api/uc06/review' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          forwardedBody = Buffer.concat(chunks).toString('utf8');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result: { status: 'accepted', findings: [] } }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const addr = upstream.address();
    assert.ok(addr && typeof addr === 'object');
    const ui = await startWorkspaceUiServer({ targetUrl: `http://127.0.0.1:${addr.port}`, token, port: 0 });
    try {
      const res = await fetch(`${ui.url}/api/uc06/review`, {
        method: 'POST',
        headers: { 'x-operator-token': token, 'Content-Type': 'application/json', Origin: ui.url },
        body: JSON.stringify({ criteria: 'Check diff' }),
      });
      assert.equal(res.status, 200);
      assert.match(forwardedBody, /Check diff/u);

      const html = await (await fetch(ui.url + '/workspace')).text();
      assert.match(html, /triageIssue/u);
      assert.match(html, /\/api\/uc01\/triage/u);

      let sentStatus = 0;
      const handledMissing = await dispatchConsoleUc06Route(['api', 'uc06', 'review'], 'POST', undefined, {
        mutationAllowed: () => true,
        readBody: async () => ({ value: {} }),
        respond: async () => undefined,
        send: status => {
          sentStatus = status;
        },
        serial: async fn => fn(),
      });
      assert.equal(handledMissing, true);
      assert.equal(sentStatus, 503);
    } finally {
      await ui.close();
      await new Promise<void>(resolve => upstream.close(() => resolve()));
    }
  });

  it('previews only tracked repository files via GET /api/uc04/files and refuses untracked or escaping paths', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'ws-ui-files-'));
    const storeDir = join(repoDir, 'store');
    execFileSync('git', ['init', '--initial-branch=main', repoDir], { stdio: 'ignore' });
    writeFileSync(join(repoDir, 'app.py'), 'def add(a, b):\n    return a + b\n', 'utf8');
    execFileSync('git', ['add', 'app.py'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, '.env'), 'SECRET=do-not-leak\n', 'utf8');

    const ui = await startWorkspaceUiServer({ standalone: true, token: OPERATOR_TOKEN, port: 0, repoRoot: repoDir, storeRoot: storeDir });
    const headers = { 'x-operator-token': OPERATOR_TOKEN };
    try {
      const unauth = await fetch(`${ui.url}/api/uc04/files?path=app.py`);
      assert.equal(unauth.status, 401);

      const tracked = await fetch(`${ui.url}/api/uc04/files?path=app.py`, { headers });
      assert.equal(tracked.status, 200);
      const body = (await tracked.json()) as { ok: boolean; result: { path: string; lineCount: number; lines: string[] } };
      assert.equal(body.ok, true);
      assert.equal(body.result.path, 'app.py');
      assert.equal(body.result.lineCount, 3);
      assert.equal(body.result.lines[0], 'def add(a, b):');

      const untracked = await fetch(`${ui.url}/api/uc04/files?path=.env`, { headers });
      assert.equal(untracked.status, 404);

      const traversal = await fetch(`${ui.url}/api/uc04/files?path=../secret.txt`, { headers });
      assert.equal(traversal.status, 404);

      const absPath = await fetch(`${ui.url}/api/uc04/files?path=/etc/passwd`, { headers });
      assert.equal(absPath.status, 400);

      const outsideDir = mkdtempSync(join(tmpdir(), 'ws-ui-outside-'));
      try {
        writeFileSync(join(outsideDir, 'leak.py'), 'SECRET = "escaped"\n', 'utf8');
        const linkDir = join(repoDir, 'linked');
        let linked = false;
        try {
          symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
          linked = true;
        } catch {
          mkdirSync(linkDir, { recursive: true });
        }
        if (linked) {
          // Simulate a tracked path component inside repoRoot that resolves outside repoRoot via symlink/junction.
          execFileSync(
            'git',
            ['update-index', '--add', '--cacheinfo', `100644,${execFileSync('git', ['hash-object', '-w', join(outsideDir, 'leak.py')], { cwd: repoDir, encoding: 'utf8' }).trim()},linked/leak.py`],
            {
              cwd: repoDir,
              stdio: 'ignore',
            },
          );
          const symlinkEscape = await fetch(`${ui.url}/api/uc04/files?path=linked/leak.py`, { headers });
          assert.equal(symlinkEscape.status, 403);
        }
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }

      assert.equal(existsSync(storeDir), false, 'file preview checks must not initialize the durable store');
    } finally {
      await ui.close();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
