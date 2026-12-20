/** Pilot-only proof projection for a dedicated, single-operator Studio activity registry. */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03/identity.ts';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { expOf, idOf, intOf, isObj } from './workspace-ui-repair-request.ts';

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
        if (baseline) reason = approved ? 'Plan approved. Inspect patch evidence.' : 'Defect reproduced. Inspect plan approval.';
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
      case 'task_completed':
        delivered = reviewed && ok && m['summary'] === 'Task completed with current evidence';
        break;
      default:
        if (m['kind'] !== 'task_started' || m !== ms[0]) return 'Interrupted or conflicting history. Reload owner state.';
    }
  }
  if (exp['status'] === 'waiting-approval') return 'Approval pending. Inspect the exact action before continuing. ' + reason;
  if (!delivered || exp['status'] !== 'completed') return reason;
  const receipt = lookup(String(exp['id']));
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

/** Annotate only the freshly parsed response, before either activity or HTTP presentation. */
export function projectPilotEvidence(activity: WorkspaceActivityRegistry, body: unknown): void {
  const pilot = pilots.get(activity);
  if (!pilot) return;
  const exp = expOf(body);
  if (!exp) return;
  const id = String(exp['id']);
  const version = intOf(exp['version'], 1);
  const prior = pilot.seen.get(id);
  const digest = computeCanonicalSha256(exp);
  // Keep a bounded version floor for the pilot lifetime. Never evict a known
  // experiment to accept a replay whose history can no longer be checked.
  const stale = !version || (prior ? prior.version > version || (prior.version === version && prior.digest !== digest) : pilot.seen.size >= 128);
  if (!stale && version) pilot.seen.set(id, { version, digest });
  const reason = stale ? 'Receipt missing or stale. Reload owner state before continuing.' : explanation(exp, pilot.lookup, digest);
  exp['pilotEvidence'] = reason;
  if (exp['status'] === 'completed' && reason !== confirmed) exp['status'] = 'incomplete';
}
