import { isProtectedPayload } from '../foundation/telemetry.ts';
import type { AssessmentPorts, ReserveCeiling, SafeEvent } from './assessment-ports.ts';
import { composeIssueAssessor, COMPOSITION_VERSION, type AdapterDelivery, type CompositionResult } from './compose.ts';
import type { Limits } from './contracts.ts';
import type { Pricing, ProductionBinding, ProductionProfile } from './production-profile.ts';
import { getTrustedUC01ModelDelivery } from './real-model.ts';
import { createUC01RealRepositoryAdapter } from './real-repository.ts';
import {
  createUC01DurableAccountingAdapter,
  createUC01DurableContinuationAdapter,
  createUC01PolicyGuardAdapter,
  createUC01ProductionPolicyAdapter,
  isTrustedUC01AccountingAdapter,
  isTrustedUC01ContinuationAdapter,
  isTrustedUC01PolicyAdapter,
  UC01_DEFAULT_REVISION,
  type UC01PolicyGuardOptions,
} from './real-adapters.ts';

const TRUSTED_TELEMETRY_DELIVERIES = new WeakMap<Pick<AssessmentPorts, 'emitSafeEvent'>, { readonly emitSafeEvent: AssessmentPorts['emitSafeEvent'] }>();

export function createUC01SafeTelemetryAdapter(sink?: (event: SafeEvent) => void): Pick<AssessmentPorts, 'emitSafeEvent'> {
  const telAdapter: Pick<AssessmentPorts, 'emitSafeEvent'> = Object.freeze({
    async emitSafeEvent(event: SafeEvent): Promise<unknown> {
      if (!isProtectedPayload(event)) {
        sink?.(event);
      }
      return { eventRef: event.eventId };
    },
  });
  TRUSTED_TELEMETRY_DELIVERIES.set(telAdapter, { emitSafeEvent: telAdapter.emitSafeEvent });
  return telAdapter;
}

export function isTrustedUC01TelemetryAdapter(adapter: Pick<AssessmentPorts, 'emitSafeEvent'>): boolean {
  return TRUSTED_TELEMETRY_DELIVERIES.get(adapter)?.emitSafeEvent === adapter.emitSafeEvent && Object.isFrozen(adapter);
}

export interface UC01ProductionAssessorOptions {
  readonly binding: ProductionBinding;
  readonly catalogDigest: string;
  readonly limits: Limits;
  readonly pricing: Pricing;
  readonly ceiling: ReserveCeiling;
  readonly report?: string | undefined;
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly modelAdapter: Pick<AssessmentPorts, 'proposeAssessment'>;
  readonly policyOptions?: UC01PolicyGuardOptions | undefined;
  readonly telemetrySink?: ((event: SafeEvent) => void) | undefined;
  readonly excerptStore?: Map<string, string> | undefined;
  readonly verifySnapshot?: (() => Promise<boolean>) | undefined;
  readonly snapshotManifest?: ReadonlyMap<string, string> | undefined;
  readonly snapshotHasOmittedFiles?: boolean | undefined;
  readonly snapshotOmittedFiles?: ReadonlySet<string> | undefined;
  readonly now?: (() => number) | undefined;
}

export function createUC01ProductionAssessor(options: UC01ProductionAssessorOptions): CompositionResult {
  const profile: ProductionProfile = {
    profileId: 'uc01-production-v1',
    binding: options.binding,
    catalogDigest: options.catalogDigest,
    limits: options.limits,
    pricing: options.pricing,
  };
  const effectiveVerifySnapshot = options.verifySnapshot ?? options.policyOptions?.verifySnapshot;
  const policy = options.policyOptions?.allow
    ? createUC01PolicyGuardAdapter({ ...options.policyOptions, ...(effectiveVerifySnapshot === undefined ? {} : { verifySnapshot: effectiveVerifySnapshot }) })
    : createUC01ProductionPolicyAdapter({ verifySnapshot: effectiveVerifySnapshot });
  const accounting = createUC01DurableAccountingAdapter({ storeRoot: options.storeRoot, now: options.now, maxTokensPerTask: options.limits.totalTokens, maxCostPerTask: options.limits.costUnits });
  const repository = createUC01RealRepositoryAdapter({
    repoRoot: options.repoRoot,
    repositoryId: options.binding.repositoryId,
    snapshotDigest: options.binding.repositorySnapshotDigest,
    excerptStore: options.excerptStore,
    verifySnapshot: effectiveVerifySnapshot,
    report: options.report,
    snapshotManifest: options.snapshotManifest,
    snapshotHasOmittedFiles: options.snapshotHasOmittedFiles,
    snapshotOmittedFiles: options.snapshotOmittedFiles,
  });
  const continuation = createUC01DurableContinuationAdapter(options.storeRoot);
  const telemetry = createUC01SafeTelemetryAdapter(options.telemetrySink);

  const modelDelivery = getTrustedUC01ModelDelivery(options.modelAdapter);
  const hasVerifiedSnapshot = Boolean(effectiveVerifySnapshot && options.snapshotManifest);
  const policyTrusted = isTrustedUC01PolicyAdapter(policy);
  const acctTrusted = isTrustedUC01AccountingAdapter(accounting);
  const contTrusted = isTrustedUC01ContinuationAdapter(continuation);
  const telTrusted = isTrustedUC01TelemetryAdapter(telemetry);

  const registry: readonly AdapterDelivery[] = [
    {
      id: 'uc05-policy-real',
      component: 'policy',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: policyTrusted ? 'real' : 'mock',
      capabilities: ['bound-action-policy', 'current-snapshot', 'cumulative-operation-limits'],
      evidenceRef: policyTrusted ? 'uc05-policy-v02' : 'controlled-policy-callback',
      adapter: policy,
    },
    {
      id: 'uc04-accounting-real',
      component: 'accounting',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: acctTrusted ? 'real' : 'mock',
      capabilities: ['durable-task-run-reservation', 'uncertain-ceiling-retained', 'restart-reconciliation'],
      evidenceRef: acctTrusted ? 'uc04-durable-accounting' : 'unregistered-accounting-adapter',
      adapter: accounting,
    },
    {
      id: 'uc01-model-real',
      component: 'model',
      contractVersion: 'uc01-consumer-v1',
      revision: modelDelivery?.revision ?? UC01_DEFAULT_REVISION,
      provenance: modelDelivery?.provenance ?? 'mock',
      capabilities: ['triage-role', 'bounded-provider-dispatch', 'usage-and-pricing'],
      evidenceRef: modelDelivery?.evidenceRef ?? 'unregistered-model-adapter',
      adapter: options.modelAdapter,
    },
    {
      id: 'foundation-repo-real',
      component: 'repository',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: hasVerifiedSnapshot ? 'real' : 'mock',
      capabilities: ['guarded-read-search', 'verified-locators', 'protected-content'],
      evidenceRef: hasVerifiedSnapshot ? 'foundation-guarded-read' : 'unverified-repository-snapshot',
      adapter: repository,
    },
    {
      id: 'uc04-continuation-real',
      component: 'continuation',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: contTrusted ? 'real' : 'mock',
      capabilities: ['durable-immutable-binding'],
      evidenceRef: contTrusted ? 'uc04-durable-continuation' : 'unregistered-continuation-adapter',
      adapter: continuation,
    },
    {
      id: 'foundation-telemetry-real',
      component: 'telemetry',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: telTrusted ? 'real' : 'mock',
      capabilities: ['sanitized-events'],
      evidenceRef: telTrusted ? 'foundation-safe-telemetry' : 'unregistered-telemetry-adapter',
      adapter: telemetry,
    },
    {
      id: 'uc01-excerpts-real',
      component: 'excerpts',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: 'real',
      capabilities: ['digest-bound-excerpts'],
      evidenceRef: 'uc01-excerpt-admission',
      adapter: repository,
    },
  ];

  return composeIssueAssessor(
    {
      version: COMPOSITION_VERSION,
      selected: {
        policy: 'uc05-policy-real',
        accounting: 'uc04-accounting-real',
        model: 'uc01-model-real',
        repository: 'foundation-repo-real',
        continuation: 'uc04-continuation-real',
        telemetry: 'foundation-telemetry-real',
        excerpts: 'uc01-excerpts-real',
      },
      profile,
      ceiling: options.ceiling,
    },
    registry,
    options.now,
  );
}
