/** Interactive and single-turn terminal Q&A CLI (T040) over snapshot owner, Mục 5 index, Gemini provider, and UC-04 service. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import type { QuestionResultV1, RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { createQuestionStore } from '../persistence/adapters/question-store.ts';
import { QUESTION_DEFAULT_PROFILE_ID, QUESTION_PRODUCT_PROFILES } from '../questions/config.ts';
import type { QuestionEmbeddingPort } from '../questions/embedding.ts';
import type { QuestionInvestigationRun, QuestionInvestigationTurnUsageV1 } from '../questions/graph-types.ts';
import type { QuestionRerankerPort } from '../questions/reranker.ts';
import { createQuestionHost, type QuestionHostOptions } from '../runtime/question-host.ts';
import { createGeminiQuestionProvider, DEFAULT_GEMINI_MODEL_ID, formatGeminiDiagnosticLine, type GeminiProviderDiagnosticV1 } from '../runtime/question-provider-gemini.ts';
import { createQuestionRateLimiter, type QuestionRateLimiter } from '../runtime/question-rate-limiter.ts';
import { createQuestionService } from '../runtime/question-service.ts';
import { createQuestionSourceRegistry } from '../runtime/question-source.ts';
import { createQuestionWorkspaceSnapshotOwner } from '../runtime/question-workspace-snapshot.ts';
import { createWorkspaceRegistration, formatSafeError, parseCliFlags, sanitizeCliText, stringFlag } from './question-cli-shared.ts';

export interface QuestionAskCliDeps {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
  readonly createModels?: () => { readonly embedding: QuestionEmbeddingPort; readonly reranker: QuestionRerankerPort };
  readonly artifacts?: QuestionHostOptions['artifacts'];
  readonly rateLimiter?: QuestionRateLimiter;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly stdinLines?: Iterable<string> | AsyncIterable<string>;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

export interface QuestionAskCliResult {
  readonly exitCode: number;
  readonly ok: boolean;
  readonly reasonCode?: string;
  readonly sessionId?: string;
}

interface TelemetryCapture {
  latencyMs: number;
  rateLimitWaitMs: number;
  turnUsage: QuestionInvestigationTurnUsageV1 | undefined;
}

function formatTurnResponse(
  result: QuestionResultV1 | null,
  telemetry: TelemetryCapture,
  budget: Readonly<{ consumed?: Record<string, unknown>; remainingElapsedMs?: number }> | null,
  secrets: readonly string[],
  diagnostic?: GeminiProviderDiagnosticV1,
): string[] {
  const lines: string[] = [];
  if (!result) {
    lines.push('Outcome: unavailable (no terminal result recorded)');
    return lines;
  }
  lines.push(`Outcome: ${result.kind}`);
  if (result.kind === 'answered' || result.kind === 'insufficient-evidence') {
    if (result.kind === 'insufficient-evidence') lines.push(`Explanation: ${sanitizeCliText(result.explanation, secrets)}`);
    for (const claim of result.claims) lines.push(`  [${claim.claimId}] ${claim.kind === 'inference' ? 'Inference: ' : ''}${sanitizeCliText(claim.text, secrets)}`);
    if (result.citations.length > 0) {
      lines.push('Citations:');
      for (const c of result.citations) lines.push(`  - ${c.path}:${c.range.startLine}-${c.range.endLine} (${c.evidenceId})`);
    }
    for (const lim of result.limitations) lines.push(`Limitation: ${sanitizeCliText(lim, secrets)}`);
  } else if (result.kind === 'awaiting-clarification') {
    lines.push(`Clarification (${result.clarification.clarificationId}): ${sanitizeCliText(result.clarification.question, secrets)}`);
    lines.push(`  Reason: ${sanitizeCliText(result.clarification.explanation, secrets)}`);
  } else if (result.kind === 'not-found') {
    lines.push(`Not Found Receipt: ${result.receipt.normalizedQueryDigest}`);
  } else {
    lines.push(`Reason Code: ${result.reasonCode}`);
  }
  if (result.kind !== 'answered' && diagnostic) {
    lines.push(sanitizeCliText(formatGeminiDiagnosticLine('Provider Diagnostic:', diagnostic, secrets), secrets));
  }
  const tu = telemetry.turnUsage;
  const usageStr = tu
    ? `calls=${tu.calls} inputTokens=${tu.inputTokens} outputTokens=${tu.outputTokens}`
    : result.usage.status === 'complete'
      ? `inputTokens=${result.usage.inputTokens} outputTokens=${result.usage.outputTokens}`
      : `status=${result.usage.status}`;
  lines.push(`Metrics: latencyMs=${telemetry.latencyMs} rateLimitWaitMs=${telemetry.rateLimitWaitMs} usage=[${usageStr}]`);
  if (budget) {
    const c = budget.consumed ?? {};
    const largeProfile = QUESTION_PRODUCT_PROFILES[QUESTION_DEFAULT_PROFILE_ID];
    if (largeProfile) {
      const large = largeProfile.runtime;
      const remModelCalls = large.maxModelCalls - (typeof c['modelCalls'] === 'number' ? c['modelCalls'] : 0);
      const remTokens = large.maxBillableTokensTask - (typeof c['billableTokens'] === 'number' ? c['billableTokens'] : 0);
      const remElapsed = typeof budget.remainingElapsedMs === 'number' ? budget.remainingElapsedMs : large.maxElapsedMsTask - (typeof c['elapsedMs'] === 'number' ? c['elapsedMs'] : 0);
      lines.push(`Remaining Budget: modelCalls=${remModelCalls} billableTokens=${remTokens} elapsedMs=${remElapsed}`);
    }
  }
  return lines;
}

export async function runQuestionAskCli(argv: readonly string[], deps: QuestionAskCliDeps = {}): Promise<QuestionAskCliResult> {
  const out = deps.stdout ?? (line => process.stdout.write(line + '\n'));
  const err = deps.stderr ?? (line => process.stderr.write(line + '\n'));
  const env = deps.env ?? process.env;
  const cwd = resolve(deps.cwd ?? process.cwd());
  const { flags, positionals } = parseCliFlags(argv);
  const positionalQuestion = positionals.length > 0 ? positionals.join(' ') : undefined;

  if (flags['help'] === true) {
    out('Usage: question-ask --workspace <dir> [--question "..."] [--state-dir <dir>] [--model <id>]');
    return { exitCode: 0, ok: true };
  }

  const wsArg = stringFlag(flags, 'workspace');
  if (!wsArg) {
    err('question-ask requires --workspace <dir>');
    return { exitCode: 1, ok: false, reasonCode: 'missing-workspace' };
  }
  const workspace = await realpath(resolve(cwd, wsArg));
  const apiKey = env['GEMINI_API_KEY'] ?? env['GOOGLE_API_KEY'] ?? '';
  const modelId = stringFlag(flags, 'model') ?? env['GEMINI_MODEL_ID'] ?? DEFAULT_GEMINI_MODEL_ID;
  const secrets = apiKey ? [apiKey] : [];

  const embedDir = stringFlag(flags, 'embed-dir');
  const embedDigest = stringFlag(flags, 'embed-digest');
  const rerankDir = stringFlag(flags, 'rerank-dir');
  const rerankDigest = stringFlag(flags, 'rerank-digest');
  const artifacts =
    deps.artifacts ??
    (embedDir && embedDigest && rerankDir && rerankDigest
      ? {
          embedding: { directory: resolve(cwd, embedDir), digest: embedDigest },
          reranker: { directory: resolve(cwd, rerankDir), digest: rerankDigest },
        }
      : undefined);

  if (!deps.createModels && !artifacts) {
    err('question-ask requires --embed-dir/--embed-digest/--rerank-dir/--rerank-digest or createModels dependency');
    return { exitCode: 1, ok: false, reasonCode: 'missing-models' };
  }

  const stateRootArg = stringFlag(flags, 'state-dir');
  const ownedTempState = !stateRootArg;
  const stateDir = stateRootArg ? resolve(cwd, stateRootArg) : join(cwd, `.slop-loop-ask-${randomUUID()}`);
  const storeRoot = join(stateDir, 'store');
  const indexRoot = join(stateDir, 'index');
  await mkdir(stateDir, { recursive: true });
  await mkdir(indexRoot, { recursive: true });

  let baseHostClose: (() => Promise<unknown>) | undefined;
  let serviceClose: (() => Promise<unknown>) | undefined;
  let ownerRevoke: (() => void) | undefined;
  let rl: ReturnType<typeof createInterface> | undefined;
  try {
    const rateLimiter =
      deps.rateLimiter ??
      createQuestionRateLimiter({
        rpdStorePath: join(stateDir, 'rpd-state.json'),
        ...(deps.now ? { now: deps.now } : {}),
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
      });

    let lastDiagnostic: GeminiProviderDiagnosticV1 | undefined;
    const hostTier = artifacts ? ('host' as const) : ('controlled' as const);
    const provider = createGeminiQuestionProvider({
      mode: hostTier,
      apiKey,
      modelId,
      maxResponseBytes: 65_536,
      rateLimiter,
      fetch: deps.fetch ?? globalThis.fetch,
      onDiagnostic: diag => {
        lastDiagnostic = diag;
      },
    });
    if (!provider.ok) {
      err(`question-ask failed: ${provider.reasonCode}`);
      return { exitCode: 1, ok: false, reasonCode: provider.reasonCode };
    }

    const profile = QUESTION_PRODUCT_PROFILES[QUESTION_DEFAULT_PROFILE_ID];
    if (!profile) {
      err('question-ask missing default profile');
      return { exitCode: 1, ok: false, reasonCode: 'missing-profile' };
    }
    const repositoryId = stringFlag(flags, 'repo-id') ?? 'workspace';
    const policyDigest = 'sha256:' + createHash('sha256').update('question-ask-cli-policy').digest('hex');
    const fsPort = new WorkspaceFilesystemPort({ root: workspace, provenance: 'real' });
    const owner = createQuestionWorkspaceSnapshotOwner({ repositoryId, workspaceId: 'cli-workspace', policyDigest, filesystem: fsPort });
    ownerRevoke = () => owner.revoke();
    let currentBinding: RepositoryBindingV1 = await owner.inspectBinding();

    const makeRegistration = () =>
      createWorkspaceRegistration({
        repositoryId,
        workspaceRoot: workspace,
        filesystem: fsPort,
        bindingPort: owner.bindingPort,
        snapshotPort: owner.snapshotPort,
        capabilityId: 'cli-guard',
        currentBinding: () => currentBinding,
      });

    const registry = createQuestionSourceRegistry({ repositories: [makeRegistration()] });
    const models = deps.createModels?.();
    if (!artifacts && !models) {
      err('question-ask missing models');
      return { exitCode: 1, ok: false, reasonCode: 'missing-models' };
    }
    const baseHost = await createQuestionHost({
      sourceRegistry: registry,
      repositoryIds: [repositoryId],
      indexRoot,
      targetRoots: [workspace],
      refreshProfile: profile,
      provider: provider.value,
      tier: hostTier,
      ...(artifacts ? { artifacts } : models ? { embedding: models.embedding, reranker: models.reranker } : {}),
    });
    baseHostClose = () => baseHost.close();

    const lastTelemetry: TelemetryCapture = { latencyMs: 0, rateLimitWaitMs: 0, turnUsage: undefined };
    const instrumentedHost = {
      ...baseHost,
      async run(request: Parameters<typeof baseHost.run>[0], control: Parameters<typeof baseHost.run>[1]): Promise<QuestionInvestigationRun> {
        const start = Date.now();
        const res = await baseHost.run(request, control);
        lastTelemetry.latencyMs = Math.max(0, Date.now() - start);
        lastTelemetry.rateLimitWaitMs = res.rateLimitWaitMs ?? 0;
        lastTelemetry.turnUsage = res.turnUsage;
        return res;
      },
    };

    const store = await createQuestionStore({
      root: storeRoot,
      targetRoots: [workspace],
      quotas: { maxRecords: 100, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 },
    });
    const service = createQuestionService({
      store,
      host: instrumentedHost,
      maxOperationsPerSession: 50,
      maxTasksPerSession: 10,
      maxOperationMs: 900_000,
    });
    serviceClose = () => service.close();

    const created = await service.command({ kind: 'create-session', idempotencyKey: `create-${randomUUID()}`, input: {} });
    if (!created.ok) {
      err(`Failed to create session: ${created.reasonCode}`);
      return { exitCode: 1, ok: false, reasonCode: created.reasonCode };
    }
    const sessionId = (created.value as { readonly sessionId: string }).sessionId;

    let sessionVersion = 1;
    let activeTaskId: string | null = null;
    let activeTurnId: string | null = null;
    let pendingClarificationId: string | undefined;
    let pendingRebind = false;

    const refreshSessionState = async () => {
      const snap = await service.session(sessionId);
      if (!snap.ok) return null;
      const v = snap.value as {
        readonly sessionVersion: number;
        readonly taskId: string | null;
        readonly turnId: string | null;
        readonly budget: Readonly<{ consumed?: Record<string, unknown>; remainingElapsedMs?: number }> | null;
      };
      sessionVersion = v.sessionVersion;
      activeTaskId = v.taskId;
      activeTurnId = v.turnId;
      return v;
    };

    const runTurn = async (questionText: string): Promise<boolean> => {
      lastDiagnostic = undefined;
      lastTelemetry.latencyMs = 0;
      lastTelemetry.rateLimitWaitMs = 0;
      lastTelemetry.turnUsage = undefined;
      await refreshSessionState();
      const cmdKind = !activeTaskId ? 'start-task' : pendingRebind ? 'rebind' : 'continue-task';
      const cmdRes = await service.command({
        kind: cmdKind,
        idempotencyKey: `turn-${randomUUID()}`,
        sessionId,
        ...(activeTaskId ? { taskId: activeTaskId } : {}),
        input:
          cmdKind === 'start-task'
            ? { expectedSessionVersion: sessionVersion, repositoryId, profileId: QUESTION_DEFAULT_PROFILE_ID, question: questionText, constraints: [] }
            : {
                expectedSessionVersion: sessionVersion,
                expectedTurnId: activeTurnId,
                ...(pendingClarificationId ? { clarificationId: pendingClarificationId } : {}),
                question: questionText,
              },
      });
      if (!cmdRes.ok) {
        err(`Command refused (${cmdKind}): ${cmdRes.reasonCode}`);
        return false;
      }
      pendingRebind = false;
      await service.drain();
      const s = await refreshSessionState();
      if (!activeTaskId) return false;
      const tRes = await service.task(sessionId, activeTaskId, { limit: 20 });
      if (!tRes.ok) {
        err(`Task read failed: ${tRes.reasonCode}`);
        return false;
      }
      const taskVal = tRes.value as { readonly result: QuestionResultV1 | null };
      pendingClarificationId = taskVal.result?.kind === 'awaiting-clarification' ? taskVal.result.clarification.clarificationId : undefined;
      for (const line of formatTurnResponse(taskVal.result, lastTelemetry, s?.budget ?? null, secrets, lastDiagnostic)) out(line);
      return true;
    };

    const singleQuestion = stringFlag(flags, 'question') ?? positionalQuestion;
    if (singleQuestion) {
      const ok = await runTurn(singleQuestion);
      return { exitCode: ok ? 0 : 1, ok, sessionId };
    }

    let linesToRead: Iterable<string> | AsyncIterable<string>;
    if (deps.stdinLines) {
      linesToRead = deps.stdinLines;
    } else {
      rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
      rl.on('SIGINT', () => {
        rl?.close();
      });
      linesToRead = rl;
    }

    for await (const rawLine of linesToRead) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line === '/quit' || line === '/exit') break;
      if (line === '/status') {
        const s = await refreshSessionState();
        out(`Session=${sessionId} task=${activeTaskId ?? 'none'} turn=${activeTurnId ?? 'none'} binding=${currentBinding.revisionDigest}`);
        if (s?.budget) out(`Budget: consumed=${JSON.stringify(s.budget.consumed)}`);
        continue;
      }
      if (line === '/compact') {
        await refreshSessionState();
        const c = await service.command({ kind: 'compact', idempotencyKey: `cmp-${randomUUID()}`, sessionId, input: { expectedSessionVersion: sessionVersion } });
        out(c.ok ? 'Session compacted.' : `Compact refused: ${c.reasonCode}`);
        continue;
      }
      if (line === '/rebind' || line.startsWith('/rebind ')) {
        try {
          currentBinding = await owner.inspectBinding();
          registry.replace(makeRegistration());
          pendingRebind = true;
          out(`Rebound workspace snapshot: ${currentBinding.revisionDigest}`);
          const remainder = line.slice('/rebind'.length).trim();
          if (remainder) await runTurn(remainder);
        } catch (error) {
          err(`Rebind failed: ${formatSafeError(error, secrets)}`);
        }
        continue;
      }
      await runTurn(line);
    }

    return { exitCode: 0, ok: true, sessionId };
  } finally {
    if (rl) {
      rl.close();
      process.stdin.pause();
      process.stdin.unref();
    }
    ownerRevoke?.();
    await serviceClose?.().catch(() => undefined);
    await baseHostClose?.().catch(() => undefined);
    if (ownedTempState) await rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runQuestionAskCli(process.argv.slice(2)).then(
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
