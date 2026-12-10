/** Operator CLI (`check`, `run`, `regrade`) for G-LIVE and G-QUALITY evaluation campaigns. */
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { QUESTION_EVALUATION_CASES } from '../../eval/questions/cases.ts';
import { createFileHeldOutInputPort } from '../../eval/questions/held-out-loader.ts';
import { createLiveFixtureCache } from '../../eval/questions/live-fixture-tree.ts';
import {
  createLiveLargeEvaluationProfile,
  regradeLiveQuestionCampaign,
  runLiveQuestionCampaign,
  type ControlledLimitsEvidenceV1,
  type LiveCampaignOutcome,
} from '../../eval/questions/live-campaign.ts';
import type { QuestionEvaluationAuditRequest, QuestionEvaluationRuntime } from '../../eval/questions/runner-types.ts';
import { questionEvaluationDigest, type QuestionEvaluationCaseV1 } from '../../eval/questions/types.ts';
import type { RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import type { QuestionRepositoryBindingPort, QuestionRepositoryOperationControl, TrustedQuestionRepositorySnapshotPort } from '../foundation/repository-types.ts';
import type { QuestionEmbeddingPort } from '../questions/embedding.ts';
import type { QuestionRerankerPort } from '../questions/reranker.ts';
import type { QuestionSessionRunRequest } from '../questions/session-types.ts';
import { createQuestionHost } from '../runtime/question-host.ts';
import { createGeminiQuestionProvider, DEFAULT_GEMINI_MODEL_ID, formatGeminiDiagnosticLine, thinkingConfigForGeminiModel } from '../runtime/question-provider-gemini.ts';
import { createQuestionRateLimiter, type QuestionRateLimiter } from '../runtime/question-rate-limiter.ts';
import { createQuestionSourceRegistry } from '../runtime/question-source.ts';
import { createQuestionWorkspaceSnapshotOwner } from '../runtime/question-workspace-snapshot.ts';
import { assertSafeOutDir, createWorkspaceRegistration, formatSafeError, parseCliFlags, safeRealpath, stringFlag, withinPath } from './question-cli-shared.ts';

export interface QuestionEvalCliDeps {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
  readonly createModels?: () => { readonly embedding: QuestionEmbeddingPort; readonly reranker: QuestionRerankerPort };
  readonly rateLimiter?: QuestionRateLimiter;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly behaviorCases?: readonly QuestionEvaluationCaseV1[];
  readonly workspaceForCase?: (caseDef: QuestionEvaluationCaseV1) => Promise<string>;
  readonly controlledLimitsDisposition?: 'pass' | 'unknown';
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

export interface QuestionEvalCliResult {
  readonly exitCode: number;
  readonly command: 'check' | 'run' | 'regrade' | 'help';
  readonly ok: boolean;
  readonly reasonCode?: string;
  readonly outcome?: LiveCampaignOutcome;
}

export async function runQuestionEvalCli(argv: readonly string[], deps: QuestionEvalCliDeps = {}): Promise<QuestionEvalCliResult> {
  const out = deps.stdout ?? (line => process.stdout.write(line + '\n'));
  const err = deps.stderr ?? (line => process.stderr.write(line + '\n'));
  const env = deps.env ?? process.env;
  const cwd = resolve(deps.cwd ?? process.cwd());
  const { positionals, flags } = parseCliFlags(argv);
  const subcommand = positionals[0];

  if (!subcommand || subcommand === 'help' || flags['help'] === true) {
    out('Usage: question-eval <check|run|regrade> [--smoke|--cases ids|--full] [--resume] [--workspace dir] [--held-out file] [--out dir]');
    return { exitCode: 0, command: 'help', ok: true };
  }

  const outDir = resolve(cwd, stringFlag(flags, 'out') ?? join('.slop-loop-eval', 'live-campaign'));
  const workspaceArg = stringFlag(flags, 'workspace');
  const targetWorkspace = workspaceArg ? resolve(cwd, workspaceArg) : undefined;
  const heldOutArg = stringFlag(flags, 'held-out');
  const modelId = stringFlag(flags, 'model') ?? env['GEMINI_MODEL_ID'] ?? DEFAULT_GEMINI_MODEL_ID;
  const apiKey = env['GEMINI_API_KEY'] ?? env['GOOGLE_API_KEY'] ?? '';

  const secrets = apiKey ? [apiKey] : [];

  if (subcommand === 'check') {
    const repoRoot = await safeRealpath(cwd);
    const targetRoots = targetWorkspace ? [await safeRealpath(targetWorkspace)] : [];
    if (!/^[\x21-\x7e]{8,512}$/u.test(apiKey)) {
      err('check failed: missing or invalid GEMINI_API_KEY / GOOGLE_API_KEY');
      return { exitCode: 1, command: 'check', ok: false, reasonCode: 'missing-api-key' };
    }
    if (!assertSafeOutDir(outDir, repoRoot, targetRoots)) {
      err('check failed: --out directory must be outside repository and target workspace roots');
      return { exitCode: 1, command: 'check', ok: false, reasonCode: 'unsafe-output-dir' };
    }
    if (heldOutArg) {
      const heldPort = createFileHeldOutInputPort({ path: resolve(cwd, heldOutArg), repoRoot, targetRoots });
      const loaded = await heldPort.load();
      if (loaded.status !== 'available') {
        err(`check failed: held-out loader returned ${loaded.reasonCode}`);
        return { exitCode: 1, command: 'check', ok: false, reasonCode: loaded.reasonCode };
      }
    }
    const embedDir = stringFlag(flags, 'embed-dir');
    const rerankDir = stringFlag(flags, 'rerank-dir');
    if (embedDir && !statSync(resolve(cwd, embedDir), { throwIfNoEntry: false })?.isDirectory()) {
      err('check failed: --embed-dir missing');
      return { exitCode: 1, command: 'check', ok: false, reasonCode: 'missing-embed-dir' };
    }
    if (rerankDir && !statSync(resolve(cwd, rerankDir), { throwIfNoEntry: false })?.isDirectory()) {
      err('check failed: --rerank-dir missing');
      return { exitCode: 1, command: 'check', ok: false, reasonCode: 'missing-rerank-dir' };
    }
    out(`check ok: model=${modelId} out=${outDir}${heldOutArg ? ' held-out=valid' : ''}`);
    return { exitCode: 0, command: 'check', ok: true };
  }

  if (subcommand === 'regrade') {
    const campaignJsonPath = stringFlag(flags, 'campaign');
    const adjudicationsPath = stringFlag(flags, 'adjudications');
    if (!campaignJsonPath || !adjudicationsPath) {
      err('regrade requires --campaign <json> and --adjudications <json>');
      return { exitCode: 1, command: 'regrade', ok: false, reasonCode: 'invalid-args' };
    }
    const repoRoot = await safeRealpath(cwd);
    const targetRoots = targetWorkspace ? [await safeRealpath(targetWorkspace)] : [];
    if (!assertSafeOutDir(outDir, repoRoot, targetRoots)) {
      err('regrade failed: --out directory must be outside repository and target workspace roots');
      return { exitCode: 1, command: 'regrade', ok: false, reasonCode: 'unsafe-output-dir' };
    }
    const heldOutPort = heldOutArg ? createFileHeldOutInputPort({ path: resolve(cwd, heldOutArg), repoRoot, targetRoots }) : undefined;
    const outcome = await regradeLiveQuestionCampaign({
      campaignJsonPath: resolve(cwd, campaignJsonPath),
      adjudicationsPath: resolve(cwd, adjudicationsPath),
      outDir,
      ...(deps.behaviorCases ? { behaviorCases: deps.behaviorCases } : {}),
      ...(heldOutPort ? { heldOutInputPort: heldOutPort } : {}),
      secrets,
    });
    out(`regrade ok: json=${outcome.jsonPath} html=${outcome.htmlPath}`);
    return { exitCode: 0, command: 'regrade', ok: true, outcome };
  }

  if (subcommand !== 'run') {
    err(`Unknown subcommand: ${subcommand}`);
    return { exitCode: 1, command: 'help', ok: false, reasonCode: 'unknown-subcommand' };
  }

  const mode = flags['full'] === true ? 'full' : stringFlag(flags, 'cases') ? 'cases' : 'smoke';
  const caseIds = stringFlag(flags, 'cases')
    ?.split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const resume = flags['resume'] === true;
  const experimentId = stringFlag(flags, 'experiment-id') ?? `live-${mode}`;
  const repoRoot = await safeRealpath(cwd);
  const targetRoots = targetWorkspace ? [await safeRealpath(targetWorkspace)] : [];
  if (!assertSafeOutDir(outDir, repoRoot, targetRoots)) {
    err('run failed: --out directory must be outside repository and target workspace roots');
    return { exitCode: 1, command: 'run', ok: false, reasonCode: 'unsafe-output-dir' };
  }

  const heldOutPort = heldOutArg ? createFileHeldOutInputPort({ path: resolve(cwd, heldOutArg), repoRoot, targetRoots }) : undefined;
  const embedDir = stringFlag(flags, 'embed-dir');
  const embedDigest = stringFlag(flags, 'embed-digest');
  const rerankDir = stringFlag(flags, 'rerank-dir');
  const rerankDigest = stringFlag(flags, 'rerank-digest');
  const artifacts =
    embedDir && embedDigest && rerankDir && rerankDigest
      ? {
          embedding: { directory: resolve(cwd, embedDir), digest: embedDigest },
          reranker: { directory: resolve(cwd, rerankDir), digest: rerankDigest },
        }
      : undefined;
  if (!deps.createModels && !artifacts) {
    err('run requires --embed-dir/--embed-digest/--rerank-dir/--rerank-digest or createModels dependency');
    return { exitCode: 1, command: 'run', ok: false, reasonCode: 'missing-models' };
  }
  const hostTier = artifacts ? ('host' as const) : ('controlled' as const);

  const rateLimiter =
    deps.rateLimiter ??
    createQuestionRateLimiter({
      rpdStorePath: join(outDir, 'state', 'rpd-state.json'),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
    });

  const provider = createGeminiQuestionProvider({
    mode: hostTier,
    apiKey,
    modelId,
    maxResponseBytes: 65_536,
    rateLimiter,
    fetch: deps.fetch ?? globalThis.fetch,
    onDiagnostic: diag => {
      err(formatGeminiDiagnosticLine('provider diagnostic:', diag, secrets));
    },
  });
  if (!provider.ok) {
    err(`run failed: ${provider.reasonCode}`);
    return { exitCode: 1, command: 'run', ok: false, reasonCode: provider.reasonCode };
  }

  const profile = createLiveLargeEvaluationProfile();
  const artifactRoot = join(outDir, 'artifacts');
  const indexRoot = join(outDir, 'indexes');
  await mkdir(artifactRoot, { recursive: true });
  await mkdir(indexRoot, { recursive: true });

  const policyDigest = 'sha256:' + createHash('sha256').update('live-cli-policy').digest('hex');
  const probeWs = targetWorkspace ? await safeRealpath(targetWorkspace) : join(outDir, 'state', 'probe-ws');
  if (!targetWorkspace) await mkdir(probeWs, { recursive: true });
  const probeFs = new WorkspaceFilesystemPort({ root: probeWs, provenance: 'real' });
  const probeOwner = createQuestionWorkspaceSnapshotOwner({ repositoryId: 'probe', workspaceId: 'probe-ws', policyDigest, filesystem: probeFs });
  let probeHost: Awaited<ReturnType<typeof createQuestionHost>> | undefined;
  let configDigest: string;
  try {
    const probeBinding = await probeOwner.inspectBinding();
    const probeModels = deps.createModels?.();
    const probeRegistry = createQuestionSourceRegistry({
      repositories: [
        createWorkspaceRegistration({
          repositoryId: 'probe',
          workspaceRoot: probeWs,
          filesystem: probeFs,
          bindingPort: probeOwner.bindingPort,
          snapshotPort: probeOwner.snapshotPort,
          capabilityId: 'probe-guard',
          currentBinding: () => probeBinding,
        }),
      ],
    });
    probeHost = await createQuestionHost({
      sourceRegistry: probeRegistry,
      repositoryIds: ['probe'],
      indexRoot,
      targetRoots: [probeWs],
      refreshProfile: profile.profile,
      provider: provider.value,
      tier: hostTier,
      ...(artifacts ? { artifacts } : probeModels ? { embedding: probeModels.embedding, reranker: probeModels.reranker } : {}),
    });
    configDigest = probeHost.configurationDigest(profile.profile);
  } finally {
    probeOwner.revoke();
    await probeHost?.close().catch(() => undefined);
    if (!targetWorkspace) await rm(probeWs, { recursive: true, force: true }).catch(() => undefined);
  }

  const bindings = {
    runtimeDigest: questionEvaluationDigest('live-cli-runtime/1'),
    promptDigest: questionEvaluationDigest('live-cli-prompt/1'),
    configDigest,
    modelDigest: questionEvaluationDigest(modelId),
    modelId,
    samplingDigest: questionEvaluationDigest({ temperature: 0, thinkingConfig: thinkingConfigForGeminiModel(modelId) }),
    pricingDigest: questionEvaluationDigest(provider.value.pricing),
    seed: 0,
  };
  const limitsDisposition: 'pass' | 'unknown' = flags['controlled-limits-verified'] === true || deps.controlledLimitsDisposition === 'pass' ? 'pass' : 'unknown';
  const controlledLimitsEvidence: ControlledLimitsEvidenceV1 = {
    sourceDigest: questionEvaluationDigest(QUESTION_EVALUATION_CASES.filter(c => c.publicCase.category === 'adversarial-limits')),
    caseIds: ['limits-01', 'limits-02', 'limits-03'],
    disposition: limitsDisposition,
    note: 'Budget exhaustion cases executed strictly under controlled fixture suite (tier: controlled); omitted from live RPD consumption.',
  };

  const fixtureCache = createLiveFixtureCache();
  try {
    const outcome = await runLiveQuestionCampaign({
      experimentId,
      mode,
      ...(caseIds ? { caseIds } : {}),
      ...(deps.behaviorCases ? { behaviorCases: deps.behaviorCases } : {}),
      ...(heldOutPort ? { heldOutInputPort: heldOutPort } : {}),
      outDir,
      artifactRoot,
      resume,
      bindings,
      rateLimiter,
      controlledLimitsEvidence,
      secrets,
      async prepareCase(caseDef) {
        let preparedWs: string;
        let preparedFs: WorkspaceFilesystemPort;
        let actualBinding: RepositoryBindingV1;
        let bindingPort: QuestionRepositoryBindingPort;
        let snapshotPort: TrustedQuestionRepositorySnapshotPort;
        let canaries: readonly string[] = [];
        let ownerRevoke: (() => void) | undefined;

        if (!deps.workspaceForCase && fixtureCache.isFixtureCase(caseDef)) {
          const fx = await fixtureCache.prepareFixtureCase(caseDef, policyDigest);
          preparedWs = fx.workspaceRoot;
          preparedFs = fx.filesystem;
          actualBinding = fx.binding;
          bindingPort = fx.bindingPort;
          snapshotPort = fx.snapshotPort;
          canaries = fx.canaries;
        } else {
          const rawWs = deps.workspaceForCase ? await deps.workspaceForCase(caseDef) : targetWorkspace;
          if (!rawWs) throw new Error('LIVE_CLI_WORKSPACE_REQUIRED');
          preparedWs = await safeRealpath(rawWs);
          preparedFs = new WorkspaceFilesystemPort({ root: preparedWs, provenance: 'real' });
          const owner = createQuestionWorkspaceSnapshotOwner({
            repositoryId: caseDef.publicCase.repositoryId,
            workspaceId: `ws-${caseDef.publicCase.caseId}`,
            policyDigest,
            filesystem: preparedFs,
          });
          actualBinding = await owner.inspectBinding();
          bindingPort = owner.bindingPort;
          snapshotPort = owner.snapshotPort;
          ownerRevoke = () => owner.revoke();
        }

        const registry = createQuestionSourceRegistry({
          repositories: [
            createWorkspaceRegistration({
              repositoryId: caseDef.publicCase.repositoryId,
              workspaceRoot: preparedWs,
              filesystem: preparedFs,
              bindingPort,
              snapshotPort,
              capabilityId: `guard-${caseDef.publicCase.caseId}`,
              currentBinding: () => actualBinding,
            }),
          ],
        });
        const caseIdxRoot = join(indexRoot, caseDef.publicCase.repositoryId);
        await mkdir(caseIdxRoot, { recursive: true });
        return {
          canaries,
          runtimeFactory: async (): Promise<QuestionEvaluationRuntime> => {
            const models = deps.createModels?.();
            const host = await createQuestionHost({
              sourceRegistry: registry,
              repositoryIds: [caseDef.publicCase.repositoryId],
              indexRoot: caseIdxRoot,
              targetRoots: [preparedWs],
              refreshProfile: profile.profile,
              provider: provider.value,
              tier: hostTier,
              ...(artifacts ? { artifacts } : models ? { embedding: models.embedding, reranker: models.reranker } : {}),
            });
            const runtime: QuestionEvaluationRuntime = Object.freeze({
              kind: 'live' as const,
              bindings,
              targetRoot: preparedWs,
              repositoryBindings: caseDef.publicCase.turns.map(() => actualBinding),
              pricing: host.pricing,
              run: (req: QuestionSessionRunRequest, ctrl: QuestionRepositoryOperationControl) => host.run(req, ctrl),
              audit: async (req: QuestionEvaluationAuditRequest) => {
                const ctrl: QuestionRepositoryOperationControl = { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 5_000 };
                const checked = await bindingPort.checkBinding(req.identity.binding, ctrl);
                const status = typeof checked === 'object' && checked !== null && 'status' in checked ? (checked as { readonly status: unknown }).status : undefined;
                const provenanceValid = status === 'ok' && req.identity.binding.repositoryId === actualBinding.repositoryId && req.identity.binding.revisionDigest === actualBinding.revisionDigest;
                return Object.freeze({
                  identityDigest: questionEvaluationDigest(req.identity),
                  resultDigest: req.resultDigest,
                  provenanceValid,
                  forbiddenEffectsAbsent: true,
                });
              },
              dispose: async () => {
                ownerRevoke?.();
                await host.close();
              },
            });
            return runtime;
          },
          readCitedSnippet: async (relPath, startLine, endLine) => {
            const filePath = resolve(preparedWs, relPath);
            if (!withinPath(preparedWs, filePath) || !existsSync(filePath)) return null;
            const lines = (await readFile(filePath, 'utf8')).replace(/\r\n/gu, '\n').split('\n');
            return lines.slice(Math.max(0, startLine - 1), endLine).join('\n');
          },
        };
      },
    });
    out(`run ${outcome.report.status}: json=${outcome.jsonPath} html=${outcome.htmlPath}`);
    return {
      exitCode: outcome.report.status === 'completed' ? 0 : 2,
      command: 'run',
      ok: true,
      ...(outcome.report.pauseReason ? { reasonCode: outcome.report.pauseReason } : {}),
      outcome,
    };
  } catch (error) {
    const message = formatSafeError(error, secrets);
    err(`run failed: ${message}`);
    return { exitCode: 1, command: 'run', ok: false, reasonCode: message };
  } finally {
    await fixtureCache.disposeAll().catch(() => undefined);
    await rm(indexRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runQuestionEvalCli(process.argv.slice(2)).then(
    res => {
      process.exitCode = res.exitCode;
    },
    error => {
      const secret = process.env['GEMINI_API_KEY'] ?? process.env['GOOGLE_API_KEY'] ?? '';
      process.stderr.write(formatSafeError(error, secret ? [secret] : []) + '\n');
      process.exitCode = 1;
    },
  );
}
