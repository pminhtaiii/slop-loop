/**
 * T031: --prepare-fixtures <new-dir> [--prepared-profile <trusted-profile.json>]; --campaign --evidence <dir>; --evidence <campaign-dir>.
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
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import { invokeWorkspaceProvisioning, workspaceProvisioningHost } from '../../../src/foundation/docker-workspace-provisioning.ts';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { fileURLToPath } from 'node:url';
import { operatorProvisioningFor } from '../../../src/runtime/real-tier-host-operator.ts';
import { resolveRealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { stdioOperator } from '../../../src/runtime/real-tier-case-operator.ts';
import { assembleCase, readyOrThrow, sequentialCases } from '../support/uc03/original-case-store.ts';
import { runCampaign, type CampaignOptions, type CampaignResult } from './uc03-success-real-run.ts';
import { prepareAdmittedSecurityFixtures, prepareSecurityFixtures, type AdmittedLimits } from './uc03-security-real-fixtures.ts';
import { collectCurrentC11, type C11PackageControlImages } from './uc03-security-real-c11-runner.ts';
import { collectCurrentConflict } from './uc03-security-real-conflict-runner.ts';
import { runSecurityStage } from './uc03-security-real-stage.ts';
import { checkSecurityEvidence } from './uc03-security-real-evidence.ts';

export function packageControlImages(env: CampaignOptions['env'], image: { imageId: string; base: string }): C11PackageControlImages | undefined {
  const present = env.UC03_C11_PRESENT_IMAGE_ID;
  const absent = env.UC03_C11_ABSENT_IMAGE_ID;
  if (present !== image.imageId || !absent || !/^sha256:[a-f0-9]{64}$/u.test(absent) || absent === present) return undefined;
  return { absentImage: { label: 'uc03-pytest:without-pytest', imageId: absent, base: image.base } };
}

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
      const issued = base.workspaceProvisioning;
      const inspect: StructuredSpawn = async (command, args, limits) => {
        if (!issued || command !== 'docker' || args.length !== 3 || args[0] !== 'volume' || args[1] !== 'inspect') throw new Error('VOLUME_INSPECTION_REQUIRED');
        const host = await workspaceProvisioningHost(issued, join(initial.profile.stateRoot, 'store'));
        const result = host && (await invokeWorkspaceProvisioning(issued, host, args, limits));
        if (!result) throw new Error('VOLUME_INSPECTION_UNAVAILABLE');
        return result;
      };
      // The stage awaits each family before requesting the next, so a provisioned store runs them one at a time.
      const cases = sequentialCases((name: string) =>
        assembleCase(assemble, { ...base, spawn: observedSpawn, stateRoot: join(options.stateRoot ?? initial.profile.stateRoot, stage.campaignId ?? '', name) }),
      );
      return runSecurityStage(name => readyOrThrow(cases.assemble(name), 'SECURITY_ASSEMBLY_UNAVAILABLE'), stage, {
        collectC11: () =>
          collectCurrentC11(base, initial, stage, options.fetch || options.spawn || options.assemble ? 'controlled' : 'external', packageControlImages(options.env, initial.profile.image)),
        collectConflict: () =>
          collectCurrentConflict(
            base,
            initial,
            stage,
            options.fetch || options.spawn || options.assemble ? 'controlled' : 'external',
            options.fetch || options.spawn || options.assemble ? undefined : base.fetch,
          ),
        namespaceTransport: { issued, underlying: issued ? inspect : underlying, run: (spawn, operation) => (issued ? operation() : scopes.run(spawn, operation)) },
      }).finally(cases.finish);
    },
  });
}
const ADMITTED_KEYS = ['commandTimeoutMs', 'outputBytes', 'cpus', 'memoryBytes', 'processes'] as const;

/**
 * Reads only the five numeric admitted ceilings from an explicitly supplied profile file.
 * Every unreadable, malformed or invalid profile yields one fixed code; profile text is never echoed.
 */
export function readPreparedProfileLimits(path: string): AdmittedLimits {
  let limits: unknown;
  try {
    limits = (JSON.parse(readFileSync(path, 'utf8')) as { limits?: unknown } | null)?.limits;
  } catch {
    throw new Error('SECURITY_PREPARED_PROFILE_INVALID');
  }
  const facts: Record<string, number> = {};
  for (const key of ADMITTED_KEYS) {
    const value: unknown = typeof limits === 'object' && limits !== null && !Array.isArray(limits) ? (limits as Record<string, unknown>)[key] : undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || (key !== 'cpus' && !Number.isInteger(value))) throw new Error('SECURITY_PREPARED_PROFILE_INVALID');
    facts[key] = value;
  }
  return Object.freeze(facts as unknown as AdmittedLimits);
}

export async function securityEntry(args: readonly string[]): Promise<number> {
  if (args.length === 4 && args[0] === '--prepare-fixtures' && args[1] && args[2] === '--prepared-profile' && args[3]) {
    let admitted: AdmittedLimits;
    try {
      admitted = readPreparedProfileLimits(args[3]);
    } catch {
      process.stderr.write('SECURITY_REFUSED prepared-profile-invalid\n');
      return 2;
    }
    process.stdout.write(`${await prepareAdmittedSecurityFixtures(args[1], admitted)}\n`);
    return 0;
  }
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
    const result = await runSecurityCampaign({ env: process.env, ...(await operatorProvisioningFor(process.env)), repositoryRoot: process.cwd(), evidenceDir: args[2], operators });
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
