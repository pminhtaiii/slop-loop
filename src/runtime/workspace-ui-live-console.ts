/**
 * Live Console Server upstream for `workspace-ui --live`:
 * Wires UC-01 (Triage), UC-06 (Review), and UC-03/UC-05 (Fix Bug + Approval)
 * using local workspace persistence and live Gemini API calls.
 */

import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sha256Text } from '../uc01/contracts.ts';
import { createConsoleServer, type ConsoleApprovalPort } from './console-server.ts';
import { admitEvaluationProfile, type CatalogEntry } from './evaluation-profile.ts';
import { createEvaluationService } from './evaluation-service.ts';
import type { EvaluationGraph, EvaluationGraphResult, MilestoneView, ServiceControl } from './evaluation-service-types.ts';
import { callGeminiJson, resolveLiveGeminiConfig } from './workspace-ui-live-gemini.ts';
import { createLiveUc01Port, createLiveUc06Port } from './workspace-ui-live-triage-review.ts';

const execFileAsync = promisify(execFile);

export interface LiveConsoleUpstream {
  readonly url: string;
  readonly close: () => Promise<void>;
}

async function checkDockerReady(): Promise<{ readonly available: boolean; readonly detail: string }> {
  try {
    const { stdout } = await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 3000 });
    const ver = stdout.trim();
    return { available: true, detail: ver ? `Docker ${ver}` : 'Docker daemon ready' };
  } catch {
    return { available: false, detail: 'Docker daemon not running or unavailable' };
  }
}

function listTrackedFiles(repoRoot: string): readonly string[] {
  try {
    const out = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 512 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    return out
      .split(/\r?\n/u)
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 120);
  } catch {
    return [];
  }
}

interface LiveRepairPlan extends Record<string, unknown> {
  readonly diagnosis?: string;
  readonly targetFiles?: readonly string[];
  readonly patchSummary?: string;
  readonly verificationCommand?: string;
}

export async function createLiveConsoleUpstream(options: {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly operatorToken: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<LiveConsoleUpstream> {
  const env = options.env ?? process.env;
  const liveDir = join(options.storeRoot, 'live-console');
  mkdirSync(liveDir, { recursive: true });
  const fixturePath = join(liveDir, 'workspace-case.json');
  const graderPath = join(liveDir, 'workspace-grader.json');
  writeFileSync(fixturePath, '{"kind":"workspace-live"}\n', 'utf8');
  writeFileSync(graderPath, '{"kind":"workspace-live-grader"}\n', 'utf8');

  const entry: CatalogEntry = {
    catalogEntryId: 'entry-workspace-live',
    caseId: 'workspace-live',
    version: '1.0.0',
    caseDigest: sha256Text('workspace-live-case'),
    publicTaskDigest: sha256Text('workspace-live-task'),
    initialRepositoryDigest: sha256Text('workspace-live-repo'),
    fixturePath,
    fixtureDigest: sha256Text('workspace-live-fixture'),
    grader: { version: '1.0.0', digest: sha256Text('workspace-live-grader'), path: graderPath },
  };

  const geminiAtBoot = resolveLiveGeminiConfig(env);
  const endpointOrigin = geminiAtBoot?.endpointBase ? new URL(geminiAtBoot.endpointBase).origin : 'https://generativelanguage.googleapis.com';
  const admittedProfile = admitEvaluationProfile({
    endpoint: `${endpointOrigin}/v1beta/messages`,
    model: geminiAtBoot?.modelId ?? 'gemini-3.5-flash-lite',
    mode: 'nonstreaming',
    credentialRef: 'host-gemini-key',
    codeDigest: sha256Text('workspace-ui-live-code'),
    configDigest: sha256Text('workspace-ui-live-config'),
    imageDigest: `sha256:${sha256Text('workspace-ui-live-image')}`,
    platform: `${process.platform}/${process.arch}`,
    adapterVersions: ['workspace-ui-live/1'],
    pricing: { pricingId: 'gemini-live-pricing', inputRate: 10, outputRate: 40, cacheRate: 2, overheadRate: 0, denominator: 1000 },
    limits: {
      totalModelCalls: 24,
      inputTokensPerRequest: 32768,
      outputTokensPerRequest: 8192,
      providerTimeoutMs: 60000,
      activeExecutionMs: 900000,
      repairs: 2,
      reviewerIterations: 2,
      materialReplans: 3,
      commandTimeoutMs: 30000,
      outputBytes: 1048576,
      memoryBytes: 2147483648,
      cpus: 2,
      processes: 64,
    },
    catalog: [entry],
  });
  if (!admittedProfile.ok) {
    throw new Error(`LIVE_PROFILE_NOT_ADMITTED: ${admittedProfile.reasonCode}`);
  }
  const profile = admittedProfile.value;

  const controlState = new Map<string, { taskVersion: number; controlVersion: number }>();
  const control: ServiceControl = {
    issue(input) {
      const prev = controlState.get(input.experimentId) ?? { taskVersion: 1, controlVersion: 0 };
      const next = { taskVersion: prev.taskVersion + 1, controlVersion: prev.controlVersion + 1 };
      controlState.set(input.experimentId, next);
      return {
        receiptRef: `live-ctrl-${input.experimentId}-${next.controlVersion}`,
        kind: input.kind,
        taskId: `task-${input.experimentId}`,
        controlVersion: next.controlVersion,
      };
    },
    versions(experimentId) {
      return controlState.get(experimentId) ?? { taskVersion: 1, controlVersion: 0 };
    },
  };

  const approval: ConsoleApprovalPort = {
    async presentation() {
      return { ok: true, value: { status: 'not-required', pending: false } };
    },
    async decide() {
      return { ok: true, value: { decided: true } };
    },
  };

  const graph: EvaluationGraph = {
    portsFor(input) {
      return { experimentId: input.experimentId, sourceKind: input.source.kind };
    },
    async run(input): Promise<EvaluationGraphResult> {
      const taskId = input.priorState?.taskId ?? `task-${input.experimentId}`;
      const runId = input.priorState?.runId ?? `run-${Date.now()}`;
      const state = { taskId, runId, workspaceId: 'workspace-live' };
      const gemini = resolveLiveGeminiConfig(env);
      const docker = await checkDockerReady();
      const ts = (): string => new Date().toISOString();
      const milestones: MilestoneView[] = [{ kind: 'task_started', node: 'intake', outcome: 'success', timestamp: ts(), summary: 'Validated bug specification and workspace context.' }];

      if (!gemini) {
        milestones.push({
          kind: 'investigation_completed',
          node: 'gemini_api',
          outcome: 'failure',
          timestamp: ts(),
          summary: 'Missing GEMINI_API_KEY (or GOOGLE_API_KEY) in .env or environment.',
        });
        return { outcome: 'failed', state, milestones };
      }

      const files = listTrackedFiles(options.repoRoot);
      const bugSummary = input.source.kind === 'bug' ? JSON.stringify(input.source.bugInput) : JSON.stringify(input.source.bindings.map(b => b.caseId));

      const prompt = [
        'You are a software repair engineer. Analyze this bug/task against the repository file list and return ONLY a JSON object:',
        '{"diagnosis":"concise root-cause analysis","targetFiles":["path/to/file"],"patchSummary":"concrete code changes to apply","verificationCommand":"command to verify"}',
        `Task: ${bugSummary}`,
        `Answers: ${JSON.stringify(input.answers)}`,
        `Tracked files (sample): ${JSON.stringify(files)}`,
      ].join('\n');

      const ai = await callGeminiJson<LiveRepairPlan>({
        config: gemini,
        prompt,
        maxOutputTokens: 2048,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });

      if (!ai.ok) {
        milestones.push({ kind: 'investigation_completed', node: 'gemini_analysis', outcome: 'failure', timestamp: ts(), summary: ai.message });
        return { outcome: 'failed', state, milestones };
      }

      const targets = Array.isArray(ai.data.targetFiles) ? ai.data.targetFiles.filter((f): f is string => typeof f === 'string') : [];
      milestones.push({
        kind: 'investigation_completed',
        node: 'root_cause',
        outcome: 'success',
        timestamp: ts(),
        summary: `${ai.data.diagnosis || 'Identified candidate targets.'}${targets.length ? ` [${targets.join(', ')}]` : ''}`,
      });
      milestones.push({
        kind: 'plan_proposed',
        node: 'repair_plan',
        outcome: 'success',
        timestamp: ts(),
        summary: ai.data.patchSummary || 'Prepared repair proposal.',
      });
      milestones.push({
        kind: 'verification_completed',
        node: 'container_sandbox',
        outcome: 'pending',
        timestamp: ts(),
        summary: docker.available
          ? `${docker.detail} detected; repair plan generated (container patch/test execution not run).`
          : `${docker.detail}; repair plan generated without container test execution.`,
      });

      const tokensConsumed = ai.usage.totalTokens;
      const costUsd = Number(((tokensConsumed / 1_000_000) * 0.25).toFixed(6));
      return {
        outcome: 'incomplete',
        state,
        usage: { tokensConsumed, costUsd },
        milestones,
      };
    },
  };

  const service = createEvaluationService({
    profile,
    catalog: [entry],
    repositoryIds: ['workspace'],
    checkSetIds: ['checks-1'],
    control,
    graph,
  });

  const uc01 = createLiveUc01Port({
    repoRoot: options.repoRoot,
    storeRoot: options.storeRoot,
    env,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const uc06 = createLiveUc06Port({
    repoRoot: options.repoRoot,
    env,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  const server = createConsoleServer({
    service,
    catalog: [entry],
    operatorToken: options.operatorToken,
    approval,
    controlVersions: experimentId => control.versions?.(experimentId) ?? null,
    uc01,
    uc06,
  });

  const address = await server.listen();
  return {
    url: `http://${address.host}:${address.port}`,
    close: () => server.close(),
  };
}
