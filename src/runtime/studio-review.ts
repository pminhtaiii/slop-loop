type Selection = Readonly<{ taskId: string; version: string }>;
interface ReviewView {
  summary: string;
  details: string[];
  version: string;
  actions: string[];
  failed?: boolean;
}

function unavailable(summary: string, reason: string): ReviewView {
  return { summary, details: [reason], version: '', actions: [], failed: true };
}

/** Operator-scoped owner. Read one atomic snapshot of admitted post-verification work.
 * Use public evidence-<number> aliases. Return null on denial. Never start a review or grant access during inspection.
 */
export interface ReviewHost {
  current(taskId: string): Promise<
    | (Selection & {
        readonly verified: boolean;
        readonly authorizedRefs: readonly string[];
        readonly review:
          | (Selection & {
              readonly status: 'accepted' | 'findings' | 'failed';
              readonly evidenceRefs: readonly string[];
              readonly findings: readonly { readonly severity: 'error' | 'warning' | 'info'; readonly line: number; readonly evidenceRef: string }[];
            })
          | null;
      })
    | null
  >;
}

/** Inspect the current owner state without dispatching a reviewer. */
export async function inspectReview(host?: ReviewHost, input?: Selection): Promise<ReviewView> {
  if (!host) return unavailable('Review unavailable', 'Connect an admitted review host.');
  const identifier = /^[a-zA-Z0-9._:-]{1,256}$/u;
  if (typeof input?.taskId !== 'string' || typeof input.version !== 'string' || !identifier.test(input.taskId) || !identifier.test(input.version)) {
    return unavailable('Review unavailable', 'Select a task and its verified version.');
  }
  const { taskId, version } = input;
  let state: Awaited<ReturnType<ReviewHost['current']>>;
  try {
    state = await host.current(taskId);
  } catch {
    return unavailable('Review inspection failed', 'Check the review host before trying again.');
  }
  if (state?.taskId !== taskId || state.version !== version || state.verified !== true) {
    return unavailable('Review unavailable', 'Select the current verified version.');
  }
  const review = state.review;
  if (!review || review.taskId !== taskId || review.version !== version) {
    return unavailable('Review unavailable', 'Check for a review of the current verified version.');
  }
  if (review.status === 'failed') return unavailable('Review failed', 'Inspect the verified task with its owner.');
  const { status, evidenceRefs, findings } = review;
  const withheld = unavailable('Review evidence unavailable', 'Check access to the current review evidence.');
  if (
    !Array.isArray(state.authorizedRefs) ||
    !Array.isArray(evidenceRefs) ||
    !Array.isArray(findings) ||
    evidenceRefs.length === 0 ||
    evidenceRefs.length > 64 ||
    findings.length > 64 ||
    (status !== 'accepted' && status !== 'findings') ||
    (status === 'accepted') !== (findings.length === 0)
  ) {
    return withheld;
  }
  for (const ref of evidenceRefs) {
    if (typeof ref !== 'string' || !/^evidence-[0-9]{1,12}$/.test(ref) || !state.authorizedRefs.includes(ref)) return withheld;
  }
  const details: string[] = [];
  for (const finding of findings) {
    if (!finding || !['error', 'warning', 'info'].includes(finding.severity) || !Number.isSafeInteger(finding.line) || finding.line < 1 || !evidenceRefs.includes(finding.evidenceRef)) return withheld;
    details.push(`${finding.severity} at line ${finding.line} (${finding.evidenceRef})`);
  }
  for (const ref of evidenceRefs) details.push(`Evidence: ${ref}`);
  return { summary: status === 'accepted' ? 'Review accepted' : 'Changes requested', version, details, actions: [] };
}

// A result read repeats only the scoped owner lookup, never a review command.
export { inspectReview as recheckReview };
