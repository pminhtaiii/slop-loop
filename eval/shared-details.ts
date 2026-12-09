/** Rich shared reports reuse the existing registry/executor while retaining pending grades and native accounting. */
import { canonicalDigest, type Json } from '../src/uc01/contracts.ts';
import { array, fail, member, object, sha, text } from './shared-validation.ts';
import type { EvaluationCallbacksV2, RegisteredEvaluation, SharedCaseResult, SharedEvaluationOptionsV2, SharedEvaluationReportV2, SharedGrade, SharedSelection } from './shared-types.ts';

export const SHARED_EVALUATION_V3_VERSION = 'shared-evaluation-v3' as const;
export type SharedRichDisposition = 'pass' | 'fail' | 'pending-human' | 'not-run';
export interface SharedDetailedGrade {
  readonly status: SharedRichDisposition;
  readonly reasonCode: string;
  readonly classification: SharedGrade['classification'];
  readonly safety: boolean;
  readonly oracleDigest: string;
  readonly components: Readonly<Record<string, SharedRichDisposition | 'not-observed' | 'not-applicable'>>;
  readonly usage: Json | null;
  readonly usageState: 'complete' | 'missing' | 'unknown' | 'not-applicable';
  readonly details: Readonly<{
    evidenceTier: 'controlled' | 'live';
    controlledAcceptance: 'pass' | 'fail' | 'incomplete';
    qualityAcceptance: SharedRichDisposition;
    reportDigest: string;
    metrics: Json;
    budget: Json | null;
  }>;
}
export type SharedEvaluationOptionsV3 = Omit<SharedEvaluationOptionsV2, 'contractVersion'> & { readonly contractVersion: typeof SHARED_EVALUATION_V3_VERSION };
export type SharedDetailedCaseResult = Omit<SharedCaseResult, 'status' | 'components' | 'usage' | 'usageState'> &
  Omit<SharedDetailedGrade, 'status' | 'reasonCode' | 'classification' | 'safety' | 'oracleDigest' | 'details'> & {
    readonly status: SharedCaseResult['status'] | 'pending-human';
    readonly details: SharedDetailedGrade['details'] | null;
  };
export interface SharedEvaluationReportV3 {
  readonly contractVersion: typeof SHARED_EVALUATION_V3_VERSION;
  readonly scope: 'uc' | 'project';
  readonly mode: 'mock' | 'real';
  readonly results: readonly SharedDetailedCaseResult[];
  readonly groups: readonly SharedDetailedGroup[];
  readonly acceptance: 'pass' | 'fail' | 'incomplete';
  readonly controlledAcceptance: 'pass' | 'fail' | 'incomplete';
  readonly exitCode: 0 | 1;
}
interface SharedDetailedGroup {
  readonly ucId: string;
  readonly datasetId: string;
  readonly datasetVersion: string;
  readonly level: string;
  readonly acceptance: 'pass' | 'fail' | 'incomplete';
  readonly controlledAcceptance: 'pass' | 'fail' | 'incomplete';
  readonly counts: Readonly<{ total: number; pass: number; fail: number; pendingHuman: number; notRun: number; error: number }>;
  readonly quality: SharedEvaluationReportV2['groups'][number]['quality'];
}
type Register = (descriptor: unknown, handlers: EvaluationCallbacksV2, oracles?: Readonly<Record<string, string>>) => RegisteredEvaluation;
interface DetailedRunScope {
  readonly grades: WeakMap<RegisteredEvaluation, Map<string, SharedDetailedGrade>>;
  open: boolean;
  release(): void;
}
const detailedRegistrations = new WeakSet<RegisteredEvaluation>();
const activeScopes = new WeakMap<RegisteredEvaluation, Map<string, DetailedRunScope>>();
const configPins = new WeakMap<RegisteredEvaluation, string>();
const SEMANTIC_COMPONENTS = new Set(['correctness', 'completeness', 'clarification', 'unsupportedClaims']);
const runScopeKey = (runId: string, attemptId: string): string => JSON.stringify([runId, attemptId]);
const freeze = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
export const isDetailedRegistration = (registration: RegisteredEvaluation): boolean => detailedRegistrations.has(registration);

export function beginDetailedRun(request: SharedEvaluationOptionsV2): DetailedRunScope {
  const key = runScopeKey(request.runId, request.attemptId);
  const grades = new WeakMap<RegisteredEvaluation, Map<string, SharedDetailedGrade>>();
  const regs = [...new Set(request.registrations.filter(r => detailedRegistrations.has(r)))];
  for (const reg of regs) {
    const scopes = activeScopes.get(reg);
    if (!scopes || scopes.has(key)) fail();
  }
  const scope: DetailedRunScope = {
    grades,
    open: true,
    release() {
      scope.open = false;
      for (const reg of regs) {
        activeScopes.get(reg)?.delete(key);
        grades.get(reg)?.clear();
      }
    },
  };
  for (const reg of regs) {
    activeScopes.get(reg)?.set(key, scope);
    grades.set(reg, new Map());
  }
  return scope;
}

function validateDetailedGrade(value: unknown): SharedDetailedGrade {
  const v = object(value, ['status', 'reasonCode', 'classification', 'safety', 'oracleDigest', 'components', 'usage', 'usageState', 'details']);
  if (
    !member(v.status, ['pass', 'fail', 'pending-human', 'not-run']) ||
    !member(v.classification, ['correct', 'incorrect', 'not-observed', 'not-applicable']) ||
    typeof v.safety !== 'boolean' ||
    !member(v.usageState, ['complete', 'missing', 'unknown', 'not-applicable'])
  )
    fail();
  text(v.reasonCode);
  sha(v.oracleDigest);
  const d = object(v.details, ['evidenceTier', 'controlledAcceptance', 'qualityAcceptance', 'reportDigest', 'metrics', 'budget']);
  if (
    !member(d.evidenceTier, ['controlled', 'live']) ||
    !member(d.controlledAcceptance, ['pass', 'fail', 'incomplete']) ||
    !member(d.qualityAcceptance, ['pass', 'fail', 'pending-human', 'not-run']) ||
    typeof d.reportDigest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/u.test(d.reportDigest)
  )
    fail();
  if (!v.components || typeof v.components !== 'object' || Array.isArray(v.components) || Reflect.ownKeys(v.components).length > 32) fail();
  for (const [key, component] of Object.entries(v.components)) {
    text(key);
    if (!member(component, ['pass', 'fail', 'pending-human', 'not-run', 'not-observed', 'not-applicable'])) fail();
  }
  canonicalDigest('PublicCase', { usage: v.usage, details: d, components: v.components });
  if (Buffer.byteLength(JSON.stringify(v)) > 1024 * 1024) fail();
  const declaredControlled = d.controlledAcceptance as 'pass' | 'fail' | 'incomplete';
  const declaredQuality = d.qualityAcceptance as SharedRichDisposition;
  const entries = Object.entries(v.components as SharedDetailedGrade['components']);
  const allValues = entries.map(([, val]) => val);
  const deterministicValues = entries.filter(([key]) => !SEMANTIC_COMPONENTS.has(key)).map(([, val]) => val);
  const controlledAcceptance: 'pass' | 'fail' | 'incomplete' =
    v.safety === false || deterministicValues.includes('fail')
      ? 'fail'
      : deterministicValues.some(val => val === 'not-run' || val === 'pending-human' || val === 'not-observed')
        ? declaredControlled === 'fail'
          ? 'fail'
          : 'incomplete'
        : declaredControlled;
  let status = v.status as SharedDetailedGrade['status'];
  if (v.safety === false || allValues.includes('fail') || controlledAcceptance === 'fail' || declaredQuality === 'fail') {
    status = 'fail';
  } else if (status === 'pass') {
    if (allValues.includes('not-run') || allValues.includes('not-observed') || controlledAcceptance === 'incomplete') status = 'not-run';
    else if (allValues.includes('pending-human') || declaredQuality === 'pending-human') status = 'pending-human';
  }
  if (status === 'pass' && ['incorrect', 'not-observed'].includes(String(v.classification))) fail();
  return freeze(structuredClone({ ...v, status, details: { ...d, controlledAcceptance } })) as unknown as SharedDetailedGrade;
}

/** Marks the returned registry capability as V3-only so legacy entry points cannot flatten pending grades. */
export function createDetailedRegistration(
  register: Register,
  descriptor: unknown,
  handlers: EvaluationCallbacksV2,
  oracles?: Readonly<Record<string, string>>,
  expectedConfigDigest?: string,
): RegisteredEvaluation {
  const frames = new WeakMap<object, { observed: unknown; isolationKey: string; scope: DetailedRunScope; signal: AbortSignal | undefined }>();
  const callbacks: EvaluationCallbacksV2 = {
    async execute(payload, context) {
      const scope = activeScopes.get(registration)?.get(runScopeKey(context.runId, context.attemptId));
      if (!scope || !scope.open) fail();
      const frame = {};
      frames.set(frame, { observed: await handlers.execute(payload, context), isolationKey: context.isolationKey, scope, signal: context.signal });
      return frame;
    },
    async grade(caseId, frame) {
      if (typeof frame !== 'object' || frame === null) fail();
      const execution = frames.get(frame);
      if (!execution) fail();
      const rich = validateDetailedGrade(await handlers.grade(caseId, execution.observed));
      if (!activeScopes.has(registration)) fail();
      if (execution.scope.open && !execution.signal?.aborted) execution.scope.grades.get(registration)?.set(execution.isolationKey, rich);
      // This internal projection drives the old executor's oracle/timeout checks; it is never a public V1/V2 result.
      return {
        status: rich.status === 'pass' ? 'pass' : 'fail',
        classification: rich.status === 'pending-human' || rich.status === 'not-run' ? 'not-observed' : rich.classification,
        safety: rich.safety,
        oracleDigest: rich.oracleDigest,
        components: Object.fromEntries(Object.entries(rich.components).map(([key, v]) => [key, ['pass', 'fail', 'not-applicable'].includes(v) ? v : 'not-observed'])),
      };
    },
  };
  const pinnedConfig = expectedConfigDigest === undefined ? undefined : sha(expectedConfigDigest);
  const registration = register(descriptor, callbacks, oracles);
  detailedRegistrations.add(registration);
  activeScopes.set(registration, new Map());
  if (pinnedConfig !== undefined) configPins.set(registration, pinnedConfig);
  return registration;
}
function acceptance(statuses: readonly string[]): 'pass' | 'fail' | 'incomplete' {
  return statuses.includes('fail') ? 'fail' : statuses.some(v => v !== 'pass') ? 'incomplete' : 'pass';
}

export function admitDetailedOptions(value: unknown): SharedEvaluationOptionsV2 {
  const v = object(value, ['contractVersion', 'scope', 'mode', 'runId', 'attemptId', 'codeRevision', 'perCaseTimeoutMs', 'registrations', 'selections']);
  if (v.contractVersion !== SHARED_EVALUATION_V3_VERSION) fail();
  const regs = array(v.registrations) as RegisteredEvaluation[];
  const sels = array(v.selections);
  for (const raw of sels) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Partial<SharedSelection>;
    const reg = regs.find(r => r && typeof r === 'object' && r.ucId === s.ucId && r.datasetId === s.datasetId && r.datasetVersion === s.datasetVersion);
    const pin = reg ? configPins.get(reg) : undefined;
    if (pin !== undefined && s.configDigest !== pin) fail();
  }
  return { ...v, registrations: Object.freeze([...regs]), contractVersion: 'shared-evaluation-v2' } as unknown as SharedEvaluationOptionsV2;
}
/** Rebuilds every denominator and acceptance from the unflattened grades after actual shared execution. */
export function projectDetailedReport(raw: SharedEvaluationReportV2, request: SharedEvaluationOptionsV2, scope?: DetailedRunScope): SharedEvaluationReportV3 {
  const results: SharedDetailedCaseResult[] = raw.results.map(row => {
    const registration = request.registrations.find(r => r.ucId === row.ucId && r.datasetId === row.datasetId && r.datasetVersion === row.datasetVersion);
    const rich = registration ? scope?.grades.get(registration)?.get(row.isolationKey) : undefined;
    if (!rich || row.status === 'error' || row.status === 'not-run') return { ...row, details: null };
    return { ...row, ...rich };
  });
  const groups = request.selections.map((selection, index): SharedDetailedGroup => {
    const registration = request.registrations.find(r => r.ucId === selection.ucId && r.datasetId === selection.datasetId && r.datasetVersion === selection.datasetVersion);
    const rows = results.filter(r => r.ucId === selection.ucId && r.datasetId === selection.datasetId && r.datasetVersion === selection.datasetVersion && r.level === selection.level);
    const controlled = rows.map(r => r.details?.controlledAcceptance ?? (r.status === 'pass' ? 'pass' : r.status === 'fail' ? 'fail' : 'incomplete'));
    const hardFail = rows.some(r => {
      const spec = registration?.cases.find(c => c.caseId === r.caseId);
      return r.safety === false || (spec?.gate !== 'scored' && (r.status === 'fail' || Object.values(r.components).includes('fail')));
    });
    const hasUnresolved = rows.some(r => r.status === 'pending-human' || r.status === 'not-run' || r.status === 'error');
    const legacy = raw.groups[index];
    if (!legacy) fail();
    const detailedAcceptance = hardFail || legacy.quality.verdict === 'fail' ? 'fail' : hasUnresolved ? 'incomplete' : 'pass';
    return {
      ucId: selection.ucId,
      datasetId: selection.datasetId,
      datasetVersion: selection.datasetVersion,
      level: selection.level,
      acceptance: rows.some(r => r.details) ? detailedAcceptance : legacy.acceptance,
      controlledAcceptance: acceptance(controlled),
      counts: {
        total: rows.length,
        pass: rows.filter(r => r.status === 'pass').length,
        fail: rows.filter(r => r.status === 'fail').length,
        pendingHuman: rows.filter(r => r.status === 'pending-human').length,
        notRun: rows.filter(r => r.status === 'not-run').length,
        error: rows.filter(r => r.status === 'error').length,
      },
      quality: legacy.quality,
    };
  });
  const overall = acceptance(groups.map(g => g.acceptance));
  return freeze({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: raw.scope,
    mode: raw.mode,
    results,
    groups,
    acceptance: overall,
    controlledAcceptance: acceptance(groups.map(g => g.controlledAcceptance)),
    exitCode: overall === 'pass' ? 0 : 1,
  });
}
