import { runInNewContext } from 'node:vm';
import { WORKSPACE_UI_SCRIPT } from '../../../src/runtime/workspace-ui-script.ts';
import { createUc01HttpStore } from '../../../src/runtime/uc01-http-store.ts';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { symlinkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseWorkspaceUiArgs, startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { resolveTriageTarget } from '../../../src/runtime/workspace-ui-target.ts';

it('binds live triage, previews and continuation to one canonical root', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'target test '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const host = join(dir, 'host'),
    store = join(host, 'store'),
    a = join(dir, 'a', 'same name'),
    b = join(dir, 'b', 'same name');
  for (const [root, marker] of [
    [host, 'HOST_ONLY'],
    [a, 'FIRST_ONLY'],
    [b, 'SECOND_ONLY'],
  ] as const) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'app.ts'), 'export const marker = "' + marker + '";');
    writeFileSync(join(root, '.env'), 'GEMINI_MODEL_ID=' + marker);
  }
  const first = resolveTriageTarget(host, store, a);
  assert.equal(resolveTriageTarget(host, store).id, 'workspace');
  assert.deepEqual(resolveTriageTarget(host, store, relative(host, a)), first);
  assert.notEqual(first.id, resolveTriageTarget(host, store, b).id);
  for (const bad of [' ', dir, store, join(a, 'missing'), join(a, 'app.ts')]) assert.throws(() => resolveTriageTarget(host, store, bad), /repo-root/);
  assert.throws(() => parseWorkspaceUiArgs(['--live', '--repo-root']));
  const link = join(host, 'alias');
  symlinkSync(a, link, 'junction');
  await assert.rejects(startWorkspaceUiServer({ live: true, port: 0, repoRoot: host, triageRoot: a, storeRoot: join(link, 'future-store') }), /overlaps/);
  const redirected = join(host, 'redirected');
  mkdirSync(redirected);
  symlinkSync(a, join(redirected, 'uc01-targets'), 'junction');
  await assert.rejects(startWorkspaceUiServer({ live: true, port: 0, repoRoot: host, triageRoot: a, storeRoot: redirected }), /storage namespace/);
  const nested = join(host, 'nested');
  const namespace = join(nested, 'uc01-targets', first.id);
  mkdirSync(namespace, { recursive: true });
  symlinkSync(a, join(namespace, 'uc01-sessions'), 'junction');
  await assert.rejects(startWorkspaceUiServer({ live: true, port: 0, repoRoot: host, triageRoot: a, storeRoot: nested }), /storage namespace/);
  const token = 'target-test-token-123456';
  const headers = { 'x-operator-token': token, 'content-type': 'application/json' };
  // A target .env must never configure the live provider.
  writeFileSync(join(a, '.env'), 'GEMINI_API_KEY=target-key');
  writeFileSync(join(host, '.env'), 'GEMINI_API_KEY=harness-key\nGEMINI_MODEL_ID=host-test');
  const prompts: string[] = [];
  const mock: typeof fetch = async (_url, init) => {
    const reqBody = String(init?.body);
    assert.doesNotMatch(String(_url) + JSON.stringify(init?.headers), /target-key/);
    prompts.push(reqBody);
    const evMatch = /([A-Za-z0-9-]+:evidence:[0-9]+)/u.exec(reqBody);
    const evId = evMatch?.[1] ?? 'ev-report';
    const replyObj =
      prompts.length === 1
        ? { kind: 'tool-request', request: { kind: 'search', query: 'marker' } }
        : prompts.length === 2
          ? { kind: 'tool-request', request: { kind: 'read', path: 'app.ts' } }
          : {
              kind: 'assessment',
              proposal: {
                classification: { value: 'defect', assertionIds: ['a1'] },
                severity: {
                  value: 'P0',
                  functionality: { summary: 'Startup fails', known: true, evidenceIds: [evId] },
                  affectedUsers: { summary: 'All users', known: true, evidenceIds: [evId] },
                  workaround: { summary: 'None', known: true, evidenceIds: [evId] },
                  assertionIds: ['a1'],
                },
                destination: { value: 'uc03-repair', assertionIds: ['a2'] },
                assertions: [
                  { id: 'a1', text: 'Reported startup failure', basis: 'fact', evidenceIds: [evId] },
                  { id: 'a2', text: 'Matches UC-03 code repair responsibility.', basis: 'inference', evidenceIds: [evId] },
                ],
                uncertainties: [],
                evidenceIds: [evId],
                questions: [],
              },
            };
    return Response.json({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(replyObj) }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 18, totalTokenCount: 30 },
    });
  };
  const start = (root: string) => startWorkspaceUiServer({ ...parseWorkspaceUiArgs(['--live', '--repo-root', root]), port: 0, token, harnessRoot: host, storeRoot: store, fetch: mock });
  const post = (url: string, path: string, data: unknown) => fetch(url + '/api/uc01/triage' + path, { method: 'POST', headers: { ...headers, origin: url }, body: JSON.stringify(data) });
  const payload = { repositoryId: first.id, idempotencyKey: 'same-key', issue: { title: 'Bug', body: 'Broken on startup' } };
  const one = await start(relative(host, a));
  let path: string;
  try {
    const page = await (await fetch(one.url)).text();
    assert.ok(page.includes(first.id) && page.includes('same name'));
    const res = await post(one.url, '', payload);
    const data = (await res.json()) as { result: { triageId: string; citations: { repository?: { repositoryId: string; path: string }; preview?: string }[] } };
    assert.equal(res.status, 200, JSON.stringify(data));
    path = '/api/uc01/triage/' + data.result.triageId;
    assert.ok(
      data.result.citations.some(c => c.repository?.repositoryId === first.id && c.repository.path === 'app.ts' && c.preview?.includes('FIRST_ONLY')),
      JSON.stringify(data.result.citations),
    );
    assert.match(prompts.join(''), /FIRST_ONLY/);
    assert.doesNotMatch(prompts.join(''), /SECOND_ONLY|HOST_ONLY/);
  } finally {
    await one.close();
  }
  const two = await start(b);
  try {
    assert.equal((await post(two.url, '', payload)).status, 409);
    assert.equal((await fetch(two.url + path, { headers })).status, 404);
    assert.equal((await post(two.url, path.slice('/api/uc01/triage'.length) + '/answers', { idempotencyKey: 'answer', expectedVersion: 1, answers: ['yes'] })).status, 404);
  } finally {
    await two.close();
  }
  const again = await start(a);
  try {
    assert.equal((await fetch(again.url + path, { headers })).status, 200);
  } finally {
    await again.close();
  }
  const scoped = join(store, 'uc01-targets', first.id);
  const id = path.slice(path.lastIndexOf('/') + 1);
  const file = join(scoped, 'uc01-sessions', id + '.json');
  const record = JSON.parse(readFileSync(file, 'utf8'));
  const sessions = createUc01HttpStore(scoped);
  writeFileSync(file, JSON.stringify({ ...record, citations: [{ kind: 'repository', preview: 1 }] }));
  assert.throws(() => sessions.loadSession(id), /Corrupt triage session/);
  writeFileSync(file, JSON.stringify({ ...record, citations: [{ kind: 'reporter', id: 'legacy' }] }));
  assert.ok(sessions.loadSession(id));
  assert.deepEqual(readdirSync(a).sort(), ['.env', 'app.ts']);
  assert.equal(readFileSync(join(a, 'app.ts'), 'utf8'), 'export const marker = "FIRST_ONLY";');
});

it('keeps shared workflow history visible while isolating triage across launches', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) };
  function launch(id: string, command = '') {
    return runInNewContext(WORKSPACE_UI_SCRIPT + '\n' + command + ';state.ucHistory.map(h=>h.title).sort().join(",")', {
      triageTarget: { id },
      localStorage: storage,
      sessionStorage: storage,
      document: { getElementById: () => null },
    });
  }
  launch('workspace', 'recordUcHistory("triage","local",{});recordUcHistory("rag","question",{})');
  const history = 'slop_workspace_uc_history';
  values.set(history, JSON.stringify([null, {}, ...JSON.parse(values.get(history) ?? '[]')]));
  assert.equal(launch('A', 'recordUcHistory("triage","first",{});recordUcHistory("review","review",{})'), 'first,question,review');
  assert.equal(launch('B'), 'question,review');
  assert.equal(launch('workspace'), 'local,question,review');
  assert.equal(launch('A'), 'first,question,review');
});
