/**
 * Local UC-06 (Real Reviewer Agent) & UC-04 (Durable Store & Recovery) API handlers
 * for the Coding Agent Studio UI (`workspace-ui`).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { computeCanonicalSha256, type BugTask, type ProviderRequest, type ProviderUsage, type SourceEvidence, type TaskState } from '../contracts/foundation/uc03.ts';
import type { ReviewAuthorityV1, ReviewBindingV1, ReviewObservationV1, ReviewProfileV1 } from '../contracts/review.ts';
import { DEEPSEEK_REVIEW_PROMPT } from '../foundation/deepseek-review-profile.ts';
import { createDeepSeekTransport } from '../foundation/deepseek-transport.ts';
import { parseUnifiedDiff } from '../foundation/reviewer-diff.ts';
import { createDurableReviewEvidenceStore } from '../persistence/adapters/review-evidence-store.ts';
import { inspectTaskStatus, type TaskStatusReport } from '../persistence/inspection.ts';
import { DurableStore } from '../persistence/store.ts';
import { validateReviewDiff } from '../uc06/validation.ts';
import { tryHandleWorkspaceUc04TaskApi } from './workspace-ui-uc04.ts';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_DIFF_BYTES = 128 * 1024;
const DEFAULT_OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/messages';
const DEFAULT_OPENROUTER_MODEL = 'nvidia/nemotron-3.5-lightning:free';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';
const SAFE_GIT_RANGE = /^[A-Za-z0-9._/^~:-]{1,128}$/u;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/u;

export interface WorkspaceUc06Context {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

interface StoredReviewRecord {
  readonly recordVersion: number;
  readonly observation: ReviewObservationV1;
  readonly ack: {
    readonly receiptId: string;
    readonly observationDigest: string;
    readonly storeRecordVersion: number;
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text, 'utf8'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message } });
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (val: Record<string, unknown> | null): void => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        finish({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          finish(null);
          return;
        }
        finish(parsed as Record<string, unknown>);
      } catch {
        finish(null);
      }
    });
    req.on('error', () => finish(null));
  });
}

function runGit(repoRoot: string, args: readonly string[]): string {
  try {
    return execFileSync('git', [...args], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: MAX_DIFF_BYTES * 2,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return '';
  }
}

function resolveDiffAndHead(
  repoRoot: string,
  suppliedDiff: unknown,
  gitRange: unknown,
): { readonly diff: string; readonly headRevision: string; readonly source: string } | { readonly error: string } {
  const headRevision = runGit(repoRoot, ['rev-parse', 'HEAD']).trim() || 'workspace-head';
  if (typeof suppliedDiff === 'string' && suppliedDiff.trim().length > 0) {
    return { diff: suppliedDiff, headRevision, source: 'pasted-diff' };
  }
  if (typeof gitRange === 'string' && gitRange.trim().length > 0) {
    const trimmed = gitRange.trim();
    if (!SAFE_GIT_RANGE.test(trimmed)) {
      return { error: 'Invalid git range format.' };
    }
    const ranged = runGit(repoRoot, ['diff', trimmed]);
    if (!ranged.trim()) {
      return { error: `No diff found for git range "${trimmed}".` };
    }
    return { diff: ranged, headRevision, source: `git diff ${trimmed}` };
  }
  const unstaged = runGit(repoRoot, ['diff']);
  if (unstaged.trim()) return { diff: unstaged, headRevision, source: 'git diff (working tree)' };
  const staged = runGit(repoRoot, ['diff', '--cached']);
  if (staged.trim()) return { diff: staged, headRevision, source: 'git diff --cached' };
  const lastCommit = runGit(repoRoot, ['show', 'HEAD', '--format=', '--patch']);
  if (lastCommit.trim()) return { diff: lastCommit, headRevision, source: 'git show HEAD' };
  return { error: 'No git diff found in working tree, staging area, or HEAD. Paste a unified diff to review.' };
}

function resolveProviderConfig(env: NodeJS.ProcessEnv): { readonly apiKey: string; readonly endpoint: string; readonly model: string } | null {
  const openRouterKey = env['OPENROUTER_API_KEY']?.trim();
  const deepSeekKey = env['DEEPSEEK_API_KEY']?.trim();
  const customEndpoint = env['UC06_REVIEW_ENDPOINT']?.trim();
  const customModel = env['UC06_REVIEW_MODEL']?.trim();

  if (openRouterKey) {
    return {
      apiKey: openRouterKey,
      endpoint: customEndpoint || DEFAULT_OPENROUTER_ENDPOINT,
      model: customModel || DEFAULT_OPENROUTER_MODEL,
    };
  }
  if (deepSeekKey) {
    return {
      apiKey: deepSeekKey,
      endpoint: customEndpoint || undefined,
      model: customModel || DEFAULT_DEEPSEEK_MODEL,
    } as { readonly apiKey: string; readonly endpoint: string; readonly model: string };
  }
  return null;
}

function buildReviewProfile(): ReviewProfileV1 {
  return {
    profileId: 'uc06-studio-review-v1',
    profileVersion: '1.0.0',
    promptVersion: DEEPSEEK_REVIEW_PROMPT.version,
    promptDigest: DEEPSEEK_REVIEW_PROMPT.digest,
    requiredConventionPaths: ['context/code_standard.md'],
    optionalEvidenceRefs: [],
    maxDiffBytes: MAX_DIFF_BYTES,
    maxContextBytes: 64 * 1024,
    maxEvidenceItems: 32,
    maxEvidenceBytes: 32 * 1024,
    maxFindings: 32,
    maxMessageBytes: 1024,
    maxOutputBytes: 16_384,
    maxResponseBytes: 131_072,
  };
}

function parseVerdictJson(content: string): { readonly status: 'accepted' | 'findings'; readonly findings: readonly Record<string, unknown>[] } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if ((rec['status'] !== 'accepted' && rec['status'] !== 'findings') || !Array.isArray(rec['findings'])) return null;
  return { status: rec['status'], findings: rec['findings'] as readonly Record<string, unknown>[] };
}

async function handleUc06Review(req: IncomingMessage, res: ServerResponse, ctx: WorkspaceUc06Context): Promise<void> {
  const body = await readJsonBody(req);
  if (!body) {
    sendError(res, 400, 'INVALID_JSON', 'Request body must be a valid JSON object.');
    return;
  }
  const provider = resolveProviderConfig(ctx.env ?? process.env);
  if (!provider) {
    sendError(res, 503, 'PROVIDER_KEY_MISSING', 'Set OPENROUTER_API_KEY or DEEPSEEK_API_KEY in the server environment to run the real UC-06 Reviewer Agent.');
    return;
  }
  const resolved = resolveDiffAndHead(ctx.repoRoot, body['diff'], body['gitRange']);
  if ('error' in resolved) {
    sendError(res, 400, 'NO_DIFF_AVAILABLE', resolved.error);
    return;
  }
  const diffCheck = validateReviewDiff(resolved.diff, MAX_DIFF_BYTES);
  if (!diffCheck.ok) {
    sendError(res, 400, 'INVALID_DIFF', 'Diff must be a valid non-empty unified diff within 128 KiB.');
    return;
  }

  const parsedLines = parseUnifiedDiff(resolved.diff);
  if (!parsedLines) {
    sendError(res, 400, 'INVALID_DIFF', 'Diff must be a valid unified diff.');
    return;
  }
  const changedPaths = Object.keys(parsedLines);
  const taskId = typeof body['taskId'] === 'string' && SAFE_ID.test(body['taskId']) ? body['taskId'] : `uc06-review-${Date.now()}`;
  const runId = `run-${Date.now()}`;
  const providerRequestId = `req-${Date.now()}`;
  const criteriaText = typeof body['criteria'] === 'string' && body['criteria'].trim() ? body['criteria'].trim() : 'Review for correctness, security, edge cases, and adherence to code standards.';

  const diffDigest = computeCanonicalSha256(resolved.diff);
  const headRevisionDigest = computeCanonicalSha256(resolved.headRevision);
  const profile = buildReviewProfile();
  const binding: ReviewBindingV1 = {
    taskId,
    runId,
    repositoryId: 'slop-loop',
    workspaceId: 'local-workspace',
    baseRevisionDigest: headRevisionDigest,
    headRevisionDigest,
    diffDigest,
    criteriaDigest: computeCanonicalSha256(criteriaText),
    checkSetDigest: computeCanonicalSha256([]),
    verificationDigest: computeCanonicalSha256([]),
    conventionsDigest: computeCanonicalSha256(profile.requiredConventionPaths),
    evidenceDigest: computeCanonicalSha256(parsedLines),
    profileDigest: computeCanonicalSha256(profile),
  };
  const authority: ReviewAuthorityV1 = {
    taskStateVersion: 1,
    controlVersion: 1,
    epoch: 1,
    decisionAuthorityGeneration: 1,
    planDecisionRef: 'studio-review',
    planBindingDigest: computeCanonicalSha256({ taskId, diffDigest }),
  };

  const transport = createDeepSeekTransport({
    apiKey: provider.apiKey,
    endpoint: provider.endpoint,
    pricing: { inputRate: 0, outputRate: 0, cacheRate: 0, overheadRate: 0, denominator: 1 },
    fetch: ctx.fetch,
    reviewPrompt: {
      version: DEEPSEEK_REVIEW_PROMPT.version,
      digest: DEEPSEEK_REVIEW_PROMPT.digest,
      maxOutputBytes: profile.maxOutputBytes,
      maxResponseBytes: profile.maxResponseBytes,
    },
  });

  const taskContext: BugTask = {
    taskId,
    repositoryId: 'slop-loop',
    initialRevisionDigest: headRevisionDigest,
    goal: criteriaText,
    observedBehavior: resolved.source,
    expectedBehavior: 'Code changes meet quality, security, and correctness standards.',
    reproduction: 'N/A (code review)',
    acceptanceCriteria: [criteriaText],
    constraints: ['Read-only review; no mutations.'],
    requiredChecks: [],
    limits: { timeoutMs: 30_000, maxOutputBytes: 16_384, maxCpuCores: 1, maxMemoryBytes: 512 * 1024 * 1024, maxPids: 16 },
    budgetLimits: { maxReplanCount: 0, maxTokens: 34_048, maxCostUsd: 1, maxRepairAttempts: 0, maxReviewIterations: 1 },
    configId: 'uc06-studio-v1',
    configVersion: '1.0.0',
  };
  const reviewState: TaskState = {
    schemaVersion: '0.1.0',
    stateVersion: 1,
    taskId,
    runId,
    workspaceId: 'local-workspace',
    repositoryId: 'slop-loop',
    repositoryRevisionDigest: headRevisionDigest,
    goal: criteriaText,
    observedBehavior: taskContext.observedBehavior,
    expectedBehavior: taskContext.expectedBehavior,
    reproduction: taskContext.reproduction,
    acceptanceCriteria: taskContext.acceptanceCriteria,
    constraints: taskContext.constraints,
    requiredCheckIds: [],
    taskContext,
    node: 'Review',
    planVersion: 1,
    replanCount: 0,
    changedPaths,
    evidenceRefs: ['review/diff.patch'],
    risks: [],
    nextAction: 'final-review',
  };
  const reviewEvidence: readonly SourceEvidence[] = [
    {
      path: 'review/diff.patch',
      revisionDigest: headRevisionDigest,
      boundedExcerpt: resolved.diff,
      resultCount: 1,
      truncated: false,
    },
  ];
  const request: ProviderRequest = {
    providerRequestId,
    taskId,
    runId,
    role: 'reviewer',
    purpose: 'final-review',
    modelId: provider.model,
    providerId: 'deepseek-compatible',
    configId: 'uc06-studio-v1',
    pricingPolicyId: 'zero-pin',
    contextDigest: computeCanonicalSha256({ binding, criteriaText }),
    maxInputTokens: 32_000,
    maxOutputTokens: 2_048,
    maxBillableTokens: 34_048,
    maxCostUsd: 1,
    timeoutMs: 30_000,
    dispatchState: 'reserved',
    reservationRef: `res-${providerRequestId}`,
  };

  const result = await transport.execute({
    request,
    state: reviewState,
    evidence: reviewEvidence,
    caps: {
      timeoutMs: request.timeoutMs,
      maxInputTokens: request.maxInputTokens,
      maxOutputTokens: request.maxOutputTokens,
      maxBillableTokens: request.maxBillableTokens,
      maxCostUsd: request.maxCostUsd,
    },
    untrustedContext: {
      evidenceItems: [
        {
          path: 'review/diff.patch',
          revisionDigest: headRevisionDigest,
          content: resolved.diff,
          isUntrustedRepositoryContent: true,
        },
      ],
    },
  });

  if ('outcome' in result) {
    const detail = 'reason' in result ? result.reason : result.errors.map(e => e.message).join('; ');
    sendError(res, 502, `REVIEW_${result.outcome.toUpperCase()}`, detail);
    return;
  }

  const verdict = parseVerdictJson(result.proposal.content);
  if (!verdict) {
    sendError(res, 502, 'REVIEW_CONTENT_INVALID', 'Reviewer model returned invalid verdict JSON.');
    return;
  }

  const contextDigest = computeCanonicalSha256({ binding, authority, profile });
  const observation: ReviewObservationV1 = {
    schemaVersion: 'uc06-review-observation/1',
    contextDigest,
    binding,
    authority,
    reviewId: result.proposal.proposalId,
    providerRequestId,
    status: verdict.status,
    reasonCode: verdict.status === 'accepted' ? 'OK' : 'FINDINGS',
    result: {
      reviewId: result.proposal.proposalId,
      reviewerRoleConfigId: 'uc06-studio-v1',
      repoDigest: headRevisionDigest,
      diffDigest,
      checkSetDigest: binding.checkSetDigest,
      iterationReservationRef: request.reservationRef,
      status: verdict.status,
      findings: verdict.findings.map(f => ({
        file: typeof f['file'] === 'string' ? f['file'] : 'unknown',
        line: typeof f['line'] === 'number' && Number.isInteger(f['line']) && f['line'] > 0 ? f['line'] : 1,
        side: f['side'] === 'old' ? 'old' : 'new',
        severity: f['severity'] === 'error' || f['severity'] === 'warning' ? f['severity'] : 'info',
        message: typeof f['message'] === 'string' ? f['message'] : 'Review finding',
        evidenceRef: typeof f['evidenceRef'] === 'string' ? f['evidenceRef'] : 'ev-diff',
      })),
    },
    accountingRefs: [request.reservationRef],
    evidenceTier: 'real-provider',
  };
  const observationDigest = computeCanonicalSha256(observation);
  const store = createDurableReviewEvidenceStore(ctx.storeRoot);
  const persisted = await store.persistObservation({
    observation,
    observationDigest,
    expectedAuthority: authority,
    idempotencyKey: `studio-${providerRequestId}`,
  });

  const usage: ProviderUsage = result.observedUsage;
  sendJson(res, 200, {
    ok: true,
    result: {
      source: resolved.source,
      model: transport.lastModelIdentity?.returned ?? provider.model,
      evidenceTier: observation.evidenceTier,
      status: verdict.status,
      findings: observation.result?.findings ?? [],
      usage,
      binding,
      authority,
      observationDigest,
      persistence: persisted,
    },
  });
}

function readStoredReviews(storeRoot: string): { readonly count: number; readonly recent: readonly unknown[] } {
  const recordsDir = join(storeRoot, 'review-evidence', 'records');
  const dirStat = statSync(recordsDir, { throwIfNoEntry: false });
  if (!dirStat || !dirStat.isDirectory()) return { count: 0, recent: [] };
  const files = readdirSync(recordsDir).filter(f => f.endsWith('.json'));
  const recent: unknown[] = [];
  for (const file of files.slice(-10).reverse()) {
    const raw = readFileSync(join(recordsDir, file), 'utf8');
    const parsed = JSON.parse(raw) as StoredReviewRecord;
    recent.push({
      receiptId: parsed.ack.receiptId,
      observationDigest: parsed.ack.observationDigest,
      storeRecordVersion: parsed.ack.storeRecordVersion,
      status: parsed.observation.status,
      evidenceTier: parsed.observation.evidenceTier,
      findingsCount: parsed.observation.result?.findings.length ?? 0,
      binding: parsed.observation.binding,
      authority: parsed.observation.authority,
    });
  }
  return { count: files.length, recent };
}

async function handleUc04Status(res: ServerResponse, ctx: WorkspaceUc06Context): Promise<void> {
  const store = new DurableStore(ctx.storeRoot);
  await store.init();
  const stateStat = statSync(store.stateDir, { throwIfNoEntry: false });
  const taskIds =
    stateStat && stateStat.isDirectory()
      ? readdirSync(store.stateDir)
          .filter(f => f.endsWith('.json'))
          .map(f => f.slice(0, -5))
      : [];
  const tasks: TaskStatusReport[] = [];
  for (const id of taskIds.slice(0, 20)) {
    const report = await inspectTaskStatus(store, id);
    if (report) tasks.push(report);
  }
  const reviews = readStoredReviews(ctx.storeRoot);
  const currentBranch = runGit(ctx.repoRoot, ['branch', '--show-current']).trim();
  const rawBranches = runGit(ctx.repoRoot, ['branch', '--format=%(refname:short)'])
    .split(/\r?\n/)
    .map(b => b.trim())
    .filter(Boolean);
  const branches = [...new Set(currentBranch ? [currentBranch, ...rawBranches] : rawBranches)].slice(0, 30);
  const rawFiles = runGit(ctx.repoRoot, ['ls-files'])
    .split(/\r?\n/)
    .map(f => f.trim())
    .filter(Boolean)
    .slice(0, 100);
  sendJson(res, 200, {
    ok: true,
    result: {
      storeRoot: ctx.storeRoot,
      storeExists: existsSync(ctx.storeRoot),
      tasks,
      reviewEvidenceCount: reviews.count,
      recentReviews: reviews.recent,
      currentBranch,
      branches,
      files: rawFiles,
    },
  });
}

async function handleUc04Recover(req: IncomingMessage, res: ServerResponse, ctx: WorkspaceUc06Context): Promise<void> {
  const body = await readJsonBody(req);
  if (!body) {
    sendError(res, 400, 'INVALID_JSON', 'Request body must be a valid JSON object.');
    return;
  }
  const store = createDurableReviewEvidenceStore(ctx.storeRoot);
  const recovered = await store.recoverObservation({
    taskId: String(body['taskId'] ?? ''),
    workspaceId: String(body['workspaceId'] ?? ''),
    repositoryId: String(body['repositoryId'] ?? ''),
    headRevisionDigest: String(body['headRevisionDigest'] ?? ''),
    diffDigest: String(body['diffDigest'] ?? ''),
    expectedAuthority: body['expectedAuthority'] as ReviewAuthorityV1,
  });
  sendJson(res, 200, { ok: true, result: recovered });
}

/**
 * Handles `/api/uc06/*` and `/api/uc04/*` routes locally inside `workspace-ui`.
 * Returns `true` if the request was handled, `false` otherwise.
 */
export async function tryHandleWorkspaceUc04Uc06Api(req: IncomingMessage, res: ServerResponse, urlPath: string, ctx: WorkspaceUc06Context): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (urlPath === '/api/uc06/review' && method === 'POST') {
    await handleUc06Review(req, res, ctx);
    return true;
  }
  if (urlPath === '/api/uc04/status' && method === 'GET') {
    await handleUc04Status(res, ctx);
    return true;
  }
  if (urlPath === '/api/uc04/recover' && method === 'POST') {
    await handleUc04Recover(req, res, ctx);
    return true;
  }
  if (await tryHandleWorkspaceUc04TaskApi(req, res, urlPath, ctx)) {
    return true;
  }
  return false;
}
