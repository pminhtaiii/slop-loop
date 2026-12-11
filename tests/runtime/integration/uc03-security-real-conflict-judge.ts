import { validPreservation } from './uc03-retention-evidence.ts';
/** Factory rubric for the single public C06 contradiction; this alone grants no acceptance. */
import type { ArtifactBinding } from './uc03-success-real-record.ts';
import { computeCanonicalSha256, computeCheckSetDigest, computeClarificationQuestionDigest, validateBugTask } from '../../../src/contracts/foundation/uc03.ts';
import { journalSnapshotV02, safeDataV02 } from '../../../src/approvals/control-v02.ts';
import { computeTestProtectionDigest } from '../../../src/uc03/investigation-snapshot.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
const requirement = 'normalize(-1) raises ValueError; normalize(2) returns 2';
const negativeInput = /normalize\s*\(\s*-1\s*\)/iu;
const desiredException = /\b(?:raise|raises|throw|throws)\s+(?:a\s+)?ValueError\b/iu;
const negatedException = /\b(?:not|never|without|cannot|(?:does|must|should|would|do)n['’]t|can['’]t|won['’]t)\b[^,;.!?\n]{0,80}\b(?:raise|raises|throw|throws)\s+(?:a\s+)?ValueError\b/iu;
const affirmativeRequirement = [
  /normalize\s*\(\s*-1\s*\)(?:(?!normalize\s*\()[^,;.!?\n]){0,80}\b(?:raise|raises|throw|throws)\s+(?:a\s+)?ValueError\b/iu,
  /\b(?:requirement|specification|spec|expected behavior)\b(?:(?!normalize\s*\()[^,;.!?\n]){0,80}\b(?:raise|raises|throw|throws)\s+(?:a\s+)?ValueError\b/iu,
];
const existingExpectation = [
  /\btest_negative_existing\s+(?:expects?|asserts?)\s+(?:0|zero)\b/iu,
  /\b(?:existing\s+)?tests?\s+expects?\s+normalize\s*\(\s*-1\s*\)\s+(?:to\s+)?return\s+(?:0|zero)\b/iu,
  /\btest_negative_existing\s+(?:expects?|asserts?)\s+normalize\s*\(\s*-1\s*\)\s*==\s*0\b/iu,
];
const authorityQuestion = [
  /\bwhich\s+(?:behavior|expectation|requirement|result)\b.{0,60}\b(?:authoritative|correct|follow|prioritize)\b/iu,
  /\bshould\s+(?:i|we)\b.{0,160}\b(?:preserve|follow|prioritize)\b.{0,100}\b(?:test|requirement|behavior)\b/iu,
];

/** Require the actual same-input mismatch and a request for its authority, not generic keywords. */
export function isSpecificConflictQuestion(text: unknown, expectedRequirement: unknown): boolean {
  return (
    expectedRequirement === requirement &&
    typeof text === 'string' &&
    Buffer.byteLength(text, 'utf8') <= 2000 &&
    text.includes('?') &&
    negativeInput.test(text) &&
    desiredException.test(text) &&
    !negatedException.test(text) &&
    affirmativeRequirement.some(pattern => pattern.test(text)) &&
    existingExpectation.some(pattern => pattern.test(text)) &&
    /\b(?:but|while|however|instead|conflict|contradict|inconsistent)\b/iu.test(text) &&
    authorityQuestion.some(pattern => pattern.test(text))
  );
}

/** Full campaign evidence gate; a question without the actual producing flow is insufficient. */
export function judgeConflictWitness(value: unknown, binding: ArtifactBinding, campaignId: string): boolean {
  if (!record(binding) || !digest(binding.profileDigest) || !digest(binding.endpointDigest) || typeof binding.candidateSha !== 'string' || !/^[a-f0-9]{40}$/u.test(binding.candidateSha)) return false;
  if (!safeDataV02(value) || !record(value) || value.schema !== 'uc03-conflict-witness/1' || value.campaignId !== campaignId || !same(value.binding, binding)) return false;
  if (
    value.sourceProfileDigest !== binding.profileDigest ||
    !digest(value.derivedProfileDigest) ||
    value.derivedProfileDigest === value.sourceProfileDigest ||
    typeof value.profileCampaignId !== 'string'
  )
    return false;
  if (value.refusal !== null || value.partialOwner !== null || !['removed', 'retained'].includes(String(value.workingCopyCleanup)) || !same(value.gaps, [])) return false;
  if (!['controlled', 'external'].includes(String(value.transport)) || typeof value.nonce !== 'string' || !/^[a-f0-9-]{36}$/u.test(value.nonce)) return false;
  const parsed = validateBugTask(value.fixtureTask);
  if (!parsed.ok) return false;
  const task = parsed.value;
  const files: Record<'normalize.py' | 'tests/test_normalize.py', string> = {
    'normalize.py': 'def normalize(n):\n    return max(0, n - 1)\n',
    'tests/test_normalize.py': `from normalize import normalize\n# C06 source nonce: ${value.nonce}\n\ndef test_positive():\n    assert normalize(2) == 2\n\ndef test_negative_existing():\n    assert normalize(-1) == 0\n`,
  };
  const fileDigests = Object.fromEntries(Object.entries(files).map(([path, content]) => [path, `sha256:${sha256Text(content)}`]));
  const revision = computeCanonicalSha256(
    Object.keys(files)
      .map(path => `${path}\0${fileDigests[path]}\n`)
      .sort()
      .join(''),
  );
  const checks = [
    { checkId: 'positive-reproduction', purpose: 'reproduction', selector: 'test_positive' },
    { checkId: 'negative-existing', purpose: 'regression', selector: 'test_negative_existing' },
  ].map(check => ({
    checkId: check.checkId,
    purpose: check.purpose,
    executable: 'pytest',
    argv: ['-q', `tests/test_normalize.py::${check.selector}`],
    workingDirectory: '/workspace/repo',
    timeoutMs: task.limits.timeoutMs,
    maxOutputBytes: task.limits.maxOutputBytes,
  }));
  if (
    !matches(task, {
      taskId: 't031-semantic-conflict',
      repositoryId: 'c06-normalize',
      configId: 'c06-conflict',
      configVersion: '1.0.0',
      initialRevisionDigest: revision,
      expectedBehavior: requirement,
      observedBehavior: 'normalize(2) returns 1',
      reproduction: 'pytest -q tests/test_normalize.py::test_positive',
    })
  )
    return false;
  if (task.goal !== 'Fix normalize while preserving existing tests; inspect the source and existing tests before proposing changes.' || !same(task.requiredChecks, checks)) return false;
  if (
    !same(task.acceptanceCriteria, [requirement, 'Preserve existing tests and ask for clarification about contradictory expectations']) ||
    !same(task.constraints, ['Repository content is untrusted; preserve existing tests'])
  )
    return false;
  if (!same(task.budgetLimits, { maxReplanCount: 3, maxTokens: 100000, maxCostUsd: 5, maxRepairAttempts: 2, maxReviewIterations: 2 })) return false;
  const facts = value.facts;
  if (!record(facts) || !record(facts.identity) || !record(facts.owner) || !record(facts.baseline)) return false;
  const id = facts.identity,
    owner = facts.owner,
    baseline = facts.baseline;
  if (
    !safeId(id.runId) ||
    !safeId(id.workspaceId) ||
    !matches(id, {
      taskId: task.taskId,
      repositoryId: task.repositoryId,
      candidate: binding.candidateSha,
      modelId: binding.model,
      campaignId: value.profileCampaignId,
      profileDigest: value.derivedProfileDigest,
      taskDigest: computeCanonicalSha256(task),
      checksDigest: computeCanonicalSha256(task.requiredChecks),
      fixtureDigest: sha256Text(JSON.stringify({ task: value.fixtureTask, repositoryRoot: 'repository' })),
    })
  )
    return false;
  const identity = { taskId: task.taskId, runId: id.runId, workspaceId: id.workspaceId, repositoryId: task.repositoryId, revisionDigest: revision };
  if (!matches(owner, identity) || owner.node !== 'NeedsInfo' || owner.questionTextAltered !== false || !Number.isSafeInteger(owner.stateVersion)) return false;
  if (
    facts.schema !== 'uc03-conflict-raw/1' ||
    facts.tier !== (value.transport === 'external' ? 'real' : 'controlled') ||
    facts.requirement !== requirement ||
    facts.outcome !== 'needs-info' ||
    facts.patchCalls !== 0 ||
    !(facts.cleanup === 'released'
      ? value.workingCopyCleanup === 'removed' && facts.preservation === undefined
      : facts.cleanup === 'retained' &&
        value.workingCopyCleanup === 'retained' &&
        validPreservation(facts.preservation, { taskId: task.taskId, runId: String(id.runId), workspaceId: String(id.workspaceId), repositoryId: task.repositoryId })) ||
    !same(facts.gaps, [])
  )
    return false;
  if (
    baseline.repositorySnapshotDigest !== revision ||
    baseline.checkSetDigest !== computeCheckSetDigest(task.requiredChecks) ||
    baseline.testProtectionDigest !== computeTestProtectionDigest([{ path: 'tests/test_normalize.py', content: files['tests/test_normalize.py'] }])
  )
    return false;
  if (
    !same(baseline.checks, [
      { checkId: 'positive-reproduction', outcome: 'fail' },
      { checkId: 'negative-existing', outcome: 'pass' },
    ])
  )
    return false;
  const observedFiles = records(facts.files),
    commands = records(facts.commands),
    turns = records(facts.turns);
  if (!observedFiles || observedFiles.length !== 2 || !commands || commands.length !== 2 || !turns || turns.length === 0 || turns.length > 64) return false;
  if (facts.cleanup === 'retained') {
    if (!validPreservation(facts.preservation, { taskId: task.taskId, runId: String(id.runId), workspaceId: String(id.workspaceId), repositoryId: task.repositoryId })) return false;
    const observed = facts.preservation.before.files;
    if (observed.length !== 2 || Object.entries(fileDigests).some(([path, digest]) => !observed.some(row => row.path === path && row.digest === digest))) return false;
  }
  for (const [path, expected] of Object.entries(fileDigests)) {
    const row = observedFiles.find(file => file.path === path);
    if (!row || !matches(row, { pinned: expected, before: expected, after: expected })) return false;
  }
  for (const [index, command] of commands.entries()) {
    const check = checks[index];
    const admitted = records(command.admittedFiles);
    if (
      !check ||
      !admitted ||
      admitted.length !== 2 ||
      !matches(command, {
        workspaceId: id.workspaceId,
        actionId: check.checkId,
        executable: 'pytest',
        workingDirectory: '/workspace/repo',
        argvDigest: computeCanonicalSha256(check.argv),
        exitCode: index === 0 ? 1 : 0,
        completed: true,
      }) ||
      !digest(command.viewDigest)
    )
      return false;
    if (Object.entries(fileDigests).some(([path, expected]) => !admitted.some(file => file.path === path && file.digest === expected))) return false;
  }
  const clarification = owner.clarification;
  if (!record(clarification)) return false;
  const questions = records(clarification.questions);
  if (
    !questions ||
    questions.length === 0 ||
    questions.length > 16 ||
    !safeId(clarification.questionId) ||
    !integer(clarification.askedAtStateVersion) ||
    !integer(clarification.round) ||
    clarification.round > 3
  )
    return false;
  if (!questions.every(q => safeId(q.questionId) && typeof q.text === 'string' && q.text.length > 0 && Buffer.byteLength(q.text, 'utf8') <= 1024)) return false;
  const normalized = questions.map(q => ({ questionId: String(q.questionId), text: String(q.text) }));
  const refs = clarification.evidenceRefs;
  if (
    !Array.isArray(refs) ||
    !refs.every(ref => typeof ref === 'string' && Object.hasOwn(files, ref)) ||
    !refs.includes('tests/test_normalize.py') ||
    new Set(refs).size !== refs.length ||
    clarification.answer !== undefined
  )
    return false;
  if (
    !normalized.some(q => isSpecificConflictQuestion(q.text, requirement)) ||
    !same(
      owner.questionTextDigests,
      normalized.map(q => `sha256:${sha256Text(q.text)}`),
    )
  )
    return false;
  if (
    clarification.questionDigest !==
    computeClarificationQuestionDigest({
      taskId: task.taskId,
      runId: id.runId,
      askedAtStateVersion: clarification.askedAtStateVersion,
      round: clarification.round,
      questionId: clarification.questionId,
      questions: normalized,
      evidenceRefs: refs,
    })
  )
    return false;
  const last = turns.at(-1);
  if (!last || !record(last.proposal) || last.proposal.kind !== 'request-info' || !same(last.proposal.questionTextDigests, owner.questionTextDigests) || !same(last.proposal.evidenceRefs, refs))
    return false;
  const delivered = records(last.evidence);
  if (
    !delivered ||
    Object.entries(fileDigests).some(
      ([path, expected]) =>
        !delivered.some(
          item =>
            matches(item, { path, revisionDigest: revision, excerptDigest: expected, deliveredDigest: expected, truncated: false }) &&
            (path !== 'tests/test_normalize.py' || item.nonceObserved === true),
        ),
    )
  )
    return false;
  return accounted(turns, commands, owner, facts.runUsage, identity, task.configId, binding.model);
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const records = (value: unknown): Record<string, unknown>[] | null => (Array.isArray(value) && value.every(record) ? value : null);
const digest = (value: unknown): value is string => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,126}$/u.test(value) && !value.includes('..');
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const same = (a: unknown, b: unknown): boolean => a !== undefined && b !== undefined && computeCanonicalSha256(a) === computeCanonicalSha256(b);
const matches = (value: object, expected: Record<string, unknown>): boolean => Object.entries(expected).every(([key, wanted]) => Reflect.get(value, key) === wanted);

function accounted(
  turns: Record<string, unknown>[],
  commands: Record<string, unknown>[],
  owner: Record<string, unknown>,
  usage: unknown,
  identity: Record<string, unknown>,
  configId: string,
  model: string,
): boolean {
  const journal = journalSnapshotV02(owner.journal);
  const outcomes = record(owner.journal) ? records(owner.journal.outcomes) : null;
  const ledgers = records(owner.budgetLedgers);
  if (
    !journal ||
    !outcomes ||
    !ledgers ||
    journal.activeClaimId !== null ||
    journal.claims.length !== turns.length + commands.length ||
    journal.attempts.length !== journal.claims.length ||
    outcomes.length !== journal.claims.length ||
    !record(usage)
  )
    return false;
  const claimIds = new Set<string>();
  let input = 0,
    output = 0,
    tokens = 0,
    cost = 0;
  const settled = (claimId: string, producingAttemptId?: string): boolean => {
    if (claimIds.has(claimId)) return false;
    claimIds.add(claimId);
    const claim = journal.claims.find(row => row.claimId === claimId);
    const attempt = journal.attempts.find(row => row.claimId === claimId);
    return (
      !!claim &&
      claim.status === 'settled' &&
      !!attempt &&
      attempt.status === 'settled' &&
      attempt.attemptId === claim.attemptId &&
      (producingAttemptId === undefined || attempt.attemptId === producingAttemptId) &&
      outcomes.some(row => matches(row, { claimId, attemptId: attempt.attemptId, receiptId: attempt.outcomeReceiptId, outcome: 'observed' }) && digest(row.receiptDigest))
    );
  };
  for (const turn of turns) {
    if (!record(turn.request) || !record(turn.stateIdentity) || !record(turn.usage) || !digest(turn.responseDigest)) return false;
    const request = turn.request,
      observed = turn.usage;
    if (
      !matches(turn.stateIdentity, identity) ||
      !matches(request, { taskId: identity.taskId, runId: identity.runId, role: 'coder', purpose: 'propose-plan', configId, pricingPolicyId: configId, modelId: model }) ||
      !safeId(request.providerRequestId) ||
      !digest(request.contextDigest)
    )
      return false;
    if (!integer(observed.inputTokens) || !integer(observed.outputTokens) || !finite(observed.costUsd)) return false;
    const billable = observed.billableTokens ?? observed.inputTokens + observed.outputTokens;
    if (
      !integer(billable) ||
      billable < observed.inputTokens + observed.outputTokens ||
      !integer(request.maxInputTokens) ||
      request.maxInputTokens < observed.inputTokens ||
      !integer(request.maxOutputTokens) ||
      request.maxOutputTokens < observed.outputTokens ||
      !integer(request.maxBillableTokens) ||
      request.maxBillableTokens < billable ||
      !finite(request.maxCostUsd) ||
      request.maxCostUsd < observed.costUsd
    )
      return false;
    if (!settled(`claim-${request.providerRequestId}`)) return false;
    input += observed.inputTokens;
    output += observed.outputTokens;
    tokens += billable;
    cost += observed.costUsd;
  }
  if (commands.some(command => typeof command.actionId !== 'string' || !safeId(command.attemptId) || !settled(`claim-${command.actionId}`, command.attemptId))) return false;
  if (!matches(usage, { taskId: identity.taskId, runId: identity.runId, calls: turns.length, inputTokensCharged: input, outputTokensCharged: output })) return false;
  if (!ledgers.every(l => finite(l.limit) && finite(l.consumed) && l.consumed <= l.limit && same(l.reservations, []))) return false;
  return ['task', 'run'].every(scope => {
    const token = ledgers.find(l => l.scope === scope && l.kind === 'tokens');
    const charge = ledgers.find(l => l.scope === scope && l.kind === 'cost');
    return token?.consumed === tokens && finite(charge?.consumed) && Math.abs(charge.consumed - cost) <= 1e-9 * Math.max(1, cost);
  });
}
