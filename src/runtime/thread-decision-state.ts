export const threadDecisionState = String.raw`
const planText = (value) => typeof value === 'string' && !!value.trim();
function validPlan(exp, owner) {
  const p = owner?.presentation,
    e = p?.elements,
    inspect = owner?.inspection;
  return (
    owner?.control?.mode === 'waiting' &&
    Number.isSafeInteger(owner.control.version) &&
    owner.control.version >= 0 &&
    (!exp.control || exp.control.controlVersion === owner.control.version) &&
    (!exp.taskId || exp.taskId === owner.taskId) &&
    (!owner.control.taskId || owner.control.taskId === owner.taskId) &&
    (!owner.binding || (owner.binding.taskId === owner.taskId && owner.binding.decisionId === p?.decisionId)) &&
    (!owner.control.pendingDecisionId || owner.control.pendingDecisionId === p?.decisionId) &&
    Number.isSafeInteger(p?.requestVersion) &&
    p.requestVersion > 0 &&
    typeof p.presentationDigest === 'string' &&
    /^(sha256:)?[a-f0-9]{64}$/.test(p.presentationDigest) &&
    !p.page?.truncated &&
    Array.isArray(inspect?.pages) &&
    inspect.pages.length > 0 &&
    inspect.pages.length === p.page?.pageCount &&
    inspect.presentationDigest === p.presentationDigest &&
    inspect.pages.every(planText) &&
    [e?.action, e?.necessity, e?.consequences, e?.verificationStatus].every(planText) &&
    Array.isArray(e.targets) &&
    e.targets.length &&
    e.targets.every(planText)
  );
}
async function repairSnapshot(t, r) {
  const signal = t.controller.signal;
  const result = await request(r.path, null, signal);
  const exp = result.experiment || result;
  if (
    t.repair !== r ||
    exp.id !== r.experiment.id ||
    !Number.isSafeInteger(exp.version) ||
    exp.version < r.experiment.version ||
    exp.taskId !== r.experiment.taskId ||
    signal.aborted
  )
    throw Error();
  return exp;
}
async function readDecision(t, r, owner, exp) {
  const original = r.experiment;
  if (exp.status !== 'waiting-approval' || exp.version !== original.version) throw Error();
  const now = await request(r.path + '/approval', null, t.controller.signal);
  if (
    now.taskId !== owner.taskId ||
    (now.control?.taskId && now.control.taskId !== owner.taskId) ||
    !now.control ||
    now.control.version < owner.control.version ||
    (now.presentation && JSON.stringify(now.presentation) !== JSON.stringify(owner.presentation))
  )
    throw Error();
  return now;
}
function confirmedControl(exp, now, mode) {
  const v = exp.control;
  if (
    !Number.isSafeInteger(v?.taskVersion) ||
    v.taskVersion < 1 ||
    !Number.isSafeInteger(v.controlVersion) ||
    v.controlVersion !== now.control.version ||
    (now.control.mode !== mode && !(mode === 'approved' && now.control.mode === 'runnable'))
  )
    throw Error();
  return { expectedTaskVersion: v.taskVersion, expectedControlVersion: v.controlVersion };
}
`;
