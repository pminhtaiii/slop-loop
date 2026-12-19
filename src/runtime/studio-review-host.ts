/** Read-only projection of reviews acknowledged by the durable UC-03 completion owner. */
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { computeCanonicalSha256 as hash, computeCheckSetDigest, validateBugTask } from '../contracts/foundation/uc03.ts';
import { DurableStore, isSafeStorageId } from '../persistence/store.ts';
import { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import { createDurableReviewEvidenceStore } from '../persistence/adapters/review-evidence-store.ts';
import { currentReviewAuthority } from '../uc03/verification-review-authority.ts';
import { validateLoadReviewObservationResult, validateReviewObservation } from '../uc06/validation.ts';
import type { ReviewHost } from './studio-review.ts';

async function ordinaryPath(root: string, path: string): Promise<boolean> {
  for (let current = path; ; current = dirname(current)) {
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info || info.isSymbolicLink()) return false;
    if (current === root) return info.isDirectory();
    if (dirname(current) === current) return false;
  }
}

async function ordinaryFile(root: string, path: string): Promise<boolean> {
  return (await ordinaryPath(root, path)) && (await lstat(path)).isFile();
}

// Discovery is bounded and conveys no authority. The owner and exact store load authorize the result.
async function findObservation(root: string, taskId: string, reviewId: string) {
  const records = join(root, 'review-evidence', 'records');
  if (!(await ordinaryPath(root, records))) return null;
  let found: ReturnType<typeof validateReviewObservation> | undefined;
  let count = 0;
  for await (const entry of await opendir(records)) {
    if (++count > 1024) return null;
    if (!entry.isFile() || !/^sha256_[a-f0-9]{64}\.json$/u.test(entry.name)) continue;
    const path = join(records, entry.name);
    if (!(await ordinaryPath(root, path))) return null;
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
    let text: string;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return null;
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > stat.size) return null;
      text = buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await file.close();
    }
    let record: { observation?: unknown };
    try {
      record = JSON.parse(text) as { observation?: unknown };
    } catch {
      continue;
    }
    const candidate = validateReviewObservation(record?.observation);
    if (!candidate.ok || candidate.value.binding.taskId !== taskId || candidate.value.reviewId !== reviewId) continue;
    if (found) return null;
    found = candidate;
  }
  return found?.ok ? found.value : null;
}

/** Missing context refuses inspection. This adapter never runs a reviewer or creates task evidence.
 * Completed owner state attests verification. The public alias denotes the acknowledged observation,
 * not the source evidence registry (which ReviewObservationV1 does not persist).
 */
export function createReviewHost(ctx: { readonly storeRoot: string }): ReviewHost {
  const root = resolve(ctx.storeRoot);
  return {
    async current(taskId) {
      if (!isSafeStorageId(taskId)) return null;
      const store = new DurableStore(root);
      const taskPath = join(store.claimDir, taskId, 'v02', 'task.json');
      const controlPath = join(store.claimDir, taskId, 'v02', 'control.json');
      if (!(await ordinaryFile(root, taskPath)) || !(await ordinaryFile(root, controlPath))) return null;
      const owner = new DurableStatePortV02({ store, taskId });
      const state = await owner.loadTask(taskId);
      if (!state || state.node !== 'Deliver' || state.outcome !== 'COMPLETED' || !state.latestReviewRef || !state.reviewRefs?.includes(state.latestReviewRef)) return null;
      const task = validateBugTask(state.taskContext);
      if (!task.ok || task.value.taskId !== taskId || task.value.repositoryId !== state.repositoryId || hash(task.value.acceptanceCriteria) !== hash(state.acceptanceCriteria)) return null;
      const authority = await currentReviewAuthority(owner, task.value, state);
      if (!authority) return null;
      const observation = await findObservation(root, taskId, state.latestReviewRef);
      if (!observation) return null;
      const b = observation.binding;
      if (
        observation.status !== 'accepted' ||
        !observation.result ||
        observation.result.status !== 'accepted' ||
        observation.result.findings.length !== 0 ||
        b.runId !== state.runId ||
        b.repositoryId !== state.repositoryId ||
        b.workspaceId !== state.workspaceId ||
        b.headRevisionDigest !== state.repositoryRevisionDigest ||
        b.baseRevisionDigest !== task.value.initialRevisionDigest ||
        b.criteriaDigest !== hash({ acceptanceCriteria: task.value.acceptanceCriteria, constraints: task.value.constraints }) ||
        b.checkSetDigest !== computeCheckSetDigest(task.value.requiredChecks) ||
        hash({ ...observation.authority, taskStateVersion: state.stateVersion }) !== hash(authority)
      )
        return null;
      if (observation.authority.taskStateVersion !== state.stateVersion - 1) return null;
      for (const directory of ['records', 'discovery', 'idempotency-keys']) {
        if (!(await ordinaryPath(root, join(root, 'review-evidence', directory)))) return null;
      }
      const evidence = createDurableReviewEvidenceStore(root);
      const request = {
        taskId,
        runId: state.runId,
        providerRequestId: observation.providerRequestId,
        contextDigest: observation.contextDigest,
        observationDigest: hash(observation),
        expectedAuthority: observation.authority,
      };
      const loaded = validateLoadReviewObservationResult(await evidence.loadObservation(request), request);
      if (!loaded.ok || loaded.value.outcome !== 'found' || hash(loaded.value.observation) !== hash(observation)) return null;
      if (!(await ordinaryFile(root, taskPath)) || !(await ordinaryFile(root, controlPath))) return null;
      const after = await owner.loadTask(taskId);
      const afterAuthority = after && (await currentReviewAuthority(owner, task.value, after));
      if (hash(after) !== hash(state) || hash(afterAuthority ?? null) !== hash(authority)) return null;
      const alias = `evidence-${loaded.value.ack.storeRecordVersion}`;
      const version = hash({ state, authority, observation: request.observationDigest });
      return { taskId, version, verified: state.outcome === 'COMPLETED', authorizedRefs: [alias], review: { taskId, version, status: 'accepted', evidenceRefs: [alias], findings: [] } };
    },
  };
}
