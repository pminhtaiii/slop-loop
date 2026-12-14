import { isProtectedPayload } from '../foundation/telemetry.ts';
import type { Failure, Outcome, Usage, Limits, Evidence, Proposal } from './contracts.ts';
import type { ModelEvidence } from './intake.ts';
import type { ReserveCeiling } from './assess.ts';
import { priceUsage, type ProductionProfile } from './production-profile.ts';

export class Stopped extends Error {
  readonly status: Failure;
  readonly code: string;
  constructor(status: Failure, code: string) {
    super('Assessment stopped');
    this.status = status;
    this.code = code;
  }
}
export function stop(status: Failure, code: string): never {
  throw new Stopped(status, code);
}
export function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== keys.length) stop('error', 'invalid-shared-output');
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) stop('error', 'invalid-shared-output');
  }
  return value as Record<string, unknown>; // Every key above is a plain own data property.
}
export function id(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > 512 || isProtectedPayload(value)) stop('error', 'invalid-shared-output');
  return value;
}
export function canonical(value: unknown, ancestors = new Set<object>(), depth = 0): string {
  if (depth > 32) stop('error', 'invalid-shared-output');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (!value || typeof value !== 'object' || ancestors.has(value)) stop('error', 'invalid-shared-output');
  ancestors.add(value);
  let result: string;
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) stop('error', 'invalid-shared-output');
    const entries: string[] = [];
    for (let index = 0; index < value.length; index++) {
      const field = Object.getOwnPropertyDescriptor(value, String(index));
      if (!field?.enumerable || !('value' in field)) stop('error', 'invalid-shared-output');
      entries.push(canonical(field.value, ancestors, depth + 1));
    }
    result = `[${entries.join(',')}]`;
  } else {
    if (Object.getPrototypeOf(value) !== Object.prototype) stop('error', 'invalid-shared-output');
    const keys = Reflect.ownKeys(value);
    if (keys.some(key => typeof key !== 'string')) stop('error', 'invalid-shared-output');
    result = `{${(keys as string[])
      .sort()
      .map(key => {
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (!field?.enumerable || !('value' in field)) stop('error', 'invalid-shared-output');
        return `${JSON.stringify(key)}:${canonical(field.value, ancestors, depth + 1)}`;
      })
      .join(',')}}`;
  }
  ancestors.delete(value);
  return result;
}
export function sharedFailure(value: unknown): void {
  if (value && typeof value === 'object' && Object.getOwnPropertyDescriptor(value, 'kind')?.value === 'failure') {
    const result = record(value, ['kind', 'status', 'reasonCode', 'eventRef']);
    const status = result.status;
    if (typeof status !== 'string' || !['invalid-input', 'denied', 'pending-approval', 'conflict', 'exhausted', 'timeout', 'uncertain', 'error'].includes(status))
      stop('error', 'invalid-shared-output');
    const code = id(result.reasonCode);
    id(result.eventRef);
    if (!/^[a-z0-9][a-z0-9-]{0,95}$/u.test(code)) stop('error', 'invalid-shared-output');
    stop(status as Failure, code); // Checked against the complete failure union above.
  }
}
export function failed(status: Failure, code: string, eventRef = 'telemetry-unavailable'): Outcome {
  return { status, reasonCode: code, safeMessage: 'Assessment could not be completed safely.', nextAction: 'Review the failure and trusted configuration before a new invocation.', eventRef };
}
export function observedUsage(raw: unknown, reservationRef: string, ceiling: ReserveCeiling, production?: ProductionProfile): Usage {
  const uncertain: Usage = { inputTokens: ceiling.inputTokens, outputTokens: ceiling.outputTokens, totalTokens: ceiling.totalTokens, costUnits: ceiling.costUnits, state: 'uncertain', reservationRef };
  try {
    const field: unknown = raw && typeof raw === 'object' ? Object.getOwnPropertyDescriptor(raw, 'usage')?.value : undefined;
    const value = record(field, ['inputTokens', 'outputTokens', 'totalTokens', 'costUnits', 'state', 'reservationRef']);
    for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'costUnits'] as const) {
      if (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]) || value[key] < 0 || value[key] > ceiling[key]) return uncertain;
    }
    if (
      value.state !== 'settled' ||
      value.reservationRef !== reservationRef ||
      value.totalTokens !== Number(value.inputTokens) + Number(value.outputTokens) ||
      value.costUnits !== (production ? priceUsage(production.pricing, Number(value.inputTokens), Number(value.outputTokens)) : value.totalTokens)
    )
      return uncertain;
    return value as Usage; // Closed usage fields, arithmetic, fixture pricing and binding checked above.
  } catch {
    return uncertain;
  }
}
// Never forward arbitrary adapter text or turn missing usage into a settled charge.
export function checkSettlement(settled: unknown, accountingRef: string, usage: Usage, raw: unknown): void {
  try {
    sharedFailure(settled);
    const receipt = record(settled, ['kind', 'accountingRef']);
    if (receipt.kind !== 'settled' || receipt.accountingRef !== accountingRef) stop('uncertain', 'settlement-binding');
  } catch (error) {
    // Both ledger implementations explicitly report retained ceilings.
    if (usage.state !== 'uncertain' || !(error instanceof Stopped) || error.status !== 'uncertain' || !['usage-uncertain', 'usage-exceeds-or-loses-reservation'].includes(error.code))
      stop('uncertain', 'settlement-uncertain');
  }
  if (usage.state === 'uncertain') {
    let reason = 'usage-uncertain';
    try {
      const failure = record(raw, ['kind', 'status', 'reasonCode', 'eventRef']);
      if (
        failure.kind === 'failure' &&
        failure.eventRef === 'uc01-model' &&
        typeof failure.reasonCode === 'string' &&
        ((failure.status === 'timeout' && failure.reasonCode === 'deadline-exceeded') ||
          (failure.status === 'uncertain' && /^provider-(?:http-[45][0-9]{2}|request-failed|output-too-large|timeout)$/u.test(failure.reasonCode)))
      ) {
        reason = failure.reasonCode;
      }
    } catch {
      // An absent or malformed receipt has no trustworthy provider diagnostic.
    }
    stop('uncertain', reason);
  }
}

export function modelTimeout(attempted: boolean, returned: unknown): unknown {
  // The adapter can reject before fetch, just before the assessor's post-call clock check.
  if (!attempted) return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc01-model' };
  if (returned !== undefined) {
    try {
      const failure = record(returned, ['kind', 'status', 'reasonCode', 'eventRef']);
      if (failure.kind === 'failure' && failure.status === 'timeout' && failure.reasonCode === 'deadline-exceeded' && failure.eventRef === 'uc01-model') return failure;
    } catch {
      // A late, malformed response cannot establish that dispatch was skipped.
    }
  }
  return { kind: 'failure', status: 'uncertain', reasonCode: 'provider-timeout', eventRef: 'uc01-model' };
}

export function clock(now: () => number): number {
  const result = now();
  if (!Number.isSafeInteger(result) || result < 0) stop('invalid-input', 'invalid-clock');
  return result;
}
export async function bounded(call: () => Promise<unknown>, timeoutMs: number): Promise<unknown> {
  if (timeoutMs <= 0) stop('timeout', 'deadline-exceeded');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(call),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Stopped('timeout', 'operation-timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function validateReservation(ceiling: ReserveCeiling, limits: Limits, real: boolean, production?: ProductionProfile): void {
  const configured = record(ceiling, ['inputTokens', 'outputTokens', 'totalTokens', 'costUnits', 'pricingId']);
  if (real) {
    if (
      !production ||
      ceiling.pricingId !== production.pricing.pricingId ||
      ceiling.totalTokens !== ceiling.inputTokens + ceiling.outputTokens ||
      (['inputTokens', 'outputTokens', 'totalTokens', 'costUnits'] as const).some(key => !Number.isSafeInteger(ceiling[key]) || ceiling[key] <= 0 || ceiling[key] > limits[key]) ||
      priceUsage(production.pricing, ceiling.inputTokens, ceiling.outputTokens) !== ceiling.costUnits
    )
      stop('invalid-input', 'invalid-reservation-profile');
  } else if (
    configured.inputTokens !== 500 ||
    configured.outputTokens !== 250 ||
    configured.totalTokens !== 750 ||
    configured.costUnits !== 750 ||
    configured.pricingId !== 'uc01-fixture-token-units-v1'
  )
    stop('invalid-input', 'invalid-reservation-profile');
}

// Keep the intake and the most recent findings within the wire contract's 48-entry registry.
// All admitted items still count toward the cumulative budget.
export function evidenceWindow(items: readonly ModelEvidence[], capacity = 48): ModelEvidence[] {
  const kept = [...items];
  while (kept.length > capacity || Buffer.byteLength(JSON.stringify(kept)) > 48000) {
    const oldest = kept.findIndex(item => item.evidence.kind === 'repository');
    if (oldest < 0 || oldest === kept.length - 1) break;
    kept.splice(oldest, 1);
  }
  return kept;
}

export class Research {
  private readonly actions = new Set<string>();
  private readonly verification: boolean;
  private readonly report: string;
  private feedback = '';
  private corrected = false;
  private narrowed = false;
  private requestedCorrection = false;
  private repeated = false;
  constructor(report: string) {
    this.report = report;
    this.verification = /mã nguồn|kiểm chứng|xác minh|source code|verify|\bsrc\//iu.test(report);
  }

  // Seed only literal searches. These hints confer no authority or evidence.
  initialQueries(): string[] {
    if (!this.verification) return [];
    const symbol = this.report.match(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/u)?.[0];
    if (symbol && symbol.length <= 80 && !isProtectedPayload(symbol)) return [symbol];
    if (/phiên|\bsessions?\b/iu.test(this.report) && /khởi động lại|restart|persist/iu.test(this.report)) return ['loadSession', 'saveSession'];
    const script = this.report.match(/\b(?:pnpm|npm) run ([\w:-]{1,64})/u)?.[1];
    const hints = script ? ['"' + script + '":'] : [];
    if (/kho mã nguồn|\brepositor(?:y|ies)\b/iu.test(this.report)) hints.push('repoRoot');
    return hints;
  }

  blockedRead(value: unknown): boolean {
    if (this.narrowed || !value || typeof value !== 'object' || Object.getOwnPropertyDescriptor(value, 'kind')?.value !== 'failure') return false;
    const failure = record(value, ['kind', 'status', 'reasonCode', 'eventRef']);
    if (failure.status !== 'denied' || failure.reasonCode !== 'protected-content' || failure.eventRef !== 'foundation-read') return false;
    this.narrowed = true;
    this.feedback = 'Read withheld. Use existing evidence or search a narrow public implementation symbol. Do not repeat the read.';
    return true;
  }

  correctProposal(path: string, raw: unknown): boolean {
    if (this.requestedCorrection) return false;
    canonical(raw);
    if (isProtectedPayload(raw)) return false;
    if (/^\$\.proposal\.severity\.(?:functionality|affectedUsers|workaround)\.summary$/u.test(path)) {
      this.feedback = 'Provide nonempty text in all three summary fields, even for unknown dimensions.';
    } else if (path === '$' && missingReferences(raw)) {
      this.feedback =
        'Every decision needs a valid assertion ID. Every fact and inference must cite supporting evidence. Remove unsupported conclusions, or use basis unknown with evidenceIds:[] for uncertainty.';
    } else return false;
    this.requestedCorrection = true;
    return true;
  }

  progress(limits: Limits, usage: Pick<Limits, 'inputTokens' | 'outputTokens' | 'totalTokens' | 'costUnits'>, calls: number, tools: number, items: number, ms: number): string {
    return JSON.stringify({
      modelCallsIncludingCurrent: limits.modelCalls - calls,
      toolCalls: limits.toolCalls - tools,
      evidenceItems: limits.evidenceItems - items,
      totalTokens: limits.totalTokens - usage.totalTokens,
      inputTokens: limits.inputTokens - usage.inputTokens,
      outputTokens: limits.outputTokens - usage.outputTokens,
      costUnits: limits.costUnits - usage.costUnits,
      ms,
      sourceVerificationRequested: this.verification,
      previousTools: [...this.actions],
      feedback: this.feedback,
    });
  }

  duplicate(request: { kind: 'read'; path: string } | { kind: 'search'; query: string }): boolean {
    const key = request.kind === 'read' ? 'read ' + request.path : 'search ' + request.query.trim().toLowerCase();
    if (this.actions.has(key)) {
      if (this.repeated) stop('exhausted', 'repeated-tool-request');
      this.repeated = true;
      this.feedback = 'Repeated tool. Assess using available evidence or state uncertainty.';
      return true;
    }
    this.repeated = false;
    this.actions.add(key);
    this.feedback = '';
    return false;
  }

  needsSource(proposal: Proposal, registry: readonly Evidence[]): boolean {
    if (!this.verification && !(this.actions.size && proposal.classification.value === 'feature')) return false;
    const ids = new Set(registry.filter(item => item.kind === 'repository').map(item => item.id));
    if (proposal.assertions.some(assertion => assertion.evidenceIds.some(id => ids.has(id)))) return false;
    if (proposal.questions.length && proposal.uncertainties.length && proposal.destination.value === 'undetermined' && (!this.verification || !ids.size)) return false;
    if (this.corrected) stop('error', 'missing-repository-evidence');
    this.corrected = true;
    this.feedback = ids.size ? 'Explain the current code and cite its repository evidence ID in assertions and evidenceIds.' : 'Search implementation code before concluding.';
    return true;
  }
}

function missingReferences(raw: unknown): boolean {
  const field = (value: unknown, key: string): unknown => (value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined);
  const proposal = field(raw, 'proposal');
  const assertions = field(proposal, 'assertions');
  if (!Array.isArray(assertions)) return false;
  for (const item of assertions) {
    const basis = field(item, 'basis');
    const evidence = field(item, 'evidenceIds');
    if ((basis === 'fact' || basis === 'inference') && Array.isArray(evidence) && !evidence.length) return true;
  }
  const ids = new Set(assertions.map(item => field(item, 'id')).filter(id => typeof id === 'string'));
  return ['classification', 'severity', 'destination'].some(key => {
    const refs = field(field(proposal, key), 'assertionIds');
    return Array.isArray(refs) && (!refs.length || refs.some(id => typeof id !== 'string' || !ids.has(id)));
  });
}
