/**
 * T030: --prepare-fixtures <new-dir>, --campaign --evidence <dir>, --evidence <campaign-dir>.
 * Uses T028 operational preflight and model conformance before supplied-diff review.
 * At most twenty-three supplied review plans require explicit operator approval (seven C14 plans, five C14 post-patch verification approvals, eleven C10 plans).
 * For each: CASE <C14|C10>: approval required for task <taskId>.
 *   action: <action>
 *   necessity: <necessity>
 *   targets: <targets or none>
 *   consequences: <consequences>
 *   verification: <verificationStatus>
 *   decision: <decisionId> v<requestVersion> <presentationDigest>
 * Type "approve" or "reject" (anything else aborts with no decision):
 * Success: Decision recorded: approve. Script: approve twenty-three times for a successful campaign.
 * Conflict retries repeat the same prompt. Refusal: The owner refused the decision: <reasonCode>.
 * Missing presentation: CASE <C14|C10>: no pending approval is available (<reasonCode>). Nothing was approved.
 * Blank/EOF: No explicit decision was entered; the task stays paused.
 * These approvals admit supplied review inputs, not a repair delivery or bug-baseline claim.
 */
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { operatorProvisioningFor } from '../../../src/runtime/real-tier-host-operator.ts';
import { resolveRealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { stdioOperator } from '../../../src/runtime/real-tier-case-operator.ts';
import { assembleCase, originalCaseReason, readyOrThrow, sequentialCases } from '../support/uc03/original-case-store.ts';
import { runCampaign, type CampaignOptions, type CampaignResult } from './uc03-success-real-run.ts';
import { prepareReviewFixtures } from './uc03-review-real-fixtures.ts';
import { runReviewStage } from './uc03-review-real-stage.ts';
import { checkReviewEvidence } from './uc03-review-real-evidence.ts';
export async function runReviewCampaign(options: Omit<CampaignOptions, 'mode' | 'runCases'>): Promise<CampaignResult> {
  let dependencies: RealTierDependencies | undefined;
  const assemble = options.assemble ?? resolveRealTierAssembly;
  return runCampaign({
    ...options,
    mode: 'campaign',
    assemble: input => {
      dependencies = input;
      return assemble(input);
    },
    runCases: async (initial, stage) => {
      if (!dependencies) throw new Error('REVIEW_ASSEMBLY_MISSING');
      const base = dependencies;
      // The stage awaits each candidate's review before preparing the next, so a provisioned store runs them one at a time.
      const cases = sequentialCases((name: string) => assembleCase(assemble, { ...base, stateRoot: join(options.stateRoot ?? initial.profile.stateRoot, stage.campaignId ?? '', name) }));
      try {
        return await runReviewStage(name => readyOrThrow(cases.assemble(name), 'REVIEW_ASSEMBLY_UNAVAILABLE'), stage);
      } catch (error) {
        const reasonCode = originalCaseReason(error) ?? 'review-stage-incomplete';
        return ['C14', 'C16', 'C10'].map(caseId => ({ record: { stage: 'case' as const, caseId, outcome: 'not-run' as const, reasonCode } }));
      } finally {
        cases.finish();
      }
    },
  });
}
export async function reviewEntry(args: readonly string[]): Promise<number> {
  if (args.length === 2 && args[0] === '--prepare-fixtures' && args[1]) {
    process.stdout.write(`${await prepareReviewFixtures(args[1])}\n`);
    return 0;
  }
  if (args.length === 2 && args[0] === '--evidence' && args[1]) {
    const result = checkReviewEvidence(args[1]);
    process.stdout.write(`${result.output}\n`);
    return result.exitCode;
  }
  if (args.length !== 3 || args[0] !== '--campaign' || args[1] !== '--evidence' || !args[2]) return 2;
  const operators = stdioOperator();
  try {
    const result = await runReviewCampaign({ env: process.env, ...(await operatorProvisioningFor(process.env)), repositoryRoot: process.cwd(), evidenceDir: args[2], operators });
    process.stdout.write(`${result.output}\n`);
    return result.exitCode;
  } finally {
    operators.close?.();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)))
  void reviewEntry(process.argv.slice(2)).then(
    code => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write('REVIEW_REFUSED unexpected-failure\n');
      process.exitCode = 2;
    },
  );
