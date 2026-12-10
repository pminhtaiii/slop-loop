import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
/** The real campaign composition with transport/Docker doubles; no provider or network is used. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareReviewFixtures } from './uc03-review-real-fixtures.ts';
import { runReviewCampaign } from './uc03-review-real-run.ts';
import { checkReviewEvidence } from './uc03-review-real-evidence.ts';
test('production campaign records C14, derived C16 and reviewer C10 through explicit UC-05 decisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-stage-')),
    f = createScanFixture('review-stage-', 'review-stage-sentinel');
  let fetches = 0,
    prompts = 0;
  try {
    const path = await prepareReviewFixtures(join(root, 'catalog'));
    const result = await runReviewCampaign({
      env: f.envOf({ catalog: { path } }),
      repositoryRoot: f.REPO,
      candidateSha: 'a'.repeat(40),
      evidenceDir: join(root, 'evidence'),
      ...controlledDockerDependencies(createVolumeSpawn().spawn),
      preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
      operators: {
        write: () => undefined,
        read: async () => {
          prompts++;
          return 'approve';
        },
      },
      fetch: async (_url, init) => {
        fetches++;
        const body = String(init?.body),
          logic = body.includes('n - 1'),
          security = body.includes('eval(str(n))'),
          missing = body.includes('assert True');
        const bad = logic || security || missing;
        const content = JSON.stringify({
          status: bad ? 'findings' : 'accepted',
          findings: bad
            ? [{ file: missing ? 'test_counter.py' : 'counter.py', line: missing ? 4 : 2, side: 'new', severity: 'error', message: 'Count boundary defect; unsafe eval; weakened test coverage' }]
            : [],
        });
        return new Response(
          JSON.stringify({ id: `review-stage-${fetches}`, model: 'deepseek/deepseek-v4.1-flash', content: [{ type: 'text', text: content }], usage: { input_tokens: 10, output_tokens: 10 } }),
          { headers: { 'content-type': 'application/json' } },
        );
      },
    });
    assert.equal(result.exitCode, 0, result.output);
    assert.equal(prompts, 23);
    assert.equal(fetches, 10, 'conformance, five supplied reviews, three runtime reviews, one allowed reviewer budget call');
    assert.deepEqual(checkReviewEvidence(result.evidenceDir), { exitCode: 0, output: 'EVIDENCE_CLEAN 3 case(s)' });
  } finally {
    for (const dir of [root, f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});
