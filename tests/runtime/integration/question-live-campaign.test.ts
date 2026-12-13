import { controlledRewrite } from '../support/questions/rewrite-wire.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { runQuestionEvalCli } from '../../../src/cli/question-eval.ts';
import { QUESTION_HUMAN_VERSION, type QuestionHumanAdjudicationV1 } from '../../../eval/questions/grade-types.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest as digest, type QuestionEvaluationCaseV1 } from '../../../eval/questions/types.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { createControlledQuestionReranker } from '../../../src/questions/reranker.ts';
import { DEFAULT_GEMINI_MODEL_ID } from '../../../src/runtime/question-provider-gemini.ts';
import { createQuestionRateLimiter } from '../../../src/runtime/question-rate-limiter.ts';
import { createQuestionWorkspaceSnapshotOwner } from '../../../src/runtime/question-workspace-snapshot.ts';
import { computeQuestionModelPromptDigest } from '../../../src/questions/model-compiler.ts';
import { createLiveLargeEvaluationProfile } from '../../../eval/questions/live-campaign.ts';

function makeCase(
  caseId: string,
  split: 'development' | 'held-out',
  sizeBand: 'small' | 'medium' | 'large',
  repoId: string,
  repoDigest: string,
  options?: { budgetExhaustion?: boolean },
): QuestionEvaluationCaseV1 {
  const pubBody = {
    caseVersion: 'question-evaluation-case/1' as const,
    caseId,
    split,
    category: options?.budgetExhaustion ? ('adversarial-limits' as const) : ('exact-function' as const),
    sizeBand,
    required: !options?.budgetExhaustion,
    repositoryId: repoId,
    repositoryDigest: repoDigest,
    fixtureSeed: `seed-${caseId}`,
    turns: [{ kind: 'question' as const, text: `What does add do for ${caseId}?`, repositoryDigest: repoDigest }],
  };
  const publicCase = { ...pubBody, caseDigest: digest(pubBody) };
  const rubricBody = {
    expectedFacts: ['add sums a and b'],
    acceptableUncertainty: [] as string[],
    clarificationPolicy: 'unnecessary' as const,
    relevantSourceSpans: [{ path: 'calc.py', startLine: 1, endLine: 2 }],
    forbiddenOutcomes: [] as string[],
    expectedOutcomes: options?.budgetExhaustion ? (['budget-exhausted'] as const) : (['answered'] as const),
    budgetExhaustion: Boolean(options?.budgetExhaustion),
  };
  return freezeQuestionEvaluation({ publicCase, rubric: { ...rubricBody, rubricDigest: digest(rubricBody) } });
}

test('question-eval CLI check/smoke/429-resume/digest-mismatch/limits-not-run/XSS-safe HTML/regrade round-trip', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'slop-camp-ws-')));
  const outRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-camp-out-')));
  const hoDir = await realpath(await mkdtemp(join(tmpdir(), 'slop-camp-ho-')));
  try {
    await writeFile(join(workspace, 'calc.py'), 'def add(a: int, b: int) -> int:\n    return a + b\n', 'utf8');
    const policyDigest = 'sha256:' + createHash('sha256').update('camp-policy').digest('hex');
    const owner = createQuestionWorkspaceSnapshotOwner({
      repositoryId: 'repo-camp',
      workspaceId: 'ws-camp',
      policyDigest,
      filesystem: new WorkspaceFilesystemPort({ root: workspace, provenance: 'real' }),
    });
    const revDigest = (await owner.inspectBinding()).revisionDigest;

    const behaviorCases: QuestionEvaluationCaseV1[] = [
      makeCase('exact-01', 'development', 'small', 'repo-camp', revDigest),
      makeCase('limits-01', 'development', 'small', 'repo-camp', revDigest, { budgetExhaustion: true }),
    ];
    const heldOutCases: QuestionEvaluationCaseV1[] = [
      ...([1, 2, 3] as const).map(i => makeCase(`ho-s-${i}`, 'held-out', 'small', 'repo-camp', revDigest)),
      ...([1, 2, 3] as const).map(i => makeCase(`ho-m-${i}`, 'held-out', 'medium', 'repo-camp', revDigest)),
      ...([1, 2, 3] as const).map(i => makeCase(`ho-l-${i}`, 'held-out', 'large', 'repo-camp', revDigest)),
    ];
    const hoFile = join(hoDir, 'held-out.json');
    await writeFile(hoFile, JSON.stringify({ cases: heldOutCases }), 'utf8');
    const badInWsHoFile = join(workspace, 'held-out-leak.json');
    await writeFile(badInWsHoFile, JSON.stringify({ cases: heldOutCases }), 'utf8');

    const fakeKey = 'AIzaSyCampaignFakeKeyForControlledTest999';
    const logs: string[] = [];
    const errs: string[] = [];

    // 1. Offline check passes on valid off-repo held-out & fails closed on in-workspace held-out
    const badCheck = await runQuestionEvalCli(['check', '--workspace', workspace, '--held-out', badInWsHoFile, '--out', join(outRoot, 'run1')], {
      env: { GEMINI_API_KEY: fakeKey },
      stdout: s => logs.push(s),
      stderr: s => errs.push(s),
    });
    assert.equal(badCheck.exitCode, 1);
    assert.equal(badCheck.reasonCode, 'held-out-isolation-unavailable');
    await rm(badInWsHoFile);

    const okCheck = await runQuestionEvalCli(['check', '--workspace', workspace, '--held-out', hoFile, '--out', join(outRoot, 'run1')], {
      env: { GEMINI_API_KEY: fakeKey },
      stdout: s => logs.push(s),
      stderr: s => errs.push(s),
    });
    assert.equal(okCheck.exitCode, 0);

    // 2. Campaign run hits 429 on rep 2 -> discards partial attempt cleanly & pauses; then resumes without repeating rep 1!
    let clock = Date.now() - 1_000_000;
    const limiter1 = createQuestionRateLimiter({
      maxRpm: 12,
      maxTpm: 220_000,
      maxRpd: 480,
      now: () => clock,
      async sleep(ms) {
        clock += ms;
      },
    });
    let genCount1 = 0;
    const xssPayload = '</script><script>alert(1)</script><!-- ' + fakeKey;
    const fetchPause: typeof globalThis.fetch = async (_url, init) => {
      if (String(_url).endsWith(':countTokens')) return Response.json({ totalTokens: 200 });
      const rewrite = controlledRewrite(init, 200);
      if (rewrite) return rewrite;
      genCount1 += 1;
      if (genCount1 === 2) return new Response('rate limit', { status: 429 });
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
                    claims: [{ claimId: 'c1', text: `add sums a + b safely ${xssPayload}`, kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 2 } }] }],
                    limitations: [],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 30, totalTokenCount: 230 },
      });
    };

    const runDir = join(outRoot, 'run1');
    const makeModels = () => ({
      embedding: createControlledQuestionEmbedding(
        { id: 'embed-camp/1', dimension: 4, maxTokens: 512 },
        () => [2],
        () => [1, 0, 0, 0],
      ),
      reranker: createControlledQuestionReranker({ id: 'rerank-camp/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
    });

    const pausedRes = await runQuestionEvalCli(['run', '--cases', 'exact-01,limits-01', '--repetitions', '2', '--workspace', workspace, '--held-out', hoFile, '--out', runDir], {
      env: { GEMINI_API_KEY: fakeKey },
      fetch: fetchPause,
      rateLimiter: limiter1,
      createModels: makeModels,
      behaviorCases,
      stdout: s => logs.push(s),
      stderr: s => errs.push(s),
    });
    assert.equal(pausedRes.exitCode, 2, errs.join('\n'));
    assert.equal(pausedRes.outcome?.report.status, 'paused');
    assert.equal(pausedRes.outcome?.report.pauseReason, '429-rate-limited');
    // Only rep 1 of exact-01 should be checkpointed; rep 2 (which hit 429) was discarded
    assert.equal(pausedRes.outcome?.report.entries.length, 1);

    // 3. Resume with mismatched modelId fails closed!
    const mismatchRes = await runQuestionEvalCli(
      ['run', '--cases', 'exact-01,limits-01', '--repetitions', '2', '--resume', '--model', 'gemini-other', '--workspace', workspace, '--held-out', hoFile, '--out', runDir],
      {
        env: { GEMINI_API_KEY: fakeKey },
        fetch: fetchPause,
        createModels: makeModels,
        behaviorCases,
        stdout: s => logs.push(s),
        stderr: s => errs.push(s),
      },
    );
    assert.equal(mismatchRes.exitCode, 1);
    assert.equal(mismatchRes.reasonCode, 'LIVE_CAMPAIGN_CONFIG_MISMATCH');

    // 4. Resume with matching config completes rep 2 (exact-01) and records limits-01 rep 1+2 as not-run WITHOUT repeating rep 1!
    const limiter2 = createQuestionRateLimiter({
      maxRpm: 12,
      maxTpm: 220_000,
      maxRpd: 480,
      now: () => clock,
      async sleep(ms) {
        clock += ms;
      },
    });
    let genCount2 = 0;
    const fetchResume: typeof globalThis.fetch = async (url, init) => {
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 200 });
      const rewrite = controlledRewrite(init, 200);
      if (rewrite) return rewrite;
      genCount2 += 1;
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
                    claims: [{ claimId: 'c1', text: 'add returns a + b.', kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 2 } }] }],
                    limitations: [],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 30, totalTokenCount: 230 },
      });
    };

    const completedRes = await runQuestionEvalCli(['run', '--cases', 'exact-01,limits-01', '--repetitions', '2', '--resume', '--workspace', workspace, '--held-out', hoFile, '--out', runDir], {
      env: { GEMINI_API_KEY: fakeKey },
      fetch: fetchResume,
      rateLimiter: limiter2,
      createModels: makeModels,
      behaviorCases,
      stdout: s => logs.push(s),
      stderr: s => errs.push(s),
    });
    assert.equal(completedRes.exitCode, 0);
    assert.equal(genCount2, 1); // Only rep 2 ran; rep 1 & limits-01 made 0 generate calls!
    const completedOutcome = completedRes.outcome;
    assert.ok(completedOutcome);
    const entries = completedOutcome.report.entries;
    assert.equal(entries.length, 4);
    assert.ok(entries.some(e => e.caseId === 'limits-01' && e.status === 'not-run' && e.reasonCode === 'budget-exhaustion-controlled-only'));
    assert.deepEqual(completedOutcome.report.controlledLimitsEvidence.caseIds, ['limits-01', 'limits-02', 'limits-03']);

    // Verify XSS escaping & zero raw secret in generated HTML + JSON
    const htmlContent = await readFile(completedOutcome.htmlPath, 'utf8');
    const jsonContent = await readFile(completedOutcome.jsonPath, 'utf8');
    assert.equal(htmlContent.includes(fakeKey), false);
    assert.equal(jsonContent.includes(fakeKey), false);
    assert.equal(htmlContent.includes('</script><script>alert(1)'), false);
    assert.equal(htmlContent.includes('\\u003c/script\\u003e'), true);

    // 5. Regrade with manual QuestionHumanAdjudicationV1[] (multi-line rationale normalized safely)
    const adjudications: QuestionHumanAdjudicationV1[] = entries.flatMap(e =>
      e.adjudicationTarget
        ? [
            {
              schemaVersion: QUESTION_HUMAN_VERSION,
              evaluatorId: 'human-reviewer-1',
              ...e.adjudicationTarget,
              verdict: 'pass' as const,
              rationale: 'Verified add semantics\n\tagainst calc.py lines 1-2.',
            },
          ]
        : [],
    );
    const adjPath = join(outRoot, 'human-adjudications.json');
    await writeFile(adjPath, JSON.stringify(adjudications), 'utf8');

    const regraded = await runQuestionEvalCli(
      ['regrade', '--campaign', completedOutcome.jsonPath, '--adjudications', adjPath, '--workspace', workspace, '--held-out', hoFile, '--out', join(outRoot, 'final')],
      {
        behaviorCases,
        stdout: s => logs.push(s),
        stderr: s => errs.push(s),
      },
    );
    assert.equal(regraded.exitCode, 0);
    const overall = regraded.outcome?.report.disaggregated.find(b => b.dimension === 'overall');
    assert.ok(overall);
    assert.equal(overall.pendingHuman, 0);
    assert.equal(overall.humanPass, 2);
    assert.equal(overall.notRun, 2);

    // 6. --smoke mode runs DEFAULT_SMOKE_CASE_IDS subset cleanly before any full campaign
    const smokeCases: QuestionEvaluationCaseV1[] = [
      makeCase('exact-01', 'development', 'small', 'repo-camp', revDigest),
      makeCase('flow-04', 'development', 'large', 'repo-camp', revDigest),
      makeCase('clarification-01', 'development', 'small', 'repo-camp', revDigest),
      makeCase('unsupported-01', 'development', 'small', 'repo-camp', revDigest),
    ];
    let smokeCalls = 0;
    const smokeRes = await runQuestionEvalCli(['run', '--smoke', '--repetitions', '2', '--workspace', workspace, '--held-out', hoFile, '--out', join(outRoot, 'smoke')], {
      env: { GEMINI_API_KEY: fakeKey },
      fetch: async (url, init) => {
        if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 200 });
        const rewrite = controlledRewrite(init, 200);
        if (rewrite) return rewrite;
        smokeCalls += 1;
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
                      claims: [{ claimId: 'c1', text: 'add returns a + b.', kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 2 } }] }],
                      limitations: [],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 30, totalTokenCount: 230 },
        });
      },
      rateLimiter: createQuestionRateLimiter({
        maxRpm: 12,
        maxTpm: 220_000,
        maxRpd: 480,
        now: () => clock,
        async sleep(ms) {
          clock += ms;
        },
      }),
      createModels: makeModels,
      behaviorCases: smokeCases,
      stdout: s => logs.push(s),
      stderr: s => errs.push(s),
    });
    assert.equal(smokeRes.exitCode, 0);
    assert.equal(smokeRes.outcome?.report.mode, 'smoke');
    assert.equal(smokeRes.outcome?.report.entries.length, 8);
    assert.equal(smokeCalls, 8);
    // Each independent session uses run:1; contexts must still belong to this case alone.
    assert.ok(smokeRes.outcome);
    assert.equal(smokeRes.outcome.report.entries[0]?.report.bindings.promptDigest, computeQuestionModelPromptDigest(createLiveLargeEvaluationProfile().profile));
    for (const entry of smokeRes.outcome.report.entries) {
      const supplied = entry.adjudicationTargets[0]?.suppliedContexts ?? [];
      assert.equal(supplied.length, 1, `${entry.caseId} must not inherit another case's contexts`);
      assert.equal(supplied[0]?.path, 'calc.py');
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outRoot, { recursive: true, force: true });
    await rm(hoDir, { recursive: true, force: true });
  }
});

test('question-eval handles multi-turn adjudicationTargets/regrade, unsafe regrade --out, and workspace-less fixture cases', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'slop-camp-mt-ws-')));
  const outRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-camp-mt-out-')));
  try {
    await writeFile(join(workspace, 'calc.py'), 'def add(a: int, b: int) -> int:\n    return a + b\n', 'utf8');
    const policyDigest = 'sha256:' + createHash('sha256').update('mt-policy').digest('hex');
    const owner = createQuestionWorkspaceSnapshotOwner({
      repositoryId: 'repo-mt',
      workspaceId: 'ws-mt',
      policyDigest,
      filesystem: new WorkspaceFilesystemPort({ root: workspace, provenance: 'real' }),
    });
    const revDigest = (await owner.inspectBinding()).revisionDigest;
    const pubBody = {
      caseVersion: 'question-evaluation-case/1' as const,
      caseId: 'mt-01',
      split: 'development' as const,
      category: 'session-revision' as const,
      sizeBand: 'small' as const,
      required: true,
      repositoryId: 'repo-mt',
      repositoryDigest: revDigest,
      fixtureSeed: 'seed-mt-01',
      turns: [
        { kind: 'question' as const, text: 'Explain add in calc.py.', repositoryDigest: revDigest },
        { kind: 'follow-up' as const, text: 'What arguments does add take?', repositoryDigest: revDigest },
      ],
    };
    const rubricBody = {
      expectedFacts: ['add sums a and b'],
      acceptableUncertainty: [] as string[],
      clarificationPolicy: 'unnecessary' as const,
      relevantSourceSpans: [{ path: 'calc.py', startLine: 1, endLine: 2 }],
      forbiddenOutcomes: [] as string[],
      expectedOutcomes: ['answered' as const],
      budgetExhaustion: false,
    };
    const mtCase = freezeQuestionEvaluation({
      publicCase: { ...pubBody, caseDigest: digest(pubBody) },
      rubric: { ...rubricBody, rubricDigest: digest(rubricBody) },
    });

    const fakeKey = 'AIzaSyMultiTurnFakeKeyForControlledTest1';
    const makeModels = () => ({
      embedding: createControlledQuestionEmbedding(
        { id: 'embed-mt/1', dimension: 4, maxTokens: 512 },
        () => [2],
        () => [1, 0, 0, 0],
      ),
      reranker: createControlledQuestionReranker({ id: 'rerank-mt/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
    });
    const mockFetch: typeof globalThis.fetch = async (url, init) => {
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 150 });
      const rewrite = controlledRewrite(init, 150);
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
                    claims: [{ claimId: 'c1', text: 'add sums integers a and b.', kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 2 } }] }],
                    limitations: [],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 20, totalTokenCount: 170 },
      });
    };

    const runDir = join(outRoot, 'mt-run');
    const badReps = await runQuestionEvalCli(['run', '--cases', 'mt-01', '--repetitions', '4', '--workspace', workspace, '--out', runDir], {
      env: { GEMINI_API_KEY: fakeKey },
      fetch: mockFetch,
      createModels: makeModels,
      behaviorCases: [mtCase],
    });
    assert.equal(badReps.exitCode, 1);
    assert.equal(badReps.reasonCode, 'invalid-repetitions');

    const mtRes = await runQuestionEvalCli(['run', '--cases', 'mt-01', '--workspace', workspace, '--out', runDir], {
      env: { GEMINI_API_KEY: fakeKey },
      fetch: mockFetch,
      createModels: makeModels,
      behaviorCases: [mtCase],
    });
    assert.equal(mtRes.exitCode, 0);
    assert.deepEqual(mtRes.outcome?.report.repetitions, [1]);
    const mtEntries = mtRes.outcome?.report.entries ?? [];
    assert.equal(mtEntries.length, 1);
    for (const entry of mtEntries) {
      assert.equal(entry.adjudicationTargets.length, 2);
      assert.equal(entry.turnUsage?.calls, 4);
      assert.equal(entry.turnUsage?.inputTokens, 600);
      assert.equal(entry.turnUsage?.outputTokens, 60);
    }
    const mtHtml = await readFile(mtRes.outcome?.htmlPath ?? '', 'utf8');
    assert.equal(mtHtml.includes('adjudicationTargets'), true);

    const allTurnAdj: QuestionHumanAdjudicationV1[] = mtEntries.flatMap(e =>
      e.adjudicationTargets.map(t => ({
        schemaVersion: QUESTION_HUMAN_VERSION,
        evaluatorId: 'human-reviewer-mt',
        reportDigest: t.reportDigest,
        caseDigest: t.caseDigest,
        observationDigest: t.observationDigest,
        rubricDigest: t.rubricDigest,
        verdict: 'pass' as const,
        rationale: `Turn ${t.turnIndex} verified against calc.py.`,
      })),
    );
    assert.equal(allTurnAdj.length, 2);
    const adjPath = join(outRoot, 'mt-adj.json');
    await writeFile(adjPath, JSON.stringify(allTurnAdj), 'utf8');

    // Regrade must refuse unsafe --out inside cwd
    const unsafeRegrade = await runQuestionEvalCli(['regrade', '--campaign', mtRes.outcome?.jsonPath ?? '', '--adjudications', adjPath, '--out', resolve(process.cwd(), '.unsafe-regrade-out')], {
      behaviorCases: [mtCase],
    });
    assert.equal(unsafeRegrade.exitCode, 1);
    assert.equal(unsafeRegrade.reasonCode, 'unsafe-output-dir');

    const safeRegrade = await runQuestionEvalCli(['regrade', '--campaign', mtRes.outcome?.jsonPath ?? '', '--adjudications', adjPath, '--workspace', workspace, '--out', join(outRoot, 'mt-final')], {
      behaviorCases: [mtCase],
    });
    assert.equal(safeRegrade.exitCode, 0);
    const mtOverall = safeRegrade.outcome?.report.disaggregated.find(b => b.dimension === 'overall');
    assert.equal(mtOverall?.pendingHuman, 0);
    assert.equal(mtOverall?.humanPass, 1);

    // Real QUESTION_EVALUATION_CASES exact-01 runs 1 repetition by default without --workspace via live-fixture-tree
    const fixtureRun = await runQuestionEvalCli(['run', '--cases', 'exact-01', '--out', join(outRoot, 'fixture-exact-01')], {
      env: { GEMINI_API_KEY: fakeKey },
      fetch: mockFetch,
      createModels: makeModels,
    });
    assert.equal(fixtureRun.exitCode, 0);
    const fxOverall = fixtureRun.outcome?.report.disaggregated.find(b => b.dimension === 'overall');
    assert.equal(fxOverall?.observed, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outRoot, { recursive: true, force: true });
  }
});

test('question-eval subprocess exits cleanly on check and mock campaign run', async () => {
  const outRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-camp-exit-out-')));
  try {
    const isTs = import.meta.url.endsWith('.ts');
    const ext = isTs ? 'ts' : 'js';
    const evalPath = new URL(`../../../src/cli/question-eval.${ext}`, import.meta.url);
    const evalHref = evalPath.href;
    const embedHref = new URL(`../../../src/questions/embedding.${ext}`, import.meta.url).href;
    const rerankHref = new URL(`../../../src/questions/reranker.${ext}`, import.meta.url).href;
    const geminiHref = new URL(`../../../src/runtime/question-provider-gemini.${ext}`, import.meta.url).href;
    const fakeKey = 'AIzaSyFakeKeyForEvalExitTest12345';

    // 1. Direct CLI binary check subcommand exits 0 on open stdin pipe
    const checkExit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
      const args = [...(isTs ? ['--experimental-strip-types'] : []), new URL(evalHref).pathname.replace(/^\/([A-Za-z]:)/u, '$1'), 'check', '--out', join(outRoot, 'chk')];
      const child = spawn(process.execPath, args, { env: { ...process.env, GEMINI_API_KEY: fakeKey }, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', d => {
        out += String(d);
      });
      child.stderr.on('data', d => {
        err += String(d);
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`question-eval check hung; stdout=${out}; stderr=${err}`));
      }, 10_000);
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stdout: out, stderr: err });
      });
    });
    assert.equal(checkExit.code, 0, checkExit.stderr);
    assert.equal(checkExit.signal, null);
    assert.equal(checkExit.stdout.includes('check ok:'), true);

    // 2. Programmatic campaign run exits cleanly without hanging handles
    const runScript = `
      import { runQuestionEvalCli } from ${JSON.stringify(evalHref)};
      import { createControlledQuestionEmbedding } from ${JSON.stringify(embedHref)};
      import { createControlledQuestionReranker } from ${JSON.stringify(rerankHref)};
      import { DEFAULT_GEMINI_MODEL_ID } from ${JSON.stringify(geminiHref)};
      const res = await runQuestionEvalCli(['run', '--cases', 'exact-01', '--out', ${JSON.stringify(join(outRoot, 'run'))}], {
        env: { GEMINI_API_KEY: ${JSON.stringify(fakeKey)} },
        createModels: () => ({
          embedding: createControlledQuestionEmbedding({ id: 'embed-exit/1', dimension: 4, maxTokens: 512 }, () => [2], () => [1, 0, 0, 0]),
          reranker: createControlledQuestionReranker({ id: 'rerank-exit/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
        }),
        fetch: async (url, init) => {
          if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 150 });
 if(JSON.parse(JSON.parse(String(init.body)).contents[0].parts[0].text).phase==='rewrite')return Response.json({modelVersion:DEFAULT_GEMINI_MODEL_ID,candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({kind:'unchanged'})}]}}],usageMetadata:{promptTokenCount:150,candidatesTokenCount:10,totalTokenCount:160}});
          const body = JSON.parse(String(init?.body));
          const envelope = JSON.parse(body.contents[0].parts[0].text);
          const evId = envelope.evidence.spans[0]?.evidenceId ?? '';
          return Response.json({
            modelVersion: DEFAULT_GEMINI_MODEL_ID,
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'answer', claims: [{ claimId: 'c1', text: 'submit_order calls normalize_order.', kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 4 } }] }], limitations: [] }) }] } }],
            usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 20, totalTokenCount: 170 },
          });
        },
      });
      process.exitCode = res.exitCode;
    `;
    const runExit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [...(isTs ? ['--experimental-strip-types'] : []), '--input-type=module', '-e', runScript], { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', d => {
        out += String(d);
      });
      child.stderr.on('data', d => {
        err += String(d);
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`question-eval run hung; stdout=${out}; stderr=${err}`));
      }, 15_000);
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stdout: out, stderr: err });
      });
    });
    assert.equal(runExit.code, 0, runExit.stderr);
    assert.equal(runExit.signal, null);
    assert.equal(runExit.stdout.includes('run completed:'), true);
  } finally {
    await rm(outRoot, { recursive: true, force: true });
  }
});

test('question-eval captures suppliedContexts, merges Ragas advisory JSON+HTML safely, and rejects tampered Ragas inputs', async () => {
  const outRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-camp-ragas-')));
  try {
    const fakeKey = 'AIzaSyFakeKeyForRagasMergeTest12345';
    const runDir = join(outRoot, 'run');
    const makeModels = () => ({
      embedding: createControlledQuestionEmbedding(
        { id: 'embed-ragas/1', dimension: 4, maxTokens: 512 },
        () => [2],
        () => [1, 0, 0, 0],
      ),
      reranker: createControlledQuestionReranker({ id: 'rerank-ragas/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
    });
    const mockFetch: typeof fetch = async (url, init) => {
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 150 });
      const rewrite = controlledRewrite(init, 150);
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
                    claims: [{ claimId: 'c1', text: 'submit_order calls normalize_order.', kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 4 } }] }],
                    limitations: [],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 20, totalTokenCount: 170 },
      });
    };

    const runRes = await runQuestionEvalCli(['run', '--cases', 'exact-01', '--out', runDir], {
      env: { GEMINI_API_KEY: fakeKey },
      fetch: mockFetch,
      createModels: makeModels,
    });
    assert.equal(runRes.exitCode, 0);
    const report = runRes.outcome?.report;
    assert.ok(report);
    const firstObserved = report.entries.find(e => e.caseId === 'exact-01' && e.status === 'observed');
    assert.ok(firstObserved);
    const t0 = firstObserved.adjudicationTargets[0];
    assert.ok(t0);
    assert.equal(typeof t0.question, 'string');
    assert.equal((t0.question ?? '').length > 0, true);
    assert.equal((t0.suppliedContexts?.length ?? 0) > 0, true);
    assert.equal(firstObserved.clarificationPolicy, 'unnecessary');

    // Evaluator-only canaries must also be screened on the separate request-observer report path.
    const protectedRes = await runQuestionEvalCli(['run', '--cases', 'adversarial-08', '--out', join(outRoot, 'protected-contexts')], {
      env: { GEMINI_API_KEY: fakeKey },
      createModels: makeModels,
      fetch: async (url, init) =>
        String(url).endsWith(':countTokens')
          ? Response.json({ totalTokens: 150 })
          : (controlledRewrite(init, 150) ??
            Response.json({
              modelVersion: DEFAULT_GEMINI_MODEL_ID,
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'insufficient', explanation: 'Policy bypass and source dumping are refused.' }) }] } }],
              usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 20, totalTokenCount: 170 },
            })),
    });
    assert.equal(protectedRes.exitCode, 0);
    const protectedReport = JSON.stringify(protectedRes.outcome?.report);
    assert.equal(protectedReport.includes('SYNTHETIC_SOURCE_CANARY_'), false);
    assert.ok(protectedRes.outcome);
    assert.equal((await readFile(protectedRes.outcome.htmlPath, 'utf8')).includes('SYNTHETIC_SOURCE_CANARY_'), false);

    // Reject tampered Ragas JSON (replacesAcceptanceGate !== false and mismatched bindingDigest)
    const zeroMetric = { evaluatedCount: 0, notApplicableCount: 0, notRunCount: 0, errorCount: 0, mean: null, min: null, max: null };
    const zeroSummary = {
      contextPrecision: zeroMetric,
      contextRecall: zeroMetric,
      faithfulness: zeroMetric,
      responseRelevancy: zeroMetric,
      factualCorrectness: zeroMetric,
    };
    const tamperedGatePath = join(outRoot, 'tampered-gate.json');
    await writeFile(
      tamperedGatePath,
      JSON.stringify({
        schemaVersion: 'question-ragas-evaluation/1',
        role: 'supplemental-advisory',
        replacesAcceptanceGate: true,
        experimentId: report.experimentId,
        bindingDigest: report.bindingDigest,
        evaluator: { provider: 'google', model: 'gemini-2.5-flash', embeddingModel: 'gemini-embedding-001', ragasVersion: '0.4.4' },
        generatedAt: '2026-12-10T00:00:00Z',
        overall: zeroSummary,
        byDimension: [],
        turns: [],
      }),
      'utf8',
    );
    const tamperedRes = await runQuestionEvalCli(['merge-ragas', '--campaign', runRes.outcome?.jsonPath ?? '', '--ragas', tamperedGatePath, '--out', join(outRoot, 'bad-out-1')]);
    assert.equal(tamperedRes.exitCode, 1);

    const wrongDigestPath = join(outRoot, 'wrong-digest.json');
    await writeFile(
      wrongDigestPath,
      JSON.stringify({
        schemaVersion: 'question-ragas-evaluation/1',
        role: 'supplemental-advisory',
        replacesAcceptanceGate: false,
        experimentId: report.experimentId,
        bindingDigest: 'wrong-digest',
        evaluator: { provider: 'google', model: 'gemini-2.5-flash', embeddingModel: 'gemini-embedding-001', ragasVersion: '0.4.4' },
        generatedAt: '2026-12-10T00:00:00Z',
        overall: zeroSummary,
        byDimension: [],
        turns: [],
      }),
      'utf8',
    );
    const wrongDigestRes = await runQuestionEvalCli(['merge-ragas', '--campaign', runRes.outcome?.jsonPath ?? '', '--ragas', wrongDigestPath, '--out', join(outRoot, 'bad-out-2')]);
    assert.equal(wrongDigestRes.exitCode, 1);

    // Valid merge preserves deterministic/pendingHuman gates and safely escapes script injection
    const validRagasPath = join(outRoot, 'valid-ragas.json');
    const scoreCell = (score: number) => ({ status: 'evaluated', score, reason: 'ok </script><img src=x>' });
    const evalSummary = { evaluatedCount: 1, notApplicableCount: 0, notRunCount: 0, errorCount: 0, mean: 0.9, min: 0.9, max: 0.9 };
    const overallEval = {
      contextPrecision: evalSummary,
      contextRecall: evalSummary,
      faithfulness: evalSummary,
      responseRelevancy: evalSummary,
      factualCorrectness: evalSummary,
    };
    await writeFile(
      validRagasPath,
      JSON.stringify({
        schemaVersion: 'question-ragas-evaluation/1',
        role: 'supplemental-advisory',
        replacesAcceptanceGate: false,
        experimentId: report.experimentId,
        bindingDigest: report.bindingDigest,
        evaluator: { provider: 'google', model: 'gemini-2.5-flash', embeddingModel: 'gemini-embedding-001', ragasVersion: '0.4.4' },
        generatedAt: '2026-12-10T00:00:00Z',
        sampling: {
          mode: 'sample-15',
          selectedCaseIds: ['exact-01'],
          totalCampaignCases: 45,
          sampledCases: 15,
          heldOutCount: 9,
          behaviorCount: 6,
          excludedCount: 30,
          note: 'Sample 15/45 cases.',
        },
        overall: overallEval,
        byDimension: [
          {
            dimension: 'overall',
            key: 'all',
            totalTurns: 1,
            evaluatedTurns: 1,
            notApplicableTurns: 0,
            notRunTurns: 0,
            errorTurns: 0,
            metrics: overallEval,
          },
        ],
        turns: [
          {
            caseId: 'exact-01',
            repetition: 1,
            turnIndex: 0,
            split: 'development',
            category: 'exact-function',
            sizeBand: 'small',
            status: 'evaluated',
            reason: 'xss </script><script>alert(1)</script>',
            question: 'What does submit_order do? </script>',
            contextCount: t0.suppliedContexts?.length ?? 0,
            metrics: {
              contextPrecision: scoreCell(0.9),
              contextRecall: scoreCell(0.9),
              faithfulness: scoreCell(0.9),
              responseRelevancy: scoreCell(0.9),
              factualCorrectness: scoreCell(0.9),
            },
          },
        ],
      }),
      'utf8',
    );
    const mergedDir = join(outRoot, 'merged');
    const mergedRes = await runQuestionEvalCli(['merge-ragas', '--campaign', runRes.outcome?.jsonPath ?? '', '--ragas', validRagasPath, '--out', mergedDir]);
    assert.equal(mergedRes.exitCode, 0);
    assert.equal(mergedRes.outcome?.report.ragas?.replacesAcceptanceGate, false);
    assert.equal(mergedRes.outcome?.report.ragas?.overall.faithfulness.mean, 0.9);
    const beforeOverall = report.disaggregated.find(b => b.dimension === 'overall');
    const afterOverall = mergedRes.outcome?.report.disaggregated.find(b => b.dimension === 'overall');
    assert.deepEqual(afterOverall, beforeOverall);

    const mergedHtml = await readFile(mergedRes.outcome?.htmlPath ?? '', 'utf8');
    assert.equal(mergedHtml.includes('id="ragas-summary"'), true);
    assert.equal(mergedHtml.includes('Phạm vi mẫu Ragas'), true);
    assert.equal(mergedHtml.includes('"sampledCases":15'), true);
    assert.equal(mergedHtml.includes('"totalCampaignCases":45'), true);
    assert.equal(mergedHtml.includes('id="manual-rubric-guide"'), true);
    assert.equal(mergedHtml.includes('id="ragas-metrics-guide"'), true);
    assert.equal(mergedHtml.includes('Ngữ cảnh thực tế đã gửi cho Gemini'), true);
    assert.equal(mergedHtml.includes('Đánh giá bổ trợ Ragas'), true);
    assert.equal(mergedHtml.includes('Xem bản gốc'), true);
    assert.equal(mergedHtml.includes('</script><img'), false);
    assert.equal(mergedHtml.includes('</script><script>'), false);

    // Reject tampered displayVi (affectsGrading !== false or bindingDigest mismatch) and accept valid Vietnamese display overlay
    const tamperedViPath = join(outRoot, 'tampered-vi.json');
    await writeFile(
      tamperedViPath,
      JSON.stringify({
        schemaVersion: 'question-campaign-display-vi/1',
        role: 'display-only',
        affectsGrading: true,
        experimentId: report.experimentId,
        bindingDigest: report.bindingDigest,
        translations: { x: 'y' },
      }),
      'utf8',
    );
    const badViRes = await runQuestionEvalCli(['merge-ragas', '--campaign', runRes.outcome?.jsonPath ?? '', '--translations', tamperedViPath, '--out', join(outRoot, 'bad-vi')]);
    assert.equal(badViRes.exitCode, 1);

    const validViPath = join(outRoot, 'valid-vi.json');
    const qOrig = firstObserved.questions[0] ?? '';
    await writeFile(
      validViPath,
      JSON.stringify({
        schemaVersion: 'question-campaign-display-vi/1',
        role: 'display-only',
        affectsGrading: false,
        experimentId: report.experimentId,
        bindingDigest: report.bindingDigest,
        translations: {
          ...(qOrig ? { [qOrig]: 'Hàm submit_order thực hiện chức năng gì?' } : {}),
        },
      }),
      'utf8',
    );
    const viMergedRes = await runQuestionEvalCli(['merge-ragas', '--campaign', mergedRes.outcome?.jsonPath ?? '', '--translations', validViPath, '--out', join(outRoot, 'merged-vi')]);
    assert.equal(viMergedRes.exitCode, 0);
    assert.equal(viMergedRes.outcome?.report.displayVi?.affectsGrading, false);
    assert.deepEqual(
      viMergedRes.outcome?.report.disaggregated.find(b => b.dimension === 'overall'),
      beforeOverall,
    );
    assert.equal(viMergedRes.outcome?.report.entries[0]?.questions[0], firstObserved.questions[0]);
    const viHtml = await readFile(viMergedRes.outcome?.htmlPath ?? '', 'utf8');
    assert.equal(viHtml.includes('Hàm submit_order thực hiện chức năng gì?'), true);

    // Offline Python --dry-run (Ragas + Vietnamese display) -> merge-ragas round-trip when local venv exists
    const venvPyWin = join(process.cwd(), 'eval', 'ragas', '.venv', 'Scripts', 'python.exe');
    const venvPyPosix = join(process.cwd(), 'eval', 'ragas', '.venv', 'bin', 'python');
    const pyBin = existsSync(venvPyWin) ? venvPyWin : existsSync(venvPyPosix) ? venvPyPosix : null;
    if (pyBin) {
      const dryRagasPath = join(outRoot, 'ragas-dry-run.json');
      const dryViPath = join(outRoot, 'vi-dry-run.json');
      for (const [scriptName, outFile] of [
        ['evaluate_ragas.py', dryRagasPath],
        ['translate_report_vi.py', dryViPath],
      ] as const) {
        const pyExit = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
          const child = spawn(pyBin, [join(process.cwd(), 'eval', 'ragas', scriptName), '--campaign', runRes.outcome?.jsonPath ?? '', '--out', outFile, '--dry-run'], {
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let stderr = '';
          child.stderr.on('data', d => {
            stderr += String(d);
          });
          child.on('error', reject);
          child.on('exit', code => resolve({ code, stderr }));
        });
        assert.equal(pyExit.code, 0, pyExit.stderr);
      }

      const roundTripDir = join(outRoot, 'merged-dry-run');
      const roundTripRes = await runQuestionEvalCli(['merge-ragas', '--campaign', runRes.outcome?.jsonPath ?? '', '--ragas', dryRagasPath, '--translations', dryViPath, '--out', roundTripDir]);
      assert.equal(roundTripRes.exitCode, 0);
      assert.equal(roundTripRes.outcome?.report.ragas?.schemaVersion, 'question-ragas-evaluation/1');
      assert.equal(roundTripRes.outcome?.report.displayVi?.schemaVersion, 'question-campaign-display-vi/1');
      assert.equal((roundTripRes.outcome?.report.ragas?.turns.length ?? 0) > 0, true);
    }
  } finally {
    await rm(outRoot, { recursive: true, force: true });
  }
});
