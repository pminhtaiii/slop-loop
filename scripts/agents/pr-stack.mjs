import { assertNewBranch } from './pr-conventions.mjs';

export function validateParent(base) {
  if (base === undefined || base === 'main') return;
  if (typeof base !== 'string') throw new Error('Invalid parent branch.');
  try {
    assertNewBranch(base);
  } catch {
    throw new Error('The pilot only publishes to main or a scoped feature parent.');
  }
}

// A child remains a draft until the same PR has been retargeted to main.
export function bindParent(command, requested, record, branch) {
  validateParent(record.base);
  if (record.base === branch) throw new Error('A stack parent must be distinct from the child.');
  if (requested && requested !== record.base) {
    if (requested !== 'main' || !record.pr) throw new Error('Conflicting recorded base.');
    // publishCommand verifies the recorded PR number and live base before saving.
    record.base = 'main';
    delete record.localVerifiedHead;
    delete record.localVerification;
    delete record.verification;
  }
  if (record.base !== 'main') {
    assertNewBranch(branch);
    if (['ready', 'complete', 'prepare-next'].includes(command)) throw new Error('Retarget the PR and republish against main first.');
  }
}
