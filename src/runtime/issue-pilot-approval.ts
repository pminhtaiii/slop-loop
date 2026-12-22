import { intOf, isObj, txt, listOk } from './workspace-ui-repair-request.ts';
type Obj = Record<string, unknown>;

/** Admit the waiting owner's inspected presentation for the exact decision sent on click. */
export function issuePlan(
  exp: Obj,
  approval: Obj,
): { action: string; scope: { necessity: string; targets: string; checks: string; consequences: string }; actionOnly: boolean; version?: number; details: string; inspection: string } | undefined {
  const owner = approval['owner'];
  if (!isObj(owner) || owner['taskId'] !== exp['taskId']) return;
  const control = owner['control'],
    p = owner['presentation'],
    inspection = owner['inspection'],
    binding = owner['binding'];
  if (!isObj(control) || !isObj(p) || !isObj(inspection) || control['mode'] !== 'waiting' || intOf(control['version'], 0) === undefined) return;
  if (control['taskId'] !== undefined && control['taskId'] !== owner['taskId']) return;
  const experimentControl = exp['control'];
  if (experimentControl !== undefined && (!isObj(experimentControl) || experimentControl['controlVersion'] !== control['version'])) return;
  if (!txt(p['decisionId']) || (control['pendingDecisionId'] !== undefined && control['pendingDecisionId'] !== p['decisionId'])) return;
  if (binding !== undefined && (!isObj(binding) || binding['taskId'] !== owner['taskId'] || binding['decisionId'] !== p['decisionId'])) return;
  if (p['requestVersion'] !== approval['expectedVersion'] || p['presentationDigest'] !== approval['presentationDigest'] || inspection['presentationDigest'] !== p['presentationDigest']) return;
  const page = p['page'],
    pages = inspection['pages'],
    e = p['elements'];
  if (!isObj(page) || page['truncated'] || !Array.isArray(pages) || !pages.length || pages.length !== page['pageCount'] || !listOk(pages, 64, 8192) || !isObj(e)) return;
  const action = txt(e['action']),
    necessity = txt(e['necessity']),
    consequences = txt(e['consequences']),
    checks = txt(e['verificationStatus']),
    targets = e['targets'];
  if (!action || !necessity || !consequences || !checks || !Array.isArray(targets) || !targets.length || !listOk(targets, 128, 1024)) return;
  const actionOnly = isObj(binding) && binding['actionKind'] === 'action';
  const version = isObj(binding) ? intOf(binding['planVersion'], 1) : undefined;
  return {
    action,
    scope: { necessity, targets: targets.join(', '), checks, consequences },
    actionOnly,
    ...(version ? { version } : {}),
    details: [necessity, action, targets.join(', '), checks, consequences].join('\n'),
    inspection: pages.join('\n'),
  };
}
