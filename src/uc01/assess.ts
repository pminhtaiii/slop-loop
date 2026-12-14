import type { Admission, AssessmentDependencies, OperationContext } from './assessment-ports.ts';
export type { Admission, AssessmentDependencies, AssessmentPorts, ModelRequest, OperationContext, ReserveCeiling, SafeEvent } from './assessment-ports.ts';
import {
  Stopped,
  stop,
  record,
  id,
  canonical,
  sharedFailure,
  failed,
  checkSettlement,
  observedUsage,
  clock,
  bounded,
  modelTimeout,
  validateReservation,
  Research,
  evidenceWindow,
} from './assessment-protocol.ts';
import { isProtectedPathRef, isProtectedPayload } from '../foundation/telemetry.ts';
import { validateSourceEvidence } from '../contracts/foundation/uc03.ts';
import { fixtureLimits, sha256Text, validateIntake, validateModelResponse, validateOutcome, type Assessment, type Evidence, type Invocation, type Outcome } from './contracts.ts';
import { IntakeBinder, type ModelEvidence } from './intake.ts';
import { bindClarification, projectClarification } from './clarify.ts';
import { projectRecommendation } from './recommend.ts';
import { matchesProductionProfile } from './production-profile.ts';

/** Controlled assessment, clarification and configured recommendation without workflow dispatch. */
export class IssueAssessor {
  private readonly dependencies: AssessmentDependencies;
  constructor(dependencies: AssessmentDependencies) {
    this.dependencies = dependencies;
  }

  async assessIssue(invocation: unknown, trustedContext: unknown, onCitations?: (entries: readonly Evidence[]) => void): Promise<Outcome> {
    const { ports, now, ceiling } = this.dependencies;
    let start = 0;
    let modelCalls = 0;
    let toolCalls = 0;
    let evidenceItems = 0;
    let questions = 0;
    let configRef = 'unvalidated-config';
    let eventId = 'uc01-invalid-input';
    let timeout = 1000;
    let result: Outcome;
    let registry: readonly Evidence[] = [];
    let validFinal: (outcome: Outcome) => boolean = () => true;
    let invocationDeadline: number | undefined;
    const successExpired = (outcome: Outcome): boolean => (outcome.status === 'assessed' || outcome.status === 'needs-info') && invocationDeadline !== undefined && clock(now) >= invocationDeadline;
    try {
      start = clock(now);
      const binder = new IntakeBinder(this.dependencies.excerpts);
      const intake = bindClarification(invocation, trustedContext);
      if (!intake.ok) stop(intake.status, intake.status === 'invalid-input' && /^\$\.context\.catalog(?:\.|\[|$)/u.test(intake.path) ? 'invalid-catalog' : intake.reasonCode);
      const { invocation: input, context } = intake.value;
      let currentContext = context;
      registry = context.evidenceRegistry;
      validFinal = outcome => validateOutcome(outcome, input, currentContext).ok;
      configRef = `${context.configId}:${context.configVersion}`;
      eventId = `${input.invocationId}:assessment-event`;
      timeout = context.limits.perCallTimeoutMs;
      const production = this.dependencies.production;
      const real = this.dependencies.profileId === 'uc01-production-v1';
      if (real) {
        if (!production || !matchesProductionProfile(production, context) || ports.provenance !== 'real' || context.evidenceRegistry.some(entry => entry.provenance !== 'real'))
          stop('denied', 'production-profile-required');
      } else if (this.dependencies.profileId !== 'uc01-fixture-v1' || ports.provenance !== 'mock' || canonical(context.limits) !== canonical(fixtureLimits)) stop('denied', 'fixture-profile-required');
      validateReservation(ceiling, context.limits, real, production);
      const research = new Research(input.issue.originalReport);
      const evidence: ModelEvidence[] = [];
      const consumed = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUnits: 0 };
      const researchUncertainties: string[] = [];
      let sequence = 0;
      let inputBytes = 0;
      let outputBytes = 0;
      const deadline = start + context.limits.wallTimeMs;
      if (!Number.isSafeInteger(deadline)) stop('invalid-input', 'invalid-clock');
      invocationDeadline = deadline;
      const remaining = (): number => Math.min(timeout, deadline - clock(now));
      const call = (operation: OperationContext, fn: () => Promise<unknown>): Promise<unknown> =>
        bounded(
          async () => {
            const value = await fn();
            if (clock(now) >= operation.deadlineEpochMs) stop('timeout', 'deadline-exceeded');
            return value;
          },
          Math.min(remaining(), operation.deadlineEpochMs - clock(now)),
        );
      if (input.continuationRef) {
        const continuationRef = input.continuationRef;
        const resolveId = `${input.invocationId}:resolve`;
        const resolveOperation: OperationContext = {
          taskId: context.taskId,
          runId: context.runId,
          invocationId: input.invocationId,
          repositoryId: context.repositoryId,
          workspaceId: context.workspaceId,
          repositorySnapshotDigest: context.repositorySnapshotDigest,
          configId: context.configId,
          configVersion: context.configVersion,
          policyId: context.policyId,
          policyVersion: context.policyVersion,
          operationId: resolveId,
          requestId: resolveId,
          accountingRef: context.accountingRef,
          deadlineEpochMs: Math.min(deadline, clock(now) + timeout),
          limits: context.limits,
        };
        const raw = await call(resolveOperation, () => ports.resolveContinuation(resolveOperation, continuationRef));
        sharedFailure(raw);
        const resolved = record(raw, ['kind', 'continuation']);
        if (resolved.kind !== 'resolved') stop('error', 'invalid-shared-output');
        const checked = bindClarification(input, { ...context, continuation: resolved.continuation });
        if (!checked.ok || canonical(checked.value.context.continuation) !== canonical(context.continuation)) stop('conflict', 'continuation-binding');
      }
      for (const entry of context.evidenceRegistry) {
        const admitted = binder.admit(entry, context.limits.inputBytes);
        if (!admitted.ok) stop(admitted.status, admitted.reasonCode);
        evidence.push(admitted.value);
      }
      evidenceItems = evidence.length;
      const { continuationRef: controlRef, ...visibleInput } = input;
      void controlRef; // The opaque storage reference remains outside provider-visible content.
      const modelInput = visibleInput as Invocation;
      const countBytes = (value: unknown, direction: 'input' | 'output'): void => {
        const size = Buffer.byteLength(canonical(value));
        if (direction === 'input') inputBytes += size;
        else outputBytes += size;
        if (inputBytes > context.limits.inputBytes || outputBytes > context.limits.outputBytes) stop('exhausted', 'byte-budget-exhausted');
      };
      const guarded = async (kind: 'model' | 'read' | 'search', payload: Record<string, unknown>): Promise<Readonly<{ operation: OperationContext; admission: Admission }>> => {
        if (remaining() <= 0) stop('timeout', 'deadline-exceeded');
        countBytes(payload, 'input');
        sequence += 1;
        const requestId = `${input.invocationId}:${kind}:${sequence}`;
        const operation: OperationContext = {
          taskId: context.taskId,
          runId: context.runId,
          invocationId: input.invocationId,
          repositoryId: context.repositoryId,
          workspaceId: context.workspaceId,
          repositorySnapshotDigest: context.repositorySnapshotDigest,
          configId: context.configId,
          configVersion: context.configVersion,
          policyId: context.policyId,
          policyVersion: context.policyVersion,
          operationId: requestId,
          requestId,
          accountingRef: context.accountingRef,
          deadlineEpochMs: Math.min(deadline, clock(now) + timeout),
          limits: context.limits,
        };
        const raw = await call(operation, () => ports.guard(operation, { kind, inputDigest: sha256Text(canonical({ kind, ...payload })) }));
        sharedFailure(raw);
        const receipt = record(raw, ['kind', 'admissionRef', 'requestId', 'contextDigest']);
        if (receipt.kind !== 'admitted' || receipt.requestId !== requestId || receipt.contextDigest !== sha256Text(canonical(operation))) stop('conflict', 'admission-binding');
        return { operation, admission: { kind: 'admitted', admissionRef: id(receipt.admissionRef), requestId, contextDigest: String(receipt.contextDigest) } };
      };
      const retrieve = async (request: { kind: 'read'; path: string } | { kind: 'search'; query: string }): Promise<void> => {
        if (toolCalls >= context.limits.toolCalls) stop('exhausted', 'call-budget-exhausted');
        if (request.kind === 'read' && isProtectedPathRef(request.path)) stop('denied', 'protected-read-path');
        if (real && research.duplicate(request)) return;
        const action = request.kind === 'read' ? { path: request.path } : { query: request.query };
        const tool = await guarded(request.kind, action);
        toolCalls += 1;
        const retrieved = await call(tool.operation, () =>
          request.kind === 'read' ? ports.readEvidence(tool.operation, tool.admission, request.path) : ports.searchEvidence(tool.operation, tool.admission, request.query),
        );
        if (real && request.kind === 'read' && research.blockedRead(retrieved)) {
          researchUncertainties.push('A protected source excerpt was withheld.');
          return;
        }
        sharedFailure(retrieved);
        countBytes(retrieved, 'output');
        const toolResult = record(retrieved, request.kind === 'read' ? ['kind', 'finding'] : ['kind', 'findings', 'truncated']);
        if (toolResult.kind !== request.kind) stop('error', 'invalid-shared-output');
        const findings: unknown = request.kind === 'read' ? [toolResult.finding] : toolResult.findings;
        if (!Array.isArray(findings) || findings.length > context.limits.searchResults || (request.kind === 'search' && typeof toolResult.truncated !== 'boolean'))
          stop('error', 'invalid-shared-output');
        if (request.kind === 'search' && (!findings.length || toolResult.truncated)) researchUncertainties.push('Search was empty or truncated; it cannot establish absence.');
        if (evidence.length + findings.length > context.limits.evidenceItems) stop('exhausted', 'evidence-budget-exhausted');
        for (const finding of findings) {
          const item = record(finding, ['source', 'location', 'safeExcerptRef', 'provenance']);
          const source = record(item.source, ['path', 'revisionDigest', 'boundedExcerpt', 'resultCount', 'truncated']);
          const parsedSource = validateSourceEvidence(source);
          if (
            !parsedSource.ok ||
            !source.resultCount ||
            item.provenance !== ports.provenance ||
            source.revisionDigest !== context.repositorySnapshotDigest ||
            (request.kind === 'read' && source.path !== request.path)
          )
            stop('error', 'invalid-repository-evidence');
          if (source.truncated) researchUncertainties.push('A source excerpt is truncated; uninspected content remains unknown.');
          const location = record(item.location, ['repositoryId', 'snapshotDigest', 'path', 'fileDigest', 'startLine', 'endLine']);
          if (location.path !== source.path || location.snapshotDigest !== source.revisionDigest) stop('conflict', 'evidence-snapshot-conflict');
          let evidenceId = `${input.invocationId}:evidence:${evidence.length + 1}`;
          while (evidence.some(entry => entry.evidence.id === evidenceId)) evidenceId += '-next';
          const candidate = {
            id: evidenceId,
            kind: 'repository',
            sourceRef: `${tool.operation.requestId}:${evidence.length + 1}`,
            contentDigest: sha256Text(parsedSource.value.boundedExcerpt),
            safeExcerptRef: id(item.safeExcerptRef),
            provenance: ports.provenance,
            repository: location,
          };
          const extended = validateIntake(input, { ...currentContext, evidenceRegistry: [...evidenceWindow(evidence, 47).map(item => item.evidence), candidate] });
          if (!extended.ok) stop('error', 'invalid-repository-evidence');
          const added = extended.value.context.evidenceRegistry.at(-1);
          if (!added) stop('error', 'invalid-repository-evidence');
          const admitted = binder.admit(added, context.limits.inputBytes);
          if (!admitted.ok) stop('denied', 'evidence-not-admitted');
          evidence.push(admitted.value);
          registry = evidenceWindow(evidence).map(entry => entry.evidence);
          currentContext = { ...extended.value.context, evidenceRegistry: registry };
          evidenceItems = evidence.length;
        }
      };
      if (real) {
        for (const query of research.initialQueries().slice(0, context.limits.toolCalls)) await retrieve({ kind: 'search', query });
      }
      while (true) {
        if (modelCalls >= context.limits.modelCalls) stop('exhausted', 'call-budget-exhausted');
        if (real && (['inputTokens', 'outputTokens', 'totalTokens', 'costUnits'] as const).some(key => consumed[key] + ceiling[key] > context.limits[key])) stop('exhausted', 'usage-budget-exhausted');
        const payload = {
          ...(real ? { progress: research.progress(context.limits, consumed, modelCalls, toolCalls, evidenceItems, deadline - clock(now)) } : {}),
          role: 'triage' as const,
          invocation: modelInput,
          evidence: evidenceWindow(evidence),
          priorQuestions: intake.value.priorQuestions,
          catalog: context.catalog,
        };
        const { operation, admission } = await guarded('model', payload);
        const reserved = await call(operation, () => ports.reserve(operation, admission, ceiling));
        sharedFailure(reserved);
        const reservation = record(reserved, ['kind', 'reservationRef', 'requestId']);
        if (reservation.kind !== 'reserved' || reservation.requestId !== operation.requestId) stop('conflict', 'reservation-binding');
        const reservationRef = id(reservation.reservationRef);
        let raw: unknown;
        let attempted = false;
        let returned: unknown;
        try {
          raw = await call(operation, async () => {
            attempted = true;
            modelCalls += 1;
            returned = await ports.proposeAssessment(operation, admission, { ...payload, reservationRef });
            return returned;
          });
        } catch (error) {
          raw = error instanceof Stopped && error.status === 'timeout' ? modelTimeout(attempted, returned) : undefined;
        }
        const usage = observedUsage(raw, reservationRef, ceiling, real ? production : undefined);
        let settled: unknown;
        try {
          settled = await bounded(() => ports.settle(operation, reservationRef, usage), timeout);
        } catch {
          stop('uncertain', 'settlement-uncertain');
        }
        checkSettlement(settled, context.accountingRef, usage, raw);
        for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'costUnits'] as const) consumed[key] += usage[key];
        if (remaining() <= 0) stop('timeout', 'deadline-exceeded');
        const response = validateModelResponse(raw, currentContext);
        if (!response.ok) {
          if (real && usage.state === 'settled' && research.correctProposal(response.path, raw)) {
            countBytes(raw, 'output');
            continue;
          }
          stop('error', 'invalid-model-output');
        }
        countBytes(raw, 'output');
        if (isProtectedPayload(response.value)) stop('error', 'protected-model-output');
        if (response.value.kind === 'failure') {
          sharedFailure({ kind: 'failure', status: response.value.status, reasonCode: response.value.reasonCode, eventRef: response.value.eventRef });
          stop('error', 'invalid-model-output');
        }
        if (response.value.kind === 'assessment') {
          if (real && research.needsSource(response.value.proposal, currentContext.evidenceRegistry)) continue;
          const clarified = projectClarification(response.value.proposal, intake.value, currentContext);
          if (!clarified.ok) stop(clarified.reasonCode === 'question-budget-exhausted' ? 'exhausted' : 'error', clarified.reasonCode);
          const projected = projectRecommendation(clarified.value, currentContext);
          if (!projected.ok) stop(projected.reasonCode === 'question-budget-exhausted' ? 'exhausted' : 'error', projected.reasonCode);
          const assessment: Assessment = {
            ...projected.value,
            assessmentId: `${input.invocationId}:assessment`,
            issueId: input.issue.id,
            reportDigest: input.issue.reportDigest,
            repositoryId: context.repositoryId,
            repositorySnapshotDigest: context.repositorySnapshotDigest,
            catalogId: context.catalog.id,
            catalogVersion: context.catalog.version,
            provenance: real ? 'real' : 'mock',
            uncertainties: [...new Set([...projected.value.uncertainties, ...researchUncertainties])],
          };
          questions = assessment.questions.length;
          if (questions) {
            // Validate the complete assessment before making a durable binding request.
            const preview = validateOutcome({ status: 'needs-info', assessment, continuationRef: 'pending', eventRef: 'pending' }, input, currentContext);
            if (!preview.ok) stop('error', 'invalid-model-output');
            sequence += 1;
            const bindingId = `${input.invocationId}:bind:${sequence}`;
            const bindingOperation = { ...operation, operationId: bindingId, requestId: bindingId, deadlineEpochMs: Math.min(deadline, clock(now) + timeout) };
            const bound = await call(bindingOperation, () => ports.bindContinuation(bindingOperation, assessment));
            if (remaining() <= 0) stop('timeout', 'deadline-exceeded');
            sharedFailure(bound);
            const binding = record(bound, ['kind', 'continuationRef']);
            if (binding.kind !== 'bound') stop('error', 'continuation-bind-failed');
            result = { status: 'needs-info', assessment, continuationRef: id(binding.continuationRef), eventRef: 'pending' };
          } else result = { status: 'assessed', assessment, eventRef: 'pending' };
          const checked = validateOutcome(result, input, currentContext);
          if (!checked.ok) stop('error', 'invalid-model-output');
          break;
        }
        await retrieve(response.value.request);
      }
    } catch (error) {
      result = error instanceof Stopped ? failed(error.status, error.code) : failed('error', 'shared-operation-failed');
    }
    try {
      if (successExpired(result)) result = failed('timeout', 'deadline-exceeded');
      const emitted = await bounded(
        () =>
          ports.emitSafeEvent({
            eventId,
            type: 'uc01-assessment',
            outcome: result.status,
            durationMs: Math.max(0, clock(now) - start),
            counts: { modelCalls, toolCalls, evidenceItems, questions },
            configRef,
          }),
        timeout,
      );
      const event = record(emitted, ['eventRef']);
      const final = { ...result, eventRef: id(event.eventRef) };
      const valid = validFinal(final);
      if (successExpired(final)) return failed('timeout', 'deadline-exceeded', final.eventRef);
      if (valid && (final.status === 'assessed' || final.status === 'needs-info')) {
        onCitations?.(registry.filter(entry => final.assessment.evidenceIds.includes(entry.id)));
      }
      return valid ? final : failed('exhausted', 'output-budget-exhausted', final.eventRef);
    } catch {
      return failed('error', 'telemetry-unavailable');
    }
  }
}
