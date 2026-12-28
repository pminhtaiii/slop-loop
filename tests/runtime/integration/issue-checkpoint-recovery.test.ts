import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { openIssueCheckpoints } from '../../../src/runtime/issue-pilot-checkpoint.ts';

const proof = {
  operatorDigest: 'a'.repeat(64),
  issueId: '43',
  reportDigest: 'b'.repeat(64),
  revision: 'c'.repeat(64),
  taskId: 'task-2',
  runId: 'run-2',
  experimentId: 'experiment-2',
  workspaceId: 'workspace-2',
  diffDigest: 'd'.repeat(64),
  workspaceDigest: 'e'.repeat(64),
  taskVersion: 11,
  controlVersion: 4,
  effectsDigest: 'f'.repeat(64),
};

test('two restarted hosts cannot both continue an approved checkpoint, even if the winner dies', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'checkpoint-restart-')));
  try {
    const store = openIssueCheckpoints(root);
    assert.equal(store.pause(proof), true);
    store.close();
    const module = new URL('../../../src/runtime/issue-pilot-checkpoint.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js'), import.meta.url);
    const script = `import { openIssueCheckpoints } from ${JSON.stringify(module.href)};
      const db = openIssueCheckpoints(process.argv[1]);
      console.log(db.claim(JSON.parse(process.argv[2])));
      process.exit(0);`;
    const claim = async () => (await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, root, JSON.stringify(proof)], { timeout: 30000 })).stdout.trim();
    assert.deepEqual((await Promise.all([claim(), claim()])).sort(), ['false', 'true']);
    const restored = openIssueCheckpoints(root);
    try {
      assert.throws(() => restored.read(proof.reportDigest), /Uncertain/);
      assert.equal(restored.claim(proof), false);
    } finally {
      restored.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createPilot } from '../../../src/runtime/issue-pilot-live.ts';
import { createIssueReader } from '../../../src/runtime/issue-pilot-import.ts';
import { createLiveRepair } from '../../../src/runtime/issue-pilot-live-repair.ts';
import { createLiveInvestigation } from '../../../src/runtime/issue-pilot-live-investigation.ts';

test('authenticated Studio refuses stale actions and missing original custody before triage, dispatch or start', async t => {
  const f = issueFixture();
  const record = await createIssueReader(f.config)(f.url);
  assert.equal(record.status, 'ready');
  const apiKey = 'fixture-only',
    questionModel = 'gemini-test',
    permitsText = () => false,
    price = { input: 0, output: 0 };
  const pilot = createPilot({
    source: f.config,
    approved: { 42: '483' },
    apiKey,
    questionModel,
    permitsText,
    authorization: {
      released: true,
      rehearsed: true,
      credentials: true,
      models: true,
      docker: true,
      maxCalls: 2,
      maxMs: 60000,
      maxMicroUsd: 0,
      freeOnly: true,
      prices: { 'gemini-decision-2': price, [questionModel]: price },
    },
    fetch: async () => {
      throw Error('Unexpected provider');
    },
    owners(budget) {
      const { assess } = createLiveInvestigation({ ...f.config, budget, storeRoot: f.source, apiKey, model: questionModel, permitsText });
      return {
        repair: createLiveRepair({
          ...f.config,
          budget,
          assess,
          env: {},
          repositoryRoot: f.source,
          permitsText,
          hostPath: join(f.source, 'missing-config.json'),
          checkSetId: 'checks-configured',
          reportDigest: record.report.digest,
          recovery: 'reopen',
          bugInput: { goal: 'Fix', observedBehavior: '810', expectedBehavior: '900', reproduction: 'quote', acceptanceCriteria: ['900'] },
        }),
      };
    },
  });
  const studio = await startWorkspaceUiServer({ port: 0, standalone: true, token: issueToken, studio: { issues: pilot.issues } });
  t.after(async () => {
    await studio.close();
    await pilot.close();
    f.close();
  });
  const post = (action: object, token = issueToken) =>
    fetch(studio.url + '/api/conversations/issues', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-operator-token': token },
      body: JSON.stringify({ url: f.url, digest: record.report.digest, action }),
    });
  const start = { kind: 'start', key: 'session' };
  assert.equal((await post(start, 'wrong-operator')).status, 401);
  assert.deepEqual(await (await post({ kind: 'repair', key: 'session', choice: 'resume', token: 'old' })).json(), {
    ...record,
    result: { message: 'Repair recovery unavailable. Check owner state.' },
  });
  assert.deepEqual(await (await post(start)).json(), { ...record, result: { message: 'Pilot interrupted. Check budget and owner state.' } });
  assert.equal(pilot.budget.snapshot().calls, 0);
});
