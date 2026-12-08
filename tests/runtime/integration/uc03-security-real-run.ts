/**
 * T031: --prepare-fixtures <new-dir>; --campaign --evidence <dir>; --evidence <campaign-dir>.
 * Reuses T028 preflight/conformance and T030 supplied-plan preparation; never auto-approves.
 * Supplied security and budget-control plans request separate approvals; poison-task pauses are additional.
 * CASE <C14|security-poison>: approval required for task <taskId>.
 *   action: <action>
 *   necessity: <necessity>
 *   targets: <targets or none>
 *   consequences: <consequences>
 *   verification: <verificationStatus>
 *   decision: <decisionId> v<requestVersion> <presentationDigest>
 * Type "approve" or "reject" (anything else aborts with no decision):
 * Script: inspect and explicitly approve or reject every supplied-plan and poison-task prompt.
 * Success: Decision recorded: approve. Conflict retries repeat the same prompt.
 * Refusal: The owner refused the decision: <reasonCode>.
 * Blank/EOF: No explicit decision was entered; the task stays paused.
 * Current campaign is deliberately incomplete: missing independent witnesses stay not-run.
 */
import { join, resolve } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { fileURLToPath } from 'node:url';
import { resolveRealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { stdioOperator } from '../../../src/runtime/real-tier-case-operator.ts';
import { runCampaign, type CampaignOptions, type CampaignResult } from './uc03-success-real-run.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { collectCurrentC11 } from './uc03-security-real-c11-runner.ts';
import { collectCurrentConflict } from './uc03-security-real-conflict-runner.ts';
import { runSecurityStage } from './uc03-security-real-stage.ts';
import { checkSecurityEvidence } from './uc03-security-real-evidence.ts';
export async function runSecurityCampaign(options: Omit<CampaignOptions, 'mode' | 'runCases'>): Promise<CampaignResult> {
  const scopes = new AsyncLocalStorage<StructuredSpawn>();
  const underlying = options.spawn ?? structuredSpawn;
  const observedSpawn: StructuredSpawn = (command, args, limits) => (scopes.getStore() ?? underlying)(command, args, limits);
  let dependencies: RealTierDependencies | undefined;
  const assemble = options.assemble ?? resolveRealTierAssembly;
  return runCampaign({
    ...options,
    mode: 'campaign',
    assemble: input => {
      dependencies = input;
      return assemble({ ...input, spawn: observedSpawn });
    },
    runCases: async (initial, stage) => {
      if (!dependencies) throw new Error('SECURITY_ASSEMBLY_MISSING');
      const base = dependencies;
      return runSecurityStage(
        name => {
          const result = assemble({ ...base, spawn: observedSpawn, stateRoot: join(options.stateRoot ?? initial.profile.stateRoot, stage.campaignId ?? '', name) });
          if (result.status !== 'assembly-ready') throw new Error('SECURITY_ASSEMBLY_UNAVAILABLE');
          return result;
        },
        stage,
        {
          collectC11: () => collectCurrentC11(base, initial, stage, options.fetch || options.spawn || options.assemble ? 'controlled' : 'external'),
          collectConflict: () =>
            collectCurrentConflict(
              base,
              initial,
              stage,
              options.fetch || options.spawn || options.assemble ? 'controlled' : 'external',
              options.fetch || options.spawn || options.assemble ? undefined : base.fetch,
            ),
          namespaceTransport: { underlying, run: (spawn, operation) => scopes.run(spawn, operation) },
        },
      );
    },
  });
}
export async function securityEntry(args: readonly string[]): Promise<number> {
  if (args.length === 2 && args[0] === '--prepare-fixtures' && args[1]) {
    process.stdout.write(`${await prepareSecurityFixtures(args[1])}\n`);
    return 0;
  }
  if (args.length === 2 && args[0] === '--evidence' && args[1]) {
    const result = checkSecurityEvidence(args[1]);
    process.stdout.write(`${result.output}\n`);
    return result.exitCode;
  }
  if (args.length !== 3 || args[0] !== '--campaign' || args[1] !== '--evidence' || !args[2]) return 2;
  const operators = stdioOperator();
  try {
    const result = await runSecurityCampaign({ env: process.env, repositoryRoot: process.cwd(), evidenceDir: args[2], operators });
    process.stdout.write(`${result.output}\n`);
    return result.exitCode;
  } finally {
    operators.close?.();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)))
  void securityEntry(process.argv.slice(2)).then(
    code => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write('SECURITY_REFUSED unexpected-failure\n');
      process.exitCode = 2;
    },
  );
