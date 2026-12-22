/**
 * T029 entry: --prepare-fixtures <new-dir>, --campaign --evidence <dir>, or --evidence <campaign-dir>.
 * The profile must pin the prepared catalog. The real campaign uses the T028 preflight/conformance.
 *
 * C12 presents four plan approval prompts (initial plan and three material replans), each followed
 * by a feedback prompt. The operator script needed to exercise the cap is:
 * reject, revise, reject, revise, reject, revise, reject, revise.
 * Approval: CASE C12: approval required for task <taskId>.
 *   action: <action>
 *   necessity: <necessity>
 *   targets: <targets or none>
 *   consequences: <consequences>
 *   verification: <verificationStatus>
 *   decision: <decisionId> v<requestVersion> <presentationDigest>
 * Type "approve" or "reject" (anything else aborts with no decision):
 * After each reject: Decision recorded: reject.
 * Feedback: CASE C12: feedback required for task <taskId>.
 * Type "revise" or "terminate" (anything else leaves the task paused):
 * No decisions are preloaded here; obtain operator pre-authorization before the real invocation.
 */
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { operatorProvisioningFor } from '../../../src/runtime/real-tier-host-operator.ts';
import { resolveRealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { createOperatorFeedbackSource, stdioOperator } from '../../../src/runtime/real-tier-case-operator.ts';
import type { TrustedReplanDirection } from '../../../src/uc03/repair-types.ts';
import { assembleCase, sequentialCases } from '../support/uc03/original-case-store.ts';
import { runCampaign, type CampaignOptions, type CampaignResult } from './uc03-success-real-run.ts';
import { runRepairStage, verifyRepairDirection } from './uc03-repair-real-cases.ts';
import { prepareRepairFixtures } from './uc03-repair-real-fixtures.ts';
import { checkRepairEvidence } from './uc03-repair-real-evidence.ts';

/** Uses the unchanged T028 campaign preflight, identity conformance and artifact writer. */
export async function runRepairCampaign(options: Omit<CampaignOptions, 'mode' | 'runCases'>): Promise<CampaignResult> {
  const directions = new Map<string, TrustedReplanDirection>();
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
      if (!dependencies) throw new Error('REPAIR_ASSEMBLY_MISSING');
      const base = dependencies;
      // The stage awaits each case before requesting the next, so a provisioned store runs them one at a time.
      const cases = sequentialCases((caseId: string) =>
        assembleCase(assemble, {
          ...base,
          stateRoot: join(options.stateRoot ?? initial.profile.stateRoot, stage.campaignId ?? '', caseId),
          verifyDirection: (state, direction) => verifyRepairDirection(directions, state, direction),
        }),
      );
      try {
        return await runRepairStage(cases.assemble, { ...stage, directions, decideFeedback: options.operators === undefined ? undefined : createOperatorFeedbackSource(options.operators) });
      } catch {
        return [{ record: { stage: 'case', outcome: 'fail', reasonCode: 'repair-stage-failed' } }];
      } finally {
        cases.finish();
      }
    },
  });
}

export async function repairEntry(args: readonly string[]): Promise<number> {
  if (args.length === 2 && args[0] === '--prepare-fixtures' && args[1]) {
    process.stdout.write(`${await prepareRepairFixtures(process.cwd(), args[1])}\n`);
    return 0;
  }
  if (args.length === 2 && args[0] === '--evidence' && args[1]) {
    const result = checkRepairEvidence(args[1]);
    process.stdout.write(`${result.output}\n`);
    return result.exitCode;
  }
  if (args.length !== 3 || args[0] !== '--campaign' || args[1] !== '--evidence' || !args[2]) {
    process.stdout.write('REPAIR_REFUSED arguments\n');
    return 2;
  }
  const operators = stdioOperator();
  try {
    const result = await runRepairCampaign({ env: process.env, ...(await operatorProvisioningFor(process.env)), repositoryRoot: process.cwd(), evidenceDir: args[2], operators });
    process.stdout.write(`${result.output}\n`);
    return result.exitCode;
  } finally {
    operators.close?.();
  }
}
const invoked = process.argv[1];
if (invoked !== undefined && resolve(invoked) === resolve(fileURLToPath(import.meta.url))) {
  void repairEntry(process.argv.slice(2)).then(
    code => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write('REPAIR_REFUSED unexpected-failure\n');
      process.exitCode = 2;
    },
  );
}
