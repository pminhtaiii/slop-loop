/** Same-process real-tier assembly. The native transport still owns its own accounting. */
import { readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { loadHostConfiguration, prepareAssembly } from '../cli/evaluate-host.ts';
import { GROQ_ENDPOINT, groqUsage } from '../foundation/groq.ts';
import { FREE_GROQ, freeGroqPricing } from '../contracts/foundation/free-groq.ts';
import { confirmedFreeProfile, type RealTierProfile } from './real-tier-profile.ts';
import { createHostAssembly, type RealTierDependencies } from './real-tier-assembly.ts';
import { entryOf, loadFixture } from './real-tier-fixture.ts';
import { createEvaluationService, type EvaluationService } from './evaluation-service.ts';
import { createUC03EvaluationGraph, type EvaluationCaseBinding } from './evaluation-graph.ts';
import { bindEvaluationSource } from './evaluation-profile.ts';
import type { ExperimentRecord } from './evaluation-service-types.ts';
import type { PausedIssue } from './issue-pilot-recovery.ts';
import type { EvaluationConsoleAssembly } from './evaluation-console-host.ts';
import { matchesRepairStore } from './issue-pilot-checkout.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import type { PilotBudget } from './issue-pilot-budget.ts';
import type { RepairConfig } from './issue-pilot-repair.ts';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { requiredChecksPassed } from '../uc03/graph-validation.ts';
import type { UC03CompletionContextResolver, UC03ReviewerAdmissionResolver } from '../uc03/graph-types.ts';
import { sanitizeActivityText } from './workspace-ui-activity.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';

export interface ExperimentOptions extends Pick<RealTierDependencies, 'workspaceProvisioning' | 'host' | 'consequentialCommands' | 'verifyDirection'> {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly repositoryRoot: string;
  readonly repositoryId: string;
  readonly revision: string;
  readonly checkSetId: string;
  readonly hostPath: string;
  readonly budget: PilotBudget;
  readonly permitsText: (text: string) => boolean;
  readonly onStage?: RepairConfig['onStage'];
}
interface Owner {
  attach(saved: PausedIssue, bugInput: unknown): Promise<void>;
  revisionAvailable(id: string): Promise<boolean>;
  binding(id: string): { taskId: string; runId: string } | undefined;
  readonly deliveredDiff: (id: string) => string | undefined;
  readonly receipt: RepairConfig['receipt'];
  readonly profileId: string;
  readonly service: EvaluationService;
  readonly approval: EvaluationConsoleAssembly['approval'];
  readonly control: EvaluationConsoleAssembly['control'];
  run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T>;
}

/** This host only admits non-streaming Groq calls. A response with missing usage freezes the pilot. */
export function meteredGroq(
  budget: PilotBudget,
  current: () => AbortSignal | undefined,
  permitsText: ExperimentOptions['permitsText'],
  send: typeof fetch = globalThis.fetch,
  onStage?: RepairConfig['onStage'],
): typeof fetch {
  return async (url, init) => {
    const parent = current(),
      body = init?.body;
    if (!parent || url !== GROQ_ENDPOINT || init?.method !== 'POST' || !init.signal || typeof body !== 'string' || Buffer.byteLength(body) > 1048576 || permitsText(body) !== true)
      throw Error('Pilot repair disclosure');
    const data: unknown = JSON.parse(body);
    if (!isObj(data) || data['stream'] !== false) throw Error('Pilot repair request');
    const model = data['model'],
      output = data['max_completion_tokens'];
    if ((model !== 'openai/gpt-oss-120b' && model !== 'openai/gpt-oss-20b') || typeof output !== 'number' || !Number.isSafeInteger(output) || output < 1 || output > 65536)
      throw Error('Pilot repair bounds');
    return budget.dispatch(model, { input: Buffer.byteLength(body) + 2048, output }, AbortSignal.any([parent, init.signal]), async signal => {
      const response = await send(url, { ...init, signal, redirect: 'error' });
      onStage?.('groq-http', response.status);
      if (!response.ok || !response.body) throw Error('Pilot repair provider');
      const reader = response.body.getReader();
      const parts: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 1048576) {
          await reader.cancel();
          throw Error('Pilot repair response');
        }
        parts.push(chunk.value);
      }
      const raw = Buffer.concat(parts);
      const result: unknown = JSON.parse(raw.toString('utf8'));
      const stats = isObj(result) ? result['usage'] : undefined;
      const usage = groqUsage(stats, 'optional-total');
      return { value: new Response(raw, { status: response.status, headers: response.headers }), usage };
    });
  };
}

/** Display-only projection. The owner receipt must be verified independently. */
export function verifiedPilotDiff(diff: string, digest: string): string | undefined {
  if (!diff.trim() || Buffer.byteLength(diff) > 8192 || computeCanonicalSha256(diff) !== digest || containsProtectedContent(diff)) return;
  const flat = diff.replace(/[\r\n]/gu, ' ');
  return sanitizeActivityText(flat, 8192, false) === flat ? diff : undefined;
}

export function requirePilotTariff(rate: { input: number; output: number }, profile: RealTierProfile): boolean {
  const free = rate.input === 0 && rate.output === 0;
  if (free !== confirmedFreeProfile(profile) || free !== freeGroqPricing(profile.pricing)) throw Error('Pilot tariff mismatch');
  return free;
}

function matchesTariff(free: boolean, task: { configId: string; budgetLimits: { maxCostUsd: number } }): boolean {
  return free === (task.configId === FREE_GROQ) && free === (task.budgetLimits.maxCostUsd === 0);
}

/** Build only from a real host configuration and a single registered template. No graph is started here. */
export function openLiveExperiment(options: ExperimentOptions): Owner {
  const config = loadHostConfiguration(options.hostPath);
  if (!config.ok) throw Error('Pilot host configuration');
  const configuration = config.value;
  const rate = options.budget.check(configuration.requestedModel);
  const scope = new AsyncLocalStorage<AbortSignal>();
  const host = createHostAssembly({
    env: { ...options.env, UC03_LIVE_PREVIEWS: '0' },
    repositoryRoot: options.repositoryRoot,
    workspaceProvisioning: options.workspaceProvisioning,
    host: options.host,
    ...(options.verifyDirection ? { verifyDirection: options.verifyDirection } : {}),
    consequentialCommands: options.consequentialCommands,
    fetch: meteredGroq(options.budget, () => scope.getStore(), options.permitsText, globalThis.fetch, options.onStage),
  });
  if (!('assembly' in host)) throw Error('Pilot host unavailable: ' + host.reasonCode);
  const free = requirePilotTariff(rate, host.assembly.profile);
  const readiness = prepareAssembly(host.host, configuration);
  if (readiness?.status !== 'ready' || host.assembly.profile.endpoint.href !== GROQ_ENDPOINT) throw Error('Pilot host not admitted');
  const assembly = host.console({ readiness, configuration });
  const { catalog, customRoute, checkSetIds, repositoryIds, control, profile, approval } = assembly;
  const template = catalog[0];
  if (!template || catalog.length !== 1 || !customRoute || customRoute.readiness !== readiness || !checkSetIds.includes(options.checkSetId) || !repositoryIds.includes(options.repositoryId))
    throw Error('Pilot template mismatch');
  const path = host.assembly.profile.catalog.path;
  const read = (file: string) => readFileSync(file, 'utf8');
  const entry = entryOf(read(path), template.caseId);
  if ('status' in entry || entry.fixtureDigest !== template.fixtureDigest) throw Error('Pilot fixture mismatch');
  const fixture = loadFixture(read, entry, path);
  if ('status' in fixture || fixture.task.repositoryId !== options.repositoryId || !matchesRepairStore(fixture.repositoryRoot, options.revision)) throw Error('Pilot checkout mismatch');
  if (!matchesTariff(free, fixture.task)) throw Error('Pilot task tariff mismatch');
  // The real owner resolves completion twice. Only a post-transition recheck on durable Deliver
  // state can back a receipt. A successful Review proposal or a milestone is insufficient.
  const bind = customRoute.bindCase;
  if (!bind) throw Error('Pilot owner binding unavailable');
  const completed = new Map<string, { taskId: string; runId: string; workspaceId: string; patch: string | undefined }>();
  const revisionChecks = new Map<string, () => Promise<boolean>>();
  const bindings = new Map<string, { taskId: string; runId: string }>();
  let attached: EvaluationCaseBinding | undefined;
  const graph = createUC03EvaluationGraph({
    // The catalog supplies a trusted bug template. Only benchmark runs own graded routes.
    catalogRoutes: new Map(),
    customRoute: {
      ...customRoute,
      async bindCase(input) {
        options.onStage?.('bind');
        const bound = attached ?? (await bind(input));
        attached = undefined;
        if (!bound.ok) {
          options.onStage?.('bind-refused', /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u.test(bound.reasonCode) ? bound.reasonCode : 'unavailable');
          return bound;
        }
        if (!matchesTariff(free, bound.task)) return { ok: false, reasonCode: 'PILOT_TASK_TARIFF_MISMATCH' };
        const state = await bound.ports.statePort.loadTask(bound.task.taskId);
        if (state?.taskId === bound.task.taskId && state.repositoryId === options.repositoryId) bindings.set(input.experimentId, { taskId: state.taskId, runId: state.runId });
        if (options.verifyDirection)
          revisionChecks.set(input.experimentId, async () => {
            const current = await bound.ports.statePort.loadTask(bound.task.taskId);
            return !!current && current.taskId === bound.task.taskId && current.runId === state?.runId && current.node === 'AwaitFeedback';
          });
        options.onStage?.('bound');
        const resolve = bound.config.completionContextFor;
        if (!resolve) return { ok: false, reasonCode: 'COMPLETION_OWNER_REQUIRED' };
        const review = bound.config.reviewerAdmission;
        let reviewed: string | undefined;
        const reviewerAdmission: UC03ReviewerAdmissionResolver | undefined =
          review &&
          (async request => {
            const admission = await review(request);
            reviewed = admission && Buffer.byteLength(request.diff.diff) <= 8192 ? request.diff.diff : undefined;
            return admission;
          });
        const completionContextFor: UC03CompletionContextResolver = async request => {
          completed.delete(input.experimentId);
          const result = await resolve(request);
          if (!result) return result;
          const current = await bound.ports.statePort.loadTask(bound.task.taskId);
          if (
            current?.node === 'Deliver' &&
            current.stateVersion === request.state.stateVersion &&
            current.runId === result.runId &&
            current.taskId === result.taskId &&
            current.repositoryRevisionDigest === result.repositoryRevisionDigest &&
            result.review?.status === 'accepted' &&
            result.review.reviewId === current.latestReviewRef &&
            result.checkSetDigest === request.checkSetDigest &&
            result.diffDigest === request.diffInfo.diffDigest &&
            bound.task.requiredChecks.some(c => c.purpose === 'focused') &&
            bound.task.requiredChecks.some(c => c.purpose === 'regression') &&
            requiredChecksPassed(bound.task, current, result.diffDigest, request.verificationResults)
          )
            completed.set(input.experimentId, { taskId: current.taskId, runId: current.runId, workspaceId: current.workspaceId, patch: reviewed && verifiedPilotDiff(reviewed, result.diffDigest) });
          return result;
        };
        return { ...bound, config: { ...bound.config, reviewerAdmission, completionContextFor } };
      },
    },
  });
  const deps = { profile, catalog, repositoryIds, checkSetIds, control, graph };
  let service = createEvaluationService(deps);
  const receipt: RepairConfig['receipt'] = id => {
    const proof = completed.get(id);
    const current = service.getExperiment(id);
    if (!proof || !current.ok || current.value.status !== 'completed') return;
    const view = current.value;
    if (
      view.taskId !== proof.taskId ||
      view.runId !== proof.runId ||
      view.workspaceId !== proof.workspaceId ||
      view.submission?.repositoryId !== options.repositoryId ||
      view.submission.checkSetId !== options.checkSetId
    )
      return;
    return { experimentDigest: computeCanonicalSha256(view), requiredApprovals: 'approved', targeted: 'pass', requiredRegressions: 'pass', review: 'accepted' };
  };
  return {
    async attach(saved, bugInput) {
      const { repositoryId, checkSetId } = options;
      const result = bindEvaluationSource({ kind: 'bug', repositoryId, checkSetId, bugInput }, deps);
      if (attached || bindings.size || !result.ok || result.value.kind !== 'bug' || result.value.status !== 'complete' || result.value.submissionDigest !== saved.submissionDigest)
        throw Error('Issue recovery source changed');
      const source = result.value;
      const { taskId, workspaceId, runId, experimentId } = saved;
      const priorState = { taskId, workspaceId, runId };
      const request = { experimentId, source, answers: [] };
      // Reconstruct the original task from the same server catalog. Attachment never seeds a workspace.
      const task = await customRoute.resolveTask({ ...request, priorState: null });
      if (task.taskId !== taskId) throw Error('Issue recovery task changed');
      const binding = await bind({ ...request, task, priorState });
      if (!binding.ok || !matchesTariff(free, binding.task)) throw Error('Issue reattachment refused');
      const state = await binding.ports.statePort.loadTask(taskId);
      const versions = await control.versions?.(experimentId);
      if (
        state?.node !== 'Verify' ||
        state.runId !== runId ||
        state.workspaceId !== workspaceId ||
        state.taskId !== taskId ||
        versions?.taskVersion !== saved.taskVersion ||
        versions.controlVersion !== saved.controlVersion
      )
        throw Error('Issue approval changed');
      const restored: ExperimentRecord = {
        id: experimentId,
        scope: 'exploratory',
        bindings: [],
        submission: {
          submissionId: source.submissionId,
          submissionDigest: source.submissionDigest,
          repositoryId,
          checkSetId,
          questions: [],
        },
        task: priorState,
        startedSource: source,
        version: saved.version,
        status: 'waiting-approval',
        milestones: saved.milestones,
        usage: saved.usage,
        answers: [],
        directions: [],
        workflowReport: null,
        workflowClarification: null,
      };
      attached = binding;
      bindings.set(experimentId, { taskId, runId });
      service = createEvaluationService(deps, restored);
    },
    revisionAvailable: async id => (await revisionChecks.get(id)?.()) === true,
    binding: id => bindings.get(id),
    profileId: profile.profileId,
    get service() {
      return service;
    },
    control,
    approval,
    receipt,
    deliveredDiff: id => (receipt(id) ? completed.get(id)?.patch : undefined),
    run: (signal, operation) => options.budget.bounded(signal, active => scope.run(active, operation)),
  };
}
