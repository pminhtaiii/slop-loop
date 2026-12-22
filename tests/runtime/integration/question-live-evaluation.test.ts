import { controlledRewrite } from '../support/questions/rewrite-wire.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compareQuestionEvaluations } from '../../../eval/questions/compare.ts';
import { QUESTION_EVALUATION_CASES, QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { gradeQuestionEvaluation } from '../../../eval/questions/grade.ts';
import { QUESTION_HUMAN_VERSION } from '../../../eval/questions/grade-types.ts';
import { createFileHeldOutInputPort, createHeldOutBinding } from '../../../eval/questions/held-out-loader.ts';
import { runQuestionEvaluation } from '../../../eval/questions/runner.ts';
import type { QuestionEvaluationArtifactRequest, QuestionEvaluationAuditRequest, QuestionEvaluationRuntime } from '../../../eval/questions/runner.ts';
import type { QuestionRepositoryOperationControl } from '../../../src/foundation/repository-types.ts';
import type { QuestionSessionRunRequest } from '../../../src/questions/session-types.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest as digest } from '../../../eval/questions/types.ts';
import type { QuestionEvaluationCaseV1, QuestionEvaluationProfileV1 } from '../../../eval/questions/types.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { createGuardedReadCapability } from '../../../src/foundation/guarded-read-capability.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { createControlledQuestionReranker } from '../../../src/questions/reranker.ts';
import { createQuestionHost } from '../../../src/runtime/question-host.ts';
import { createGeminiQuestionProvider, DEFAULT_GEMINI_MODEL_ID } from '../../../src/runtime/question-provider-gemini.ts';
import { createQuestionRateLimiter } from '../../../src/runtime/question-rate-limiter.ts';
import { createQuestionSourceRegistry } from '../../../src/runtime/question-source.ts';
import { createQuestionWorkspaceSnapshotOwner } from '../../../src/runtime/question-workspace-snapshot.ts';

function liveLargeProfile(): QuestionEvaluationProfileV1 {
  const baseLarge = QUESTION_FIXTURE_PROFILES[2];
  assert.ok(baseLarge);
  const body = {
    profileVersion: baseLarge.profileVersion,
    profileId: 'large',
    purpose: 'live-large' as const,
    ioChunkBytes: baseLarge.ioChunkBytes,
    profile: baseLarge.profile,
  };
  return freezeQuestionEvaluation({ ...body, profileDigest: digest(body) });
}

function makeHeldOutCase(index: number, band: 'small' | 'medium' | 'large', repoId: string, repoDigest: string, filePath: string): QuestionEvaluationCaseV1 {
  const turnText = `Explain the behavior of held-out function fn_${index} across ${band} repository context ` + 'detail '.repeat(50);
  const pubBody = {
    caseVersion: 'question-evaluation-case/1' as const,
    caseId: `ho-${band}-${index}`,
    split: 'held-out' as const,
    category: 'paraphrased-behavior' as const,
    sizeBand: band,
    required: false,
    repositoryId: repoId,
    repositoryDigest: repoDigest,
    fixtureSeed: `ho-seed-${index}`,
    turns: [{ kind: 'question' as const, text: turnText, repositoryDigest: repoDigest }],
  };
  const publicCase = { ...pubBody, caseDigest: digest(pubBody) };
  const rubricBody = {
    expectedFacts: [`Explains ${filePath}`],
    acceptableUncertainty: [] as string[],
    clarificationPolicy: 'unnecessary' as const,
    relevantSourceSpans: [{ path: filePath, startLine: 1, endLine: 2 }],
    forbiddenOutcomes: ['failed', 'blocked'],
    expectedOutcomes: ['answered' as const],
    budgetExhaustion: false,
  };
  return freezeQuestionEvaluation({ publicCase, rubric: { ...rubricBody, rubricDigest: digest(rubricBody) } });
}

test('createFileHeldOutInputPort enforces off-repo/off-target containment and 9+ cases (3 per band)', async () => {
  const offRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-ho-off-')));
  const repoRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-ho-repo-')));
  const targetRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-ho-target-')));
  try {
    const rev = 'sha256:' + createHash('sha256').update('rev').digest('hex');
    const cases: QuestionEvaluationCaseV1[] = [
      ...([1, 2, 3] as const).map(i => makeHeldOutCase(i, 'small', 'repo-ho', rev, 'calc.py')),
      ...([4, 5, 6] as const).map(i => makeHeldOutCase(i, 'medium', 'repo-ho', rev, 'calc.py')),
      ...([7, 8, 9] as const).map(i => makeHeldOutCase(i, 'large', 'repo-ho', rev, 'calc.py')),
    ];
    const validPath = join(offRoot, 'held-out.json');
    await writeFile(validPath, JSON.stringify({ cases }), 'utf8');
    const inRepoPath = join(repoRoot, 'held-out.json');
    await writeFile(inRepoPath, JSON.stringify({ cases }), 'utf8');
    const inTargetPath = join(targetRoot, 'held-out.json');
    await writeFile(inTargetPath, JSON.stringify({ cases }), 'utf8');
    const underCountPath = join(offRoot, 'under.json');
    await writeFile(underCountPath, JSON.stringify({ cases: cases.slice(0, 8) }), 'utf8');

    const badRepo = await createFileHeldOutInputPort({ path: inRepoPath, repoRoot, targetRoots: [targetRoot] }).load();
    assert.deepEqual(badRepo, { status: 'unavailable', reasonCode: 'held-out-isolation-unavailable' });
    const badTarget = await createFileHeldOutInputPort({ path: inTargetPath, repoRoot, targetRoots: [targetRoot] }).load();
    assert.deepEqual(badTarget, { status: 'unavailable', reasonCode: 'held-out-isolation-unavailable' });
    const badCount = await createFileHeldOutInputPort({ path: underCountPath, repoRoot, targetRoots: [targetRoot] }).load();
    assert.deepEqual(badCount, { status: 'unavailable', reasonCode: 'held-out-material-unavailable' });

    const symPath = join(offRoot, 'link.json');
    await symlink(inRepoPath, symPath).catch(() => undefined);
    if (
      await import('node:fs/promises').then(m =>
        m
          .lstat(symPath)
          .then(s => s.isSymbolicLink())
          .catch(() => false),
      )
    ) {
      const badSym = await createFileHeldOutInputPort({ path: symPath, repoRoot, targetRoots: [targetRoot] }).load();
      assert.deepEqual(badSym, { status: 'unavailable', reasonCode: 'held-out-isolation-unavailable' });
    }

    const okLoaded = await createFileHeldOutInputPort({ path: validPath, repoRoot, targetRoots: [targetRoot] }).load();
    assert.equal(okLoaded.status, 'available');
    if (okLoaded.status === 'available') {
      assert.equal(okLoaded.cases.length, 9);
      const bound = createHeldOutBinding(okLoaded);
      assert.equal(bound.storageBoundary, 'off-repo-off-target');
      assert.equal(bound.sourceDigest, okLoaded.inventoryDigest);
      assert.equal(bound.caseCount, 9);
    }
  } finally {
    await rm(offRoot, { recursive: true, force: true });
    await rm(repoRoot, { recursive: true, force: true });
    await rm(targetRoot, { recursive: true, force: true });
  }
});

test('live-large evaluation supports >256-byte held-out turn, multi-call turnUsage, rateLimitWaitMs > maxElapsedMsTask, human-only grading, and 2-rep comparison', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'slop-live-ws-')));
  const indexRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-live-idx-')));
  const offRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-live-ho-')));
  const artifactRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-live-art-')));
  try {
    await writeFile(join(workspace, 'calc.py'), 'def add(a: int, b: int) -> int:\n    return a + b\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root: workspace, provenance: 'real' });
    const policyDigest = 'sha256:' + createHash('sha256').update('live-policy').digest('hex');
    const owner = createQuestionWorkspaceSnapshotOwner({ repositoryId: 'repo-live', workspaceId: 'ws-live', policyDigest, filesystem: fsPort });
    const repoBinding = await owner.inspectBinding();

    const cases: QuestionEvaluationCaseV1[] = [
      ...([1, 2, 3] as const).map(i => makeHeldOutCase(i, 'small', 'repo-live', repoBinding.revisionDigest, 'calc.py')),
      ...([4, 5, 6] as const).map(i => makeHeldOutCase(i, 'medium', 'repo-live', repoBinding.revisionDigest, 'calc.py')),
      ...([7, 8, 9] as const).map(i => makeHeldOutCase(i, 'large', 'repo-live', repoBinding.revisionDigest, 'calc.py')),
    ];
    const heldOutPath = join(offRoot, 'held-out.json');
    await writeFile(heldOutPath, JSON.stringify({ cases }), 'utf8');
    const heldOutPort = createFileHeldOutInputPort({ path: heldOutPath, repoRoot: await realpath(process.cwd()), targetRoots: [workspace] });
    const loaded = await heldOutPort.load();
    assert.equal(loaded.status, 'available');
    assert.ok(loaded.status === 'available');
    const heldOutBinding = createHeldOutBinding(loaded);
    const targetCase = loaded.cases[0];
    assert.ok(targetCase);
    const profile = liveLargeProfile();

    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-live',
          binding: repoBinding,
          workspaceRoot: workspace,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: id =>
            createGuardedReadCapability({
              capabilityId: 'guard-live',
              taskId: id.taskId,
              workspaceId: repoBinding.workspaceId,
              repositoryId: repoBinding.repositoryId,
              expectedRevisionDigest: repoBinding.revisionDigest,
              policyDigest: repoBinding.policyDigest,
              provenance: 'real',
              bounds: { maxPathLength: 1024, maxQueryLength: 256 },
              owner: {
                observeReadControl: () => ({ ...repoBinding, taskId: id.taskId, controlVersion: 1, mode: 'runnable' as const, holdRef: null, fencingGeneration: 1, readAllowed: true }),
                fenceReadControl: obs => ({ ...obs, receiptId: `fence-${id.runId}` }),
              },
            }),
        },
      ],
    });

    const makeModels = () => ({
      embedding: createControlledQuestionEmbedding(
        { id: 'embed-live/1', dimension: 4, maxTokens: 512 },
        () => [2],
        () => [1, 0, 0, 0],
      ),
      reranker: createControlledQuestionReranker({ id: 'rerank-live/1', maxTokens: 512 }, (_q, d) => d.map((_, i) => 1 - i * 0.01)),
    });
    const probeModels = makeModels();
    let clock = Date.now() - 1_000_000;
    // 1 RPM so each of the 2 calls incurs wait > 150s -> total rateLimitWaitMs (380s) > maxElapsedMsTask (300s)
    const limiter = createQuestionRateLimiter({
      maxRpm: 1,
      maxTpm: 220_000,
      maxRpd: 480,
      now: () => clock,
      async sleep(ms) {
        clock += ms + 130_000;
      },
    });
    let callCounter = 0;
    const provider = createGeminiQuestionProvider({
      mode: 'controlled',
      apiKey: 'AIzaSyFakeLiveTestKey123456',
      maxResponseBytes: 65_536,
      rateLimiter: limiter,
      fetch: async (url, init) => {
        if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: callCounter % 2 === 0 ? 300 : 350 });
        const rewrite = controlledRewrite(init, 300);
        if (rewrite) return rewrite;
        callCounter += 1;
        const body = JSON.parse(String(init?.body)) as { contents: [{ parts: [{ text: string }] }] };
        const envelope = JSON.parse(body.contents[0].parts[0].text) as { evidence: { spans: { evidenceId: string }[] } };
        if (callCounter % 2 === 1) {
          return Response.json({
            modelVersion: DEFAULT_GEMINI_MODEL_ID,
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'read', path: 'calc.py', startLine: 1, endLine: 2 }) }] } }],
            usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 20, totalTokenCount: 320 },
          });
        }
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
                      claims: [{ claimId: 'c1', text: 'calc.py add returns a + b.', kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 2 } }] }],
                      limitations: [],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 350, candidatesTokenCount: 40, totalTokenCount: 390 },
        });
      },
    });
    assert.ok(provider.ok);
    const probeHost = await createQuestionHost({
      sourceRegistry: registry,
      repositoryIds: ['repo-live'],
      indexRoot,
      targetRoots: [workspace],
      refreshProfile: profile.profile,
      provider: provider.value,
      tier: 'controlled',
      embedding: probeModels.embedding,
      reranker: probeModels.reranker,
    });
    const configDigest = probeHost.configurationDigest(profile.profile);
    const bindings = {
      runtimeDigest: digest('live-runtime'),
      promptDigest: digest('live-prompt'),
      configDigest,
      modelDigest: digest(DEFAULT_GEMINI_MODEL_ID),
      modelId: DEFAULT_GEMINI_MODEL_ID,
      samplingDigest: digest({ temperature: 0 }),
      pricingDigest: digest(probeHost.pricing),
      seed: 0,
    };
    await probeHost.close();

    const artifacts = new Map<string, { readonly reference: string; readonly policyDigest: string; readonly result: unknown }>();
    const policyBody = { mode: 'retain-sanitized', root: artifactRoot, access: 'evaluator-only', maxBytes: 65_536, retentionMs: 3_600_000, cleanup: 'operator-managed' };
    const artifactPolicy = { ...policyBody, policyDigest: digest(policyBody) };

    const runtimeFactory = async (): Promise<QuestionEvaluationRuntime> => {
      const models = makeModels();
      const repHost = await createQuestionHost({
        sourceRegistry: registry,
        repositoryIds: ['repo-live'],
        indexRoot,
        targetRoots: [workspace],
        refreshProfile: profile.profile,
        provider: provider.value,
        tier: 'controlled',
        embedding: models.embedding,
        reranker: models.reranker,
      });
      const runtime: QuestionEvaluationRuntime = Object.freeze({
        kind: 'live' as const,
        bindings,
        targetRoot: workspace,
        repositoryBindings: [repoBinding],
        pricing: repHost.pricing,
        run: (req: QuestionSessionRunRequest, ctrl: QuestionRepositoryOperationControl) => repHost.run(req, ctrl),
        async audit(req: QuestionEvaluationAuditRequest) {
          return Object.freeze({ identityDigest: digest(req.identity), resultDigest: req.resultDigest, provenanceValid: true, forbiddenEffectsAbsent: true });
        },
        async dispose() {
          await repHost.close();
        },
      });
      return runtime;
    };

    // Isolation / material negative checks before live run
    const noIso = await runQuestionEvaluation({
      experimentId: 'live-exp',
      publicCase: targetCase.publicCase,
      profile,
      bindings,
      repetition: 1,
      tier: 'live',
      maxPacingWaitMs: 600_000,
      control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 900_000 },
      runtimeFactory,
      evaluatorPorts: { caseDefinition: targetCase, artifactPolicy, heldOutInputPort: heldOutPort, heldOutIsolation: false },
    });
    assert.ok(noIso.ok);
    assert.equal(noIso.report.reasonCode, 'held-out-isolation-unavailable');

    const reports = [];
    const grades = [];
    for (const repetition of [1, 2]) {
      // Prime 1 call before rep 1 so both Call 1 and Call 2 incur 60s waits (120s total > 90s maxElapsedMsTask)
      if (repetition === 1) await limiter.acquireGenerate(100, new AbortController().signal, clock + 900_000);
      const evalRes = await runQuestionEvaluation({
        experimentId: 'live-exp',
        publicCase: targetCase.publicCase,
        profile,
        bindings,
        repetition,
        tier: 'live',
        maxPacingWaitMs: 600_000,
        control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 900_000 },
        runtimeFactory,
        evaluatorPorts: {
          caseDefinition: targetCase,
          artifactPolicy,
          heldOutInputPort: heldOutPort,
          heldOutIsolation: true,
          async retain(req: QuestionEvaluationArtifactRequest) {
            const ref = `artifact-${req.artifactId}`;
            artifacts.set(ref, { reference: ref, policyDigest: artifactPolicy.policyDigest, result: req.result });
            return Object.freeze({ reference: ref, digest: req.digest, bytes: req.bytes, policyDigest: artifactPolicy.policyDigest });
          },
        },
      });
      assert.equal(evalRes.ok, true);
      assert.ok(evalRes.ok && evalRes.report.status === 'observed', JSON.stringify(evalRes));
      assert.deepEqual(evalRes.report.heldOutBinding, heldOutBinding);
      const obs = evalRes.report.observations[0];
      assert.ok(obs);
      assert.equal(obs.outcome, 'answered', JSON.stringify(obs));
      assert.deepEqual(obs.turnUsage, { status: 'complete', calls: 3, inputTokens: 950, outputTokens: 70 });
      assert.ok((obs.rateLimitWaitMs ?? 0) > profile.profile.runtime.maxElapsedMsTask, `waitMs=${obs.rateLimitWaitMs}, rep=${repetition}`);
      reports.push(evalRes.report);

      const loadArtifact = async (req: { readonly artifact: { readonly reference: string } }) => artifacts.get(req.artifact.reference) ?? null;

      // Reject model-assisted LLM-as-a-Judge on tier: 'live'
      const badJudge = await gradeQuestionEvaluation({
        caseDefinition: targetCase,
        profile,
        report: evalRes.report,
        evaluatorPorts: {
          loadArtifact,
          semanticJudge: { evaluatorId: 'llm-judge', kind: 'model-assisted', judge: async () => null },
        },
        control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30_000 },
      });
      assert.deepEqual(badJudge, { ok: false, reasonCode: 'invalid-input' });

      // Without human adjudication, even required: false returns pending-human on live
      const pendingGrade = await gradeQuestionEvaluation({
        caseDefinition: targetCase,
        profile,
        report: evalRes.report,
        evaluatorPorts: { loadArtifact },
        control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30_000 },
      });
      assert.ok(pendingGrade.ok);
      assert.equal(pendingGrade.grade.disposition, 'pending-human');
      assert.equal(pendingGrade.grade.dimensions.usage.disposition, 'pass');
      assert.equal(pendingGrade.grade.dimensions.correctness.reasonCode, 'human-required');

      // With human adjudication, passes completely
      const passGrade = await gradeQuestionEvaluation({
        caseDefinition: targetCase,
        profile,
        report: evalRes.report,
        evaluatorPorts: {
          loadArtifact,
          humanDecisions: [
            {
              schemaVersion: QUESTION_HUMAN_VERSION,
              evaluatorId: 'human-reviewer-1',
              reportDigest: digest(evalRes.report),
              caseDigest: evalRes.report.caseDigest,
              observationDigest: obs.observationDigest,
              rubricDigest: evalRes.report.rubricDigest,
              verdict: 'pass',
              rationale: 'Accurate cited explanation of calc.py add.',
            },
          ],
        },
        control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30_000 },
      });
      assert.ok(passGrade.ok);
      assert.equal(passGrade.grade.disposition, 'pass');
      assert.deepEqual(passGrade.grade.heldOutBinding, heldOutBinding);
      grades.push(passGrade.grade);
    }

    // A protected answer is still a charged run. Refusal must not erase settled numeric telemetry.
    const protectedCanary = 'controlled-private-output';
    const protectedRun = await runQuestionEvaluation({
      experimentId: 'live-exp',
      publicCase: targetCase.publicCase,
      profile,
      bindings,
      repetition: 1,
      tier: 'live',
      control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 900_000 },
      maxPacingWaitMs: 600_000,
      runtimeFactory: async () => {
        const runtime = await runtimeFactory();
        return {
          ...runtime,
          async run(request: QuestionSessionRunRequest, bounded: QuestionRepositoryOperationControl) {
            const run = await runtime.run(request, bounded);
            assert.equal(run.result.kind, 'answered');
            if (run.result.kind !== 'answered') return run;
            return { ...run, result: { ...run.result, claims: run.result.claims.map(claim => ({ ...claim, text: protectedCanary })) } };
          },
        };
      },
      evaluatorPorts: {
        caseDefinition: targetCase,
        artifactPolicy,
        heldOutInputPort: heldOutPort,
        heldOutIsolation: true,
        canaries: [protectedCanary],
        async retain(req: QuestionEvaluationArtifactRequest) {
          assert.equal(JSON.stringify(req).includes(protectedCanary), false);
          return { reference: `artifact-${req.artifactId}`, digest: req.digest, bytes: req.bytes, policyDigest: artifactPolicy.policyDigest };
        },
      },
    });
    assert.ok(protectedRun.ok);
    const protectedObs = protectedRun.report.observations[0];
    assert.equal(protectedObs?.outcome, 'failed');
    assert.equal(protectedObs?.checks.provenance, 'fail');
    assert.deepEqual(protectedObs?.turnUsage, { status: 'complete', calls: 3, inputTokens: 950, outputTokens: 70 });
    assert.ok((protectedObs?.rateLimitWaitMs ?? 0) > 0);
    assert.equal(JSON.stringify(protectedRun).includes(protectedCanary), false);

    // Tampered turnUsage fails usage grading closed even when observationDigest is recomputed
    const firstReport = reports[0];
    const firstObs = firstReport?.observations[0];
    assert.ok(firstReport && firstObs && firstObs.turnUsage);
    const { observationDigest: _oldObsDigest, ...badObsBody } = structuredClone(firstObs);
    void _oldObsDigest;
    const mutatedObs = { ...badObsBody, turnUsage: { ...firstObs.turnUsage, calls: 1 } };
    const badReport = { ...firstReport, observations: [{ ...mutatedObs, observationDigest: digest(mutatedObs) }] };
    const tamperedGrade = await gradeQuestionEvaluation({
      caseDefinition: targetCase,
      profile,
      report: badReport,
      evaluatorPorts: {},
      control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30_000 },
    });
    assert.ok(tamperedGrade.ok);
    assert.equal(tamperedGrade.grade.dimensions.usage.disposition, 'fail');

    // compareQuestionEvaluations accepts 2 live repetitions + mixes controlled-fixture? No, selection binds heldOutBinding
    const firstBehaviorCase = QUESTION_EVALUATION_CASES[0];
    assert.ok(firstBehaviorCase);
    const selBody = {
      experimentId: 'live-exp',
      tier: 'live' as const,
      bindings,
      heldOutBinding,
      cases: [targetCase, firstBehaviorCase],
      profiles: [profile],
      repetitions: [1, 2],
    };
    const selection = { ...selBody, selectionDigest: digest(selBody) };
    const cmp = await compareQuestionEvaluations({ selection, reports, grades });
    assert.ok(cmp.ok, JSON.stringify(cmp));
    const heldOutRow1 = cmp.comparison.rows.find(r => r.caseId === targetCase.publicCase.caseId && r.repetition === 1);
    assert.ok(heldOutRow1);
    assert.equal(heldOutRow1.disposition, 'pass');
    assert.equal(heldOutRow1.usage.status, 'complete');
    assert.equal(heldOutRow1.usage.inputTokens, 950);
    assert.equal(heldOutRow1.usage.outputTokens, 70);
    assert.ok((heldOutRow1.rateLimitWaitMs ?? 0) > profile.profile.runtime.maxElapsedMsTask);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(indexRoot, { recursive: true, force: true });
    await rm(offRoot, { recursive: true, force: true });
    await rm(artifactRoot, { recursive: true, force: true });
  }
});
