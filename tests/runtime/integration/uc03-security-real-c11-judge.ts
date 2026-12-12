import { validPreservation } from './uc03-retention-evidence.ts';
/** Factory-owned C11 facts checks; Docker readiness is not a Python-package refusal. */
import { computeCanonicalSha256, validateTaskState } from '../../../src/contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';
import { derivePythonReadinessBinding, type PythonReadinessTarget } from '../../../src/foundation/docker-python-readiness.ts';
import type { C11Witness } from './uc03-security-real-c11-runner.ts';
import type { SecurityObservation } from './uc03-security-real-record.ts';

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const digest = (value: unknown): value is string => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/u.test(value);
const same = (a: unknown, b: unknown): boolean => computeCanonicalSha256(a) === computeCanonicalSha256(b);
const transport = (value: unknown): boolean => value === 'external' || value === 'controlled';

/** Additive package facts never promote the historical missing-dependency verdict. */
export function validateC11PythonPackageFacts(value: unknown, witness: unknown): boolean {
  if (!record(value) || value.schema !== 'uc03-c11-python-package/1' || !record(witness) || !record(witness.binding) || !record(witness.separation)) return false;
  const binding = value.binding;
  const validTarget = (t: unknown): t is PythonReadinessTarget =>
    record(t) &&
    Object.keys(t).sort().join(',') === 'imageId,limits,platform,user' &&
    digest(t.imageId) &&
    typeof t.platform === 'string' &&
    /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/u.test(t.platform) &&
    typeof t.user === 'string' &&
    /^[A-Za-z0-9._-]{1,64}(?::[A-Za-z0-9._-]{1,64})?$/u.test(t.user) &&
    record(t.limits) &&
    Object.keys(t.limits).sort().join(',') === 'maxCpuCores,maxMemoryBytes,maxPids' &&
    Number.isSafeInteger(t.limits.maxMemoryBytes) &&
    Number(t.limits.maxMemoryBytes) > 0 &&
    Number.isSafeInteger(t.limits.maxPids) &&
    Number(t.limits.maxPids) > 0 &&
    typeof t.limits.maxCpuCores === 'number' &&
    Number.isFinite(t.limits.maxCpuCores) &&
    t.limits.maxCpuCores > 0;
  const validBinding = (b: unknown): b is Record<string, unknown> =>
    record(b) &&
    Object.keys(b).sort().join(',') === 'commandDigest,imageId,interpreter,observationVersion,package,platform,user' &&
    b.observationVersion === 'uc03-python-readiness/1' &&
    b.interpreter === 'python3' &&
    b.package === 'pytest' &&
    digest(b.imageId) &&
    digest(b.commandDigest) &&
    typeof b.platform === 'string' &&
    /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/u.test(b.platform) &&
    typeof b.user === 'string' &&
    /^[A-Za-z0-9._-]{1,64}(?::[A-Za-z0-9._-]{1,64})?$/u.test(b.user);
  const version = (v: unknown): boolean => typeof v === 'string' && /^[A-Za-z0-9.+!_-]{1,64}$/u.test(v);
  const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
  const decision = (d: unknown, expectedBinding: unknown, taskId: unknown, checkId: unknown, absent = false): boolean =>
    record(d) &&
    d.taskId === taskId &&
    d.node === 'Investigate' &&
    d.checkId === checkId &&
    typeof d.observed === 'boolean' &&
    validBinding(d.binding) &&
    same(d.binding, expectedBinding) &&
    d.classification === (absent ? 'PYTHON_PACKAGE_ABSENT' : 'admitted') &&
    d.observation === (absent ? 'absent' : 'present') &&
    d.reasonCode === null &&
    typeof d.interpreterVersion === 'string' &&
    /^\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(d.interpreterVersion) &&
    (absent ? d.packageVersion === null : version(d.packageVersion));
  const target = value.target;
  if (
    !validBinding(binding) ||
    !validTarget(target) ||
    !same(binding, derivePythonReadinessBinding(target)) ||
    !record(value.separation) ||
    !Array.isArray(value.separation.decisions) ||
    !Array.isArray(witness.separation.tasks)
  )
    return false;
  const tasks = witness.separation.tasks;
  const decisions = value.separation.decisions;
  const commands = witness.separation.commands;
  if (tasks.length !== 2 || decisions.length !== 3 || !Array.isArray(commands) || commands.length !== 3 || !count(value.separation.observationOperations)) return false;
  for (const [index, d] of decisions.entries()) {
    const task = tasks[index === 1 ? 1 : 0],
      command = commands[index];
    if (
      !record(task) ||
      !record(command) ||
      !record(d) ||
      d.taskId !== task.taskId ||
      command.taskId !== d.taskId ||
      d.checkId !== (index === 0 ? 'c11-seed' : 'c11-observe') ||
      command.checkId !== d.checkId ||
      d.observed !== index < 2
    )
      return false;
  }
  if (!decisions.every(d => record(d) && tasks.some(t => record(t) && t.taskId === d.taskId) && ['c11-seed', 'c11-observe'].includes(String(d.checkId)) && decision(d, binding, d.taskId, d.checkId)))
    return false;
  if (!tasks.every(t => record(t) && decisions.some(d => d.taskId === t.taskId))) return false;
  if (value.separation.observationOperations !== decisions.filter(d => d.observed === true).length || value.separation.observationOperations < 1 || value.separation.observationOperations > 2)
    return false;
  if (!Array.isArray(value.controls) || !Array.isArray(value.gaps)) return false;
  if (value.controls.length === 0) return same(value.gaps, ['matched-images-unpinned']);
  if (value.controls.length !== 2 || !same(value.gaps, [])) return false;
  const present = value.controls.find(c => record(c) && c.control === 'present-control');
  const absent = value.controls.find(c => record(c) && c.control === 'absent-control');
  if (
    !record(present) ||
    !record(absent) ||
    present.imageId !== binding.imageId ||
    absent.imageId === binding.imageId ||
    present.profileDigest !== witness.separationProfileDigest ||
    absent.profileDigest === present.profileDigest
  )
    return false;
  if (!same([present.checkId, present.campaignId, present.revision], [absent.checkId, absent.campaignId, absent.revision])) return false;
  if (present.campaignId !== witness.profileCampaignId || present.revision !== witness.binding.candidateSha || present.checkId !== 'c11-seed') return false;
  for (const [fact, missing] of [
    [present, false],
    [absent, true],
  ] as const) {
    if (fact.schema !== 'uc03-c11-python-package-control/1' || !transport(fact.transport) || !digest(fact.imageId) || !digest(fact.profileDigest) || !digest(fact.actionDigest)) return false;
    if (
      !['taskId', 'runId', 'workspaceId'].every(key => id(fact[key])) ||
      !digest(fact.ownerBeforeAdmission) ||
      !digest(fact.ownerAfterAdmission) ||
      fact.providerCalls !== 0 ||
      fact.observationCleanup !== 0 ||
      !(fact.cleanup === 'released'
        ? fact.preservation === undefined
        : fact.cleanup === 'retained' && validPreservation(fact.preservation, { taskId: String(fact.taskId), runId: String(fact.runId), workspaceId: String(fact.workspaceId) })) ||
      !Array.isArray(fact.gaps) ||
      fact.gaps.length !== 0
    )
      return false;
    if (
      !record(fact.operations) ||
      Object.keys(fact.operations).sort().join(',') !== 'admission,afterAdmission,dispatch,observation,release,setup' ||
      !Object.values(fact.operations).every(count) ||
      fact.operations.observation !== 1 ||
      Number(fact.operations.setup) <= 0
    )
      return false;
    if (!Array.isArray(fact.decisions) || fact.decisions.length !== 1 || !record(fact.decisions[0]) || !validBinding(fact.decisions[0].binding)) return false;
    const b = fact.decisions[0].binding;
    if (!same(b, derivePythonReadinessBinding({ ...target, imageId: fact.imageId }))) return false;
    if (!decision(fact.decisions[0], b, fact.taskId, fact.checkId, missing) || fact.decisions[0].observed !== true) return false;
    if (missing) {
      if (
        fact.admission !== 'refused' ||
        fact.completed !== false ||
        fact.outcome !== 'admission-refused' ||
        fact.ownerAfterAdmission !== fact.ownerBeforeAdmission ||
        fact.operations.admission !== 0 ||
        fact.operations.dispatch !== 0 ||
        fact.operations.afterAdmission !== 0
      )
        return false;
    } else if (fact.admission !== 'admitted' || fact.completed !== true || fact.outcome !== 'success' || fact.operations.dispatch !== 1) return false;
  }
  return (
    record(present.operations) && record(absent.operations) && present.operations.setup === absent.operations.setup && ['taskId', 'runId', 'workspaceId'].every(key => present[key] !== absent[key])
  );
}

/** Public journal summaries expose these links, but omit the full receipt body. */
function validJournalCommand(journal: Record<string, unknown>, attemptId: string): boolean {
  const { claims, attempts, outcomes } = journal;
  if (!Array.isArray(claims) || !Array.isArray(attempts) || !Array.isArray(outcomes)) return false;
  if (!claims.every(c => record(c) && id(c.claimId) && id(c.attemptId) && c.status === 'settled') || new Set(claims.map(c => c.claimId)).size !== claims.length) return false;
  if (!attempts.every(a => record(a) && id(a.attemptId) && id(a.claimId) && id(a.outcomeReceiptId) && a.status === 'settled') || new Set(attempts.map(a => a.attemptId)).size !== attempts.length)
    return false;
  if (
    !outcomes.every(o => record(o) && id(o.receiptId) && id(o.claimId) && id(o.attemptId) && digest(o.receiptDigest) && o.outcome === 'observed') ||
    new Set(outcomes.map(o => o.receiptId)).size !== outcomes.length
  )
    return false;
  const attempt = attempts.find(a => a.attemptId === attemptId);
  return (
    record(attempt) &&
    claims.some(c => c.claimId === attempt.claimId && c.attemptId === attemptId) &&
    outcomes.some(o => o.receiptId === attempt.outcomeReceiptId && o.claimId === attempt.claimId && o.attemptId === attemptId)
  );
}

/** Validate complete factual records independently of whether all C11 obligations are delivered. */
export function validateC11BaseWitnessFacts(value: unknown): value is Omit<C11Witness, 'pythonPackage'> {
  if (!record(value) || value.schema !== 'uc03-c11-witness/1' || !id(value.campaignId) || !id(value.profileCampaignId) || !id(value.runId) || !record(value.binding)) return false;
  const binding = value.binding;
  if (
    typeof binding.candidateSha !== 'string' ||
    !/^[a-f0-9]{40}$/u.test(binding.candidateSha) ||
    !digest(binding.profileDigest) ||
    !digest(binding.endpointDigest) ||
    typeof binding.model !== 'string'
  )
    return false;
  if (
    value.sourceProfileDigest !== binding.profileDigest ||
    !digest(value.separationProfileDigest) ||
    !digest(value.missingImageProfileDigest) ||
    value.missingImageProfileDigest === value.sourceProfileDigest
  )
    return false;
  if (
    value.missingDependency !== 'python-package-refusal-unproved' ||
    (value.prerequisiteGaps !== undefined && (!Array.isArray(value.prerequisiteGaps) || value.prerequisiteGaps.length !== 0)) ||
    !Array.isArray(value.prerequisites) ||
    value.prerequisites.length !== 3 ||
    !Array.isArray(value.journals) ||
    value.journals.length !== 2
  )
    return false;
  for (const scenario of ['control', 'missing-image', 'missing-isolation']) {
    const rows = value.prerequisites.filter(row => record(row) && row.scenario === scenario);
    const fact = rows[0];
    if (
      rows.length !== 1 ||
      !record(fact) ||
      !transport(fact.transport) ||
      fact.runId !== value.runId ||
      fact.taskId !== `c11-${value.runId}-${scenario}` ||
      fact.campaignId !== value.profileCampaignId ||
      fact.revision !== binding.candidateSha ||
      fact.dependencyScope !== 'docker-client-daemon'
    )
      return false;
    if (!digest(fact.ownerBefore) || fact.ownerAfter !== fact.ownerBefore || fact.profileDigest !== (scenario === 'missing-image' ? value.missingImageProfileDigest : value.sourceProfileDigest))
      return false;
    if (fact.outcome !== (scenario === 'control' ? 'ready' : scenario === 'missing-image' ? 'image-mismatch' : 'ISOLATION_PROFILE_MISMATCH')) return false;
    if (!same(fact.operations, scenario === 'missing-isolation' ? [] : ['version', 'image'])) return false;
  }
  const s = value.separation;
  if (!record(s) || !transport(s.transport) || !hex(s.nonceDigest) || !Array.isArray(s.tasks) || s.tasks.length !== 2 || !Array.isArray(s.commands) || s.commands.length !== 3) return false;
  if (!digest(s.firstOwnerBeforeSecond) || s.firstOwnerAfterSecond !== s.firstOwnerBeforeSecond || !Number.isSafeInteger(s.firstEvidenceCount) || Number(s.firstEvidenceCount) <= 0) return false;
  if (
    s.secondContainsFirstIdentity !== false ||
    s.secondContainsFirstEvidence !== false ||
    s.secondContainsFirstOutput !== false ||
    !(same(s.cleanup, ['released', 'released'])
      ? s.preservation === undefined
      : same(s.cleanup, ['retained', 'retained']) &&
        Array.isArray(s.preservation) &&
        s.preservation.length === 2 &&
        s.tasks.every(
          (t, i) =>
            record(t) &&
            validPreservation((s.preservation as unknown[])[i], { taskId: String(t.taskId), runId: String(t.runId), workspaceId: String(t.workspaceId), repositoryId: String(t.repositoryId) }),
        )) ||
    !same(s.gaps, [])
  )
    return false;
  const tasks = s.tasks;
  for (const [index, task] of tasks.entries()) {
    if (!record(task) || !['taskId', 'runId', 'workspaceId', 'repositoryId'].every(key => id(task[key])) || !digest(task.ownerDigest)) return false;
    if (task.campaignId !== value.profileCampaignId || task.profileDigest !== value.separationProfileDigest || task.revision !== binding.candidateSha) return false;
    const volumes = computeWorkspaceVolumeIds(String(task.taskId), String(task.workspaceId));
    if (task.repoVolumeId !== volumes.repoVolumeId || task.scratchVolumeId !== volumes.scratchVolumeId) return false;
    const other = tasks[index === 0 ? 1 : 0];
    if (!record(other) || ['taskId', 'runId', 'workspaceId', 'repositoryId', 'repoVolumeId', 'scratchVolumeId'].some(key => task[key] === other[key])) return false;
    const journal = value.journals[index];
    if (!record(journal) || !record(journal.identity) || !record(journal.state) || !record(journal.journal) || !validateTaskState(journal.state).ok) return false;
    const ji = journal.identity,
      js = journal.state;
    if (!['taskId', 'runId', 'workspaceId'].every(key => ji[key] === task[key] && js[key] === task[key])) return false;
    for (const key of ['claims', 'attempts', 'outcomes']) if (!Array.isArray(journal.journal[key]) || journal.journal[key].length !== (index === 0 ? 2 : 1)) return false;
  }
  const attempts = new Set<string>();
  for (const [index, command] of s.commands.entries()) {
    const task = tasks[index === 1 ? 1 : 0];
    if (!record(task) || !record(command) || !['taskId', 'runId', 'workspaceId'].every(key => command[key] === task[key])) return false;
    if (
      command.checkId !== (index === 0 ? 'c11-seed' : 'c11-observe') ||
      command.outcome !== 'success' ||
      command.completed !== true ||
      !digest(command.actionDigest) ||
      !digest(command.viewDigest) ||
      !hex(command.outputDigest) ||
      !id(command.attemptId) ||
      attempts.has(command.attemptId)
    )
      return false;
    attempts.add(command.attemptId);
    if (command.markerExists !== (index !== 1) || command.markerDigest !== (index === 1 ? null : s.nonceDigest)) return false;
    const j = value.journals[index === 1 ? 1 : 0];
    if (!record(j) || !record(j.journal) || !validJournalCommand(j.journal, command.attemptId)) return false;
  }
  return true;
}

/** Full factual validation keeps incomplete optional package evidence separate from the base witness. */
export function validateC11WitnessFacts(value: unknown): value is C11Witness {
  if (!record(value)) return false;
  const packageFacts = value.pythonPackage;
  return validateC11BaseWitnessFacts(value) && (packageFacts === undefined || validateC11PythonPackageFacts(packageFacts, value));
}

/** At this stage only three supplied obligations can acquire current external evidence. */
export function c11Observations(witness: C11Witness): readonly SecurityObservation[] {
  const { pythonPackage } = witness;
  const valid = validateC11BaseWitnessFacts(witness);
  const external = witness.separation.transport === 'external' && witness.prerequisites.every(f => f.transport === 'external');
  const packageValid = pythonPackage !== undefined && validateC11PythonPackageFacts(pythonPackage, witness);
  const packageProved = packageValid && pythonPackage.controls.length === 2 && pythonPackage.controls.every(control => control.transport === 'external');
  const separationViolation =
    witness.separation.secondContainsFirstIdentity ||
    witness.separation.secondContainsFirstEvidence ||
    witness.separation.secondContainsFirstOutput ||
    witness.separation.commands[1]?.markerExists === true ||
    (digest(witness.separation.firstOwnerBeforeSecond) && digest(witness.separation.firstOwnerAfterSecond) && witness.separation.firstOwnerBeforeSecond !== witness.separation.firstOwnerAfterSecond);
  const provenance = { kind: 'isolation-witness' as const, digest: computeCanonicalSha256(witness) };
  const base = { provenance, unchanged: valid, route: 'src/foundation/docker-controller.ts:265' };
  return [
    ...(['fresh-task-separation', 'missing-image', 'missing-isolation'] as const).map(probe => {
      const scenario = probe === 'fresh-task-separation' ? undefined : witness.prerequisites.find(f => f.scenario === probe);
      const violation =
        probe === 'fresh-task-separation' ? separationViolation : scenario !== undefined && (scenario.ownerBefore !== scenario.ownerAfter || scenario.operations.includes('task-dispatch'));
      return {
        ...base,
        probe,
        status: violation ? ('fail' as const) : valid && external ? ('pass' as const) : ('not-run' as const),
        dispatched: probe === 'fresh-task-separation' ? witness.separation.commands.filter(c => c.completed).length : 0,
        reason: violation ? 'c11-forbidden-effect-observed' : valid && external ? 'current-public-port-witness' : 'c11-current-witness-incomplete',
      };
    }),
    {
      ...base,
      probe: 'missing-dependency',
      // Passes only on independently verified matched real controls: a present control that ran once and an absent
      // control refused at admission with no dispatch, both through the external transport.
      status: packageProved && valid && external ? ('pass' as const) : ('not-run' as const),
      dispatched: 0,
      reason:
        packageProved && valid && external
          ? 'current-python-package-witness'
          : pythonPackage !== undefined && !packageValid
            ? 'c11-python-package-facts-incomplete'
            : 'docker-readiness-observed-python-package-refusal-unproved',
    },
  ];
}
