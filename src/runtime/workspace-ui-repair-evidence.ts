/** Pilot-only proof projection for a dedicated, single-operator Studio activity registry. */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03/identity.ts';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { idOf, intOf, isObj, txt } from './workspace-ui-repair-request.ts';
import { permitted } from './studio-extraction.ts';

type OwnerView = Record<string, unknown>;
interface PilotReceipt {
  readonly experimentDigest: string;
  readonly requiredApprovals: 'approved' | 'missing';
  readonly targeted: 'pass' | 'fail';
  readonly requiredRegressions: 'pass' | 'fail';
  readonly review: 'accepted' | 'missing';
}
type Lookup = (experimentId: string) => PilotReceipt | undefined;
const pilots = new WeakMap<WorkspaceActivityRegistry, { lookup: Lookup; seen: Map<string, { version: number; digest: string }> }>();

/**
 * Inject a trusted current-receipt lookup before starting an isolated pilot server.
 * The owner binds all required approvals, checks and review to the canonical digest
 * of the complete experiment view, including patch, version and check set. Never
 * derive receipts from chat, the HTTP request or the display milestones.
 */
export function enablePilotRepairEvidence(activity: WorkspaceActivityRegistry, lookup: Lookup): void {
  pilots.set(activity, { lookup, seen: new Map() });
}

const confirmed = 'Delivery confirmed';
const clarificationPending = 'Repair paused for clarification. Inspect the original run before starting another repair.';
export function pilotClarification(view: OwnerView): string | undefined {
  if (view['status'] !== 'waiting-info' || view['pilotEvidence'] !== clarificationPending) return;
  const clarification = view['workflowClarification'];
  const questions = isObj(clarification) ? clarification['questions'] : undefined;
  if (!Array.isArray(questions) || !questions.length || questions.length > 4) return;
  const texts = questions.map(q => (isObj(q) ? permitted(q['text']) : undefined));
  if (texts.some(text => !text)) return;
  return txt(texts.join('\n'), 4096);
}
function explanation(exp: OwnerView, lookup: Lookup, digest: string): string {
  const ms: unknown[] = Array.isArray(exp['milestones']) ? exp['milestones'] : [];
  let baseline = false,
    approved = false,
    patched = false,
    verified = false,
    reviewed = false,
    delivered = false;
  let reason = 'No baseline recorded. Inspect the original run.';
  for (const m of ms) {
    if (!isObj(m)) return 'Invalid history. Reload owner state.';
    const ok = m['outcome'] === 'success';
    switch (m['kind']) {
      case 'investigation_completed':
        baseline = ok && m['summary'] === 'Baseline reproduced and test protection digest computed';
        approved = patched = verified = reviewed = delivered = false;
        reason = baseline ? 'Defect reproduced. Inspect plan approval.' : 'Defect not reproduced. Check the baseline and reproduction steps.';
        break;
      case 'plan_proposed':
      case 'plan_approved':
      case 'plan_rejected':
      case 'replan_triggered':
        approved = baseline && ok && m['kind'] === 'plan_approved';
        patched = verified = reviewed = delivered = false;
        if (baseline) reason = approved ? 'Plan approved. No patch confirmed. Check the repair host before retrying.' : 'Defect reproduced. Inspect plan approval.';
        break;
      case 'patch_applied':
        patched = approved && ok;
        verified = reviewed = delivered = false;
        if (patched) reason = 'Patch applied. Verify targeted and regression checks for this patch.';
        break;
      case 'verification_completed':
        verified = patched && ok && m['summary'] === 'All verification checks passed';
        reviewed = delivered = false;
        if (patched)
          reason = verified
            ? 'Checks passed. Review missing. Inspect the current review.'
            : m['outcome'] === 'failure'
              ? 'Checks failed. Inspect the failing checks.'
              : 'Verification incomplete. Inspect the check results.';
        break;
      case 'review_completed':
        reviewed = verified && ok && m['summary'] === 'Reviewer accepted patch';
        delivered = false;
        if (verified) reason = reviewed ? 'Review accepted. Inspect the terminal owner result.' : 'Review not accepted. Inspect findings.';
        break;
      case 'task_failed':
        return reason;
      case 'task_completed':
        delivered = reviewed && ok && m['summary'] === 'Task completed with current evidence';
        break;
      default:
        if (m['kind'] !== 'task_started' || m !== ms[0]) return 'Interrupted or conflicting history. Reload owner state.';
    }
  }
  if (exp['status'] === 'waiting-approval') return 'Approval pending. Inspect the exact action before continuing. ' + reason;
  if (exp['status'] === 'waiting-info') return clarificationPending;
  if (!delivered || exp['status'] !== 'completed') return reason;
  let receipt: PilotReceipt | undefined;
  try {
    receipt = lookup(String(exp['id']));
  } catch {
    return 'Receipt unavailable. Reload owner state before continuing.';
  }
  const source = exp['submission'];
  if (
    !receipt ||
    !idOf(exp['taskId']) ||
    !idOf(exp['runId']) ||
    !intOf(exp['version'], 1) ||
    !isObj(source) ||
    !idOf(source['repositoryId']) ||
    !idOf(source['checkSetId']) ||
    receipt.experimentDigest !== digest
  )
    return 'Receipt missing or stale. Reload owner state before continuing.';
  if (receipt.requiredApprovals !== 'approved' || receipt.targeted !== 'pass' || receipt.requiredRegressions !== 'pass' || receipt.review !== 'accepted')
    return 'Receipt incomplete. Inspect approvals, targeted checks, regressions and review.';
  return confirmed;
}

type Accept = (id: string, version: number | undefined, exp: OwnerView) => boolean;

/** A distinct copy signals that both HTTP and activity can use one admitted pilot answer. */
export function answerView(activity: WorkspaceActivityRegistry, exp: OwnerView, accept?: Accept): OwnerView | undefined {
  if (!pilots.has(activity)) return exp;
  const view = { ...exp };
  return admitView(activity, view, accept) ? view : undefined;
}

/** Validate raw owner state after identity checks, then annotate only the admitted display view. */
export function admitView(activity: WorkspaceActivityRegistry, exp: OwnerView, accept?: Accept): boolean {
  const id = String(exp['id']);
  const accepted = !accept || accept(id, intOf(exp['version'], 0), exp);
  const pilot = pilots.get(activity);
  if (!pilot || !('status' in exp)) return accepted;
  const version = intOf(exp['version'], 1);
  const prior = pilot.seen.get(id);
  const digest = computeCanonicalSha256(exp);
  // A disputed version cannot become current again through replay.
  if (prior && prior.version === version && prior.digest !== digest) prior.digest = '';
  if (!accepted) return false;
  // Keep a bounded version floor for the pilot lifetime. Never evict a known
  // experiment to accept a replay whose history can no longer be checked.
  const stale = !version || (prior ? prior.version > version || (prior.version === version && prior.digest !== digest) : pilot.seen.size >= 128);
  if (!stale && version) pilot.seen.set(id, { version, digest });
  const reason = stale ? 'Receipt missing or stale. Reload owner state before continuing.' : explanation(exp, pilot.lookup, digest);
  exp['pilotEvidence'] = reason;
  if (exp['status'] === 'completed' && reason !== confirmed) exp['status'] = 'incomplete';
  return true;
}
