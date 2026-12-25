/** The trusted host retains authorization, execution budgets and unsettled operations. */
import { capture, type RepairInput } from './studio-local-capture.ts';
import { discoverChecks, type CheckRecipe } from './studio-local-checks.ts';
import type { LocalProjects } from './studio-local-projects.ts';

export interface CheckRequest {
  readonly key: string;
  readonly input: RepairInput;
  readonly recipe: CheckRecipe;
}
export type PartialBaseline = { readonly status: 'passed' | 'assertions-failed'; readonly collected: number } | { readonly status: 'startup' | 'unknown' };
export interface BaselineOwner {
  readonly timeoutMs: number;
  readonly admit: (request: CheckRequest, signal: AbortSignal) => Promise<'docker' | 'denied' | 'held' | { readonly run: () => Promise<PartialBaseline> }>;
}
type Receipt = { status: 'runnable'; recipe: CheckRecipe; outcome: 'passed' | 'assertions-failed' } | { status: 'held'; reason: string };
type Project = Parameters<typeof capture>[0];
type Validate = (key: string, project: Project, current: () => boolean, choice?: CheckRecipe) => Promise<Receipt>;
function hold(reason: string): Receipt {
  return { status: 'held', reason };
}

async function execute(owner: BaselineOwner, request: CheckRequest, current: () => boolean, signal: AbortSignal): Promise<Receipt> {
  const granted = await owner.admit(request, signal);
  if (signal.aborted) return hold('unknown');
  if (granted === 'docker' || granted === 'denied' || granted === 'held') return hold(granted);
  if (!current()) return hold('unknown');
  const result = await granted.run();
  if (result.status === 'passed' || result.status === 'assertions-failed') {
    if (!Number.isSafeInteger(result.collected) || result.collected <= 0) return hold('empty');
    return { status: 'runnable', recipe: request.recipe, outcome: result.status };
  }
  return hold(result.status === 'startup' ? 'startup' : 'unknown');
}

async function bounded(owner: BaselineOwner, request: CheckRequest, current: () => boolean): Promise<Receipt> {
  const timeout = owner.timeoutMs;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 120000) return hold('denied');
  const cancel = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Receipt>(resolve => {
    timer = setTimeout(() => {
      cancel.abort();
      resolve(hold('unknown'));
    }, timeout);
  });
  try {
    return await Promise.race([execute(owner, request, current, cancel.signal), deadline]);
  } catch {
    return hold('unknown');
  } finally {
    clearTimeout(timer);
  }
}

export function readiness(host: LocalProjects): Validate {
  const receipts = new Map<string, { choice: CheckRecipe | undefined; pending: Promise<Receipt> }>();
  const active = new Set<string>();
  const validate: Validate = async (key, project, current, choice) => {
    const input = await capture(project, host.capture, current);
    if (!input) return hold('missing');
    const checks = discoverChecks(input.files, host.checkCatalog ?? []);
    const recipe = checks.status === 'conflict' ? choice : checks.candidates[0]?.recipe;
    if (!recipe) return hold(checks.status === 'conflict' ? 'conflict' : 'no-check');
    if (choice && checks.status !== 'conflict') return hold('changed');
    if (!host.baseline) return hold('docker');
    if (!current()) return hold('unavailable');
    return bounded(host.baseline, Object.freeze({ key, input, recipe }), current);
  };
  return async (key, project, current, choice) => {
    const existing = receipts.get(key);
    if (existing) return choice === existing.choice ? existing.pending : hold('changed');
    if (active.has(project.id)) return hold('held');
    if (receipts.size >= 64) return hold('capacity');
    active.add(project.id);
    const pending = validate(key, project, current, choice)
      .catch(() => hold('unavailable'))
      .then(result => {
        if (result.status !== 'held' || result.reason !== 'unknown') active.delete(project.id);
        return result;
      });
    receipts.set(key, { choice, pending });
    return pending;
  };
}
