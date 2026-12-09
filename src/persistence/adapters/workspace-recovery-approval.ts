/** Fixed selected approval facts for recovery; callers already hold the canonical task lock. */
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256, validateApprovalBinding, type TaskState, type PolicyAuthorityRefV02 } from '../../contracts/foundation/uc03.ts';
import { validateDeveloperDirection, validateDecisionEvent, type PolicyProfile, type TrustedOperatorIdentity } from '../../contracts/approvals/contracts.ts';
import { workingCopyRoot } from '../../runtime/real-tier-working-copy.ts';
import { readEvents } from './approval-events.ts';
import { readStoredTaskControl, readStoredHistory } from './approval-types.ts';
import {
  recordedResolution,
  requestRecord,
  readJson,
  bindingIdentityDigest,
  readDecisionBindings,
  issuedBindingMatches,
  bindingMatchesContext,
  approvalContextOf,
  verificationContextOf,
  requestMatchesAuthority,
} from './state-port-v02-verification-records.ts';
import { readSettledPatchAncestryLocked } from './state-port-v02-journal.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';

export interface RecoveryApprovalInput {
  readonly approvalStorageDir: string;
  readonly operator: TrustedOperatorIdentity;
  readonly profile: PolicyProfile;
  readonly seedAuthority?: PolicyAuthorityRefV02 | null;
}
const same = (a: unknown, b: unknown) => computeCanonicalSha256(a) === computeCanonicalSha256(b);

export async function recoveryApproval(store: StatePortStore, task: TaskState, authority: PolicyAuthorityRefV02, input: RecoveryApprovalInput): Promise<unknown | null> {
  const { approvalStorageDir: dir, operator, profile } = input;
  workingCopyRoot(dir);
  const taskPath = join(dir, 'tasks', task.taskId, 'approvals');
  workingCopyRoot(taskPath);
  for (const name of ['control.json', 'history.json', 'events.json']) {
    const stat = lstatSync(join(taskPath, name), { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024)) return null;
  }
  const control = readStoredTaskControl(dir, task.taskId).value;
  const history = readStoredHistory(dir, task.taskId).value;
  const events = readEvents(dir, task.taskId).value;
  const consumed = readDecisionBindings(store, task.taskId);
  if (!control || !history || !events || !consumed || control.taskId !== task.taskId || control.repositoryId !== task.repositoryId || control.workspaceId !== task.workspaceId) return null;
  if (control.mode !== 'runnable' || control.pendingDecisionId !== null || control.continuationRef !== null || control.outstandingClaimRefs.length) return null;
  if (!same(profile.policyIdentity, { policyId: authority.policyId, policyVersion: authority.policyVersion, configId: authority.configId, configVersion: authority.configVersion })) return null;
  if (new Set(events.map(event => event.eventId)).size !== events.length || !events.every(event => validateDecisionEvent(event, profile).ok && event.runId === task.runId)) return null;
  const requests = [];
  const requestIds = new Set<string>();
  // Select the real request index, including orphan requests that have no event or history yet.
  for (const name of lstatSync(join(dir, 'decisions'), { throwIfNoEntry: false }) ? readdirSync(join(dir, 'decisions'), { withFileTypes: true }) : []) {
    if (!name.isDirectory()) return null;
    workingCopyRoot(join(dir, 'decisions', name.name));
    const requestStat = lstatSync(join(dir, 'decisions', name.name, 'request.json'), { throwIfNoEntry: false });
    if (!requestStat?.isFile() || requestStat.nlink !== 1 || requestStat.size > 65536) return null;
    const request = requestRecord(dir, name.name);
    if (!request) return null;
    if (request.taskId !== task.taskId) continue;
    if (
      request.decisionId !== name.name ||
      requestIds.has(request.decisionId) ||
      request.repositoryId !== task.repositoryId ||
      request.workspaceId !== task.workspaceId ||
      request.createdRunId !== task.runId
    )
      return null;
    requestIds.add(request.decisionId);
    requests.push(request);
    const created = events.filter(event => event.type === 'approval-request-created' && event.decisionId === request.decisionId);
    const terminal = recordedResolution(dir, task.taskId, request.decisionId, operator);
    if (
      created.length !== 1 ||
      created[0]?.outcome !== 'pending' ||
      !same(created[0].policyRef, { policyId: request.policyId, policyVersion: request.policyVersion, configId: request.configId, configVersion: request.configVersion }) ||
      terminal.status !== 'recorded' ||
      terminal.resolution.decision !== 'approved'
    )
      return null;
  }
  if (history.resolutions.length !== requests.length || new Set(history.resolutions.map(row => row.decisionId)).size !== history.resolutions.length) return null;
  if (history.resolutions.some(row => !requestIds.has(row.decisionId))) return null;
  // No partial or unbound auxiliary authority is treated as settled.
  if (history.assessments.length || history.claims.length) return null;
  const directions = new Set<string>();
  for (const row of history.directions) {
    if (
      directions.has(row.directionId) ||
      row.direction === 'end' ||
      !validateDeveloperDirection(row, { expectedTaskId: task.taskId, expectedVersion: row.expectedVersion, expectedEpoch: row.expectedEpoch, trustedOperator: operator }).ok
    )
      return null;
    directions.add(row.directionId);
    if (events.filter(event => event.type === 'developer-direction-recorded' && event.directionId === row.directionId).length !== 1) return null;
  }
  for (const event of events) {
    if (event.type === 'human-resolution-recorded' && !history.resolutions.some(row => row.eventId === event.eventId && row.decisionId === event.decisionId)) return null;
    if (event.decisionId !== null && !requestIds.has(event.decisionId)) return null;
    if (event.directionId !== null && !directions.has(event.directionId)) return null;
  }
  const publications = readJson<{ publications?: readonly { authorityRef: PolicyAuthorityRefV02 }[] }>(store.statePath(task.taskId, 'authority-publications.json'));
  const authorities = [...(input.seedAuthority ? [input.seedAuthority] : []), ...(publications?.publications?.map(row => row.authorityRef) ?? [])];
  for (const [decisionId, issued] of consumed) {
    const request = requests.find(row => row.decisionId === decisionId);
    if (!request || issued.bindingDigest !== bindingIdentityDigest({ ...request.binding, status: 'approved' })) return null;
    if (!authorities.some(ref => ref.issuerKeyRef === issued.issuerKeyRef && ref.decisionAuthorityGeneration === issued.decisionAuthorityGeneration && requestMatchesAuthority(request, ref)))
      return null;
  }
  if (task.plan) {
    const decisionId = task.activeDecisionId ?? task.plan.decisionRef;
    if (!decisionId) return null;
    const request = requests.find(row => row.decisionId === decisionId);
    if (!request) return null;
    let expectedTask = task;
    let expectedAuthority = authority;
    let purpose: 'current-verification' | 'historical-patch' = 'current-verification';
    if (['Verify', 'Review', 'Deliver', 'Repair'].includes(task.node) && !decisionId.startsWith('dec-verify-')) {
      const ancestry = await readSettledPatchAncestryLocked(store, { taskId: task.taskId, runId: task.runId, resultingRepositoryRevisionDigest: task.repositoryRevisionDigest });
      if (!ancestry || ancestry.originalTaskState.plan?.decisionRef !== decisionId) return null;
      expectedTask = ancestry.originalTaskState;
      expectedAuthority = ancestry.originalAuthorityRef;
      purpose = 'historical-patch';
    }
    const plan = expectedTask.plan;
    if (!plan || !requestMatchesAuthority(request, expectedAuthority)) return null;
    const context = purpose === 'historical-patch' ? verificationContextOf(decisionId, plan, expectedTask, expectedAuthority, purpose) : approvalContextOf(decisionId, plan, task, authority);
    const binding = { ...request.binding, status: 'approved' as const };
    if (!validateApprovalBinding(binding, context.approvalContext).ok || !bindingMatchesContext(binding, context.approvalContext)) return null;
    if (!issuedBindingMatches(store, task.taskId, decisionId, expectedAuthority.issuerKeyRef, expectedAuthority.decisionAuthorityGeneration, binding)) return null;
  } else if (task.activeDecisionId !== undefined || !['Validate', 'Investigate', 'NeedsInfo', 'Plan'].includes(task.node)) return null;
  return { control, history, events, requests, consumed: [...consumed.values()] };
}
