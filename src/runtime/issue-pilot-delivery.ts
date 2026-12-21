import { isObj, txt, idOf } from './workspace-ui-repair-request.ts';
type Obj = Record<string, unknown>;
/** Project only the public check history and admitted diff, never the complete experiment. */
export function issueEvidence(view: Obj, delivered?: unknown): Obj {
  const milestones: unknown[] = Array.isArray(view['milestones']) ? view['milestones'] : [];
  const report = view['workflowReport'];
  const raw = delivered ?? (isObj(report) ? report['diff'] : undefined) ?? view['diff'];
  const patch = txt(isObj(raw) ? raw['patch'] : raw, 65536);
  const changedFiles = isObj(raw) && Array.isArray(raw['changedFiles']) ? raw['changedFiles'].filter(x => txt(x, 256)).slice(0, 64) : [];
  const submission = view['submission'];
  return {
    status: view['status'],
    pilotEvidence: view['pilotEvidence'],
    checkSetId: isObj(submission) ? idOf(submission['checkSetId']) : undefined,
    diff: { patch, changedFiles },
    milestones: milestones.map(item => {
      if (!isObj(item)) return {};
      const kind = idOf(item['kind']);
      const summary = txt(item['summary'], 480);
      return {
        kind,
        outcome: idOf(item['outcome']),
        summary:
          kind === 'task_failed'
            ? /rate[ _-]?limit|\b429\b/iu.test(summary ?? '')
              ? 'Rate limit'
              : undefined
            : ['investigation_completed', 'verification_completed', 'review_completed', 'task_completed'].includes(kind ?? '')
              ? summary
              : undefined,
      };
    }),
  };
}
