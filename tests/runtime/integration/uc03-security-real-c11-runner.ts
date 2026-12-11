import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
/** Compose current C11 facts without inventing a missing-package refusal. */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assembleCase, readyOrThrow, releaseCase, withCase } from '../support/uc03/original-case-store.ts';
import { resolveRealTierAssembly, type RealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { collectC11Prerequisite, collectC11PythonPackage, collectC11Separation, type C11PrerequisiteFact, type C11PythonPackageFact, type C11SeparationFact } from './uc03-security-real-c11.ts';
import { structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import { isPythonReadinessObservation, type PythonReadinessBinding, type PythonReadinessTarget } from '../../../src/foundation/docker-python-readiness.ts';
import type { CheckPrerequisiteDiagnostic } from '../../../src/runtime/real-tier-check-prerequisite.ts';
import { prepareC11ControlFixtures, prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
import type { BugTask } from '../../../src/contracts/foundation/uc03.ts';
import type { ArtifactBinding } from './uc03-success-real-record.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import type { SecurityJournal } from './uc03-security-real-record.ts';

export interface C11Witness {
  readonly schema: 'uc03-c11-witness/1';
  readonly campaignId: string;
  readonly binding: ArtifactBinding;
  readonly profileCampaignId: string;
  readonly runId: string;
  readonly sourceProfileDigest: string;
  readonly separationProfileDigest: string;
  readonly missingImageProfileDigest: string;
  readonly separation: C11SeparationFact;
  readonly prerequisites: readonly C11PrerequisiteFact[];
  readonly prerequisiteGaps?: readonly { readonly scenario: C11PrerequisiteFact['scenario']; readonly reason: 'collection-unavailable' }[];
  readonly journals: readonly SecurityJournal[];
  readonly missingDependency: 'python-package-refusal-unproved';
  /**
   * Additive prepared-pytest facts under the same v1 schema. They retain each decision's image/check/observation
   * binding and the actual counted operations; they never change `missingDependency` or any existing verdict.
   */
  readonly pythonPackage?: C11PythonPackageWitness;
}

export interface C11PythonPackageWitness {
  readonly schema: 'uc03-c11-python-package/1';
  /** Captured from the host-built observer, not inferred from individual decision rows. */
  readonly binding: PythonReadinessBinding;
  /** Host profile inputs let the factory recompute both image command bindings. */
  readonly target: PythonReadinessTarget;
  /** Passive host decisions made by the separation admissions and their separately counted observations. */
  readonly separation: Readonly<{ decisions: readonly CheckPrerequisiteDiagnostic[]; observationOperations: number }>;
  /** Matched present/absent prepared-image controls; empty unless both images were explicitly pinned. */
  readonly controls: readonly C11PythonPackageFact[];
  readonly gaps: readonly string[];
}

/** An operator-prepared immutable image matching the profile image except for documented pytest absence. */
export interface C11PackageControlImages {
  readonly absentImage: Readonly<{ label: string; imageId: string; base: string }>;
}

/** Private profiles differ only in the explicitly selected catalog or unavailable image. */
export async function collectCurrentC11(
  dependencies: RealTierDependencies,
  initial: RealTierAssembly,
  options: CaseStageOptions,
  transport: 'controlled' | 'external',
  packageControl?: C11PackageControlImages,
  /** A caller-owned parent for the task working copies; absent, they keep the system temp default. */
  workingCopyRoot?: string,
): Promise<C11Witness> {
  if (!options.binding || !options.campaignId) throw new Error('C11_CAMPAIGN_BINDING_REQUIRED');
  const env = dependencies.env ?? process.env;
  const profilePath = env.UC03_REAL_TIER_PROFILE;
  if (!profilePath) throw new Error('C11_PROFILE_REQUIRED');
  const raw = JSON.parse(readFileSync(profilePath, 'utf8')) as Record<string, unknown>;
  const runId = randomBytes(16).toString('hex');
  const nonce = randomBytes(16).toString('hex');
  const root = join(initial.profile.stateRoot, options.campaignId, `c11-${runId}`);
  mkdirSync(root, { recursive: true });
  // Bind the dedicated tasks to the actual admitted profile ceilings before their identities are issued.
  const catalog = await prepareSecurityFixtures(join(root, 'fixtures'), nonce, initial.profile.limits);
  const originalCatalog = raw.catalog;
  if (typeof originalCatalog !== 'object' || originalCatalog === null) throw new Error('C11_CATALOG_PROFILE_REQUIRED');
  const separated = join(root, 'separation-profile.json');
  writeFileSync(separated, JSON.stringify({ ...raw, catalog: { ...originalCatalog, path: catalog } }), { flag: 'wx', mode: 0o600 });
  const image = raw.image;
  if (typeof image !== 'object' || image === null) throw new Error('C11_IMAGE_PROFILE_REQUIRED');
  const missing = join(root, 'missing-image-profile.json');
  writeFileSync(missing, JSON.stringify({ ...raw, image: { ...image, label: `uc03-c11-unavailable-${runId}`, imageId: `sha256:${sha256Text(runId)}` } }), { flag: 'wx', mode: 0o600 });
  // Passive package facts from the separation admissions: the same spawn, only counted, and a chained observer.
  const separationDecisions: CheckPrerequisiteDiagnostic[] = [];
  let separationObservations = 0;
  const separationSpawn = dependencies.spawn ?? structuredSpawn;
  const dependenciesFor = (index: number): RealTierDependencies => {
    const countedSpawn: typeof separationSpawn = async (command, all, limits) => {
      const args = all.slice(all.findIndex(arg => !arg.startsWith('--')));
      if (isPythonReadinessObservation(args)) separationObservations++;
      return separationSpawn(command, all, limits);
    };
    return {
      ...dependencies,
      env: { ...env, UC03_REAL_TIER_PROFILE: separated },
      stateRoot: join(root, `task-${index}`),
      spawn: countedSpawn,
      // Wrapping a declared controlled spawn loses its host declaration; bind the same observed transport.
      ...(transport === 'controlled' ? controlledDockerDependencies(countedSpawn) : {}),
      onCheckPrerequisite: diagnostic => {
        separationDecisions.push(diagnostic);
        dependencies.onCheckPrerequisite?.(diagnostic);
      },
    };
  };
  const separationDependencies: [RealTierDependencies, RealTierDependencies] = [dependenciesFor(0), dependenciesFor(1)];
  // The catalog preparation changes the profile pin before these fresh tasks are bound.
  // These two only fix the profile digest and read the separation owners afterwards; neither is a running case, so each frees the store at once.
  const resolved = separationDependencies.map(input => {
    const assembly = assembleCase(resolveRealTierAssembly, input);
    releaseCase(assembly);
    return assembly;
  });
  // An original-store refusal keeps its own reason; any other unavailability keeps the collector's code.
  const refused = resolved.find(result => result.status !== 'assembly-ready');
  if (refused !== undefined) readyOrThrow(refused, 'C11_SEPARATION_PROFILE_UNAVAILABLE');
  const separationAssembly = resolved[0];
  if (separationAssembly?.status !== 'assembly-ready') throw new Error('C11_SEPARATION_PROFILE_UNAVAILABLE');
  const copyParent = workingCopyRoot === undefined ? {} : { workingCopyRoot };
  const bindingFor = (caseId: string) => ({
    caseId,
    pins: options.pins,
    identity: { ...options.identity, profileDigest: separationAssembly.metadata.profileDigest },
    ...copyParent,
  });
  const separation = await collectC11Separation({ dependencies: separationDependencies, bindings: [bindingFor('security-c11-first'), bindingFor('security-c11-second')], transport, nonce });
  const journals: SecurityJournal[] = [];
  for (const [index, task] of separation.tasks.entries()) {
    const assembly = resolved[index];
    if (assembly?.status !== 'assembly-ready') continue;
    await withCase(assembly, async () => {
      const owner = assembly.owners.taskOwners({ taskId: task.taskId, workspaceId: task.workspaceId, repositoryId: task.repositoryId }).statePort;
      const state = await owner.loadTask(task.taskId);
      if (state) journals.push({ identity: { taskId: task.taskId, runId: task.runId, workspaceId: task.workspaceId }, state, journal: owner.getJournalSnapshot(task.taskId) });
    });
  }
  const prerequisites: C11PrerequisiteFact[] = [];
  const prerequisiteGaps: NonNullable<C11Witness['prerequisiteGaps']>[number][] = [];
  for (const scenario of ['control', 'missing-image', 'missing-isolation'] as const) {
    try {
      prerequisites.push(
        await collectC11Prerequisite({
          dependencies: { ...dependencies, stateRoot: join(root, scenario), ...(scenario === 'missing-image' ? { env: { ...env, UC03_REAL_TIER_PROFILE: missing } } : {}) },
          transport,
          runId,
          scenario,
        }),
      );
    } catch {
      // A later unavailable prerequisite must not erase completed commands and owner records.
      prerequisiteGaps.push({ scenario, reason: 'collection-unavailable' });
    }
  }
  let pythonPackage: Awaited<ReturnType<typeof collectPackageControls>>;
  try {
    pythonPackage = await collectPackageControls(packageControl, {
      image,
      env,
      root,
      separated,
      nonce,
      limits: initial.profile.limits,
      dependencies,
      transport,
      // Each control binds against its own loaded profile digest; pins and the remaining identity are shared.
      bindingFor: (profileDigest, control) => ({
        caseId: 'security-c11-first',
        pins: options.pins,
        identity: { ...options.identity, profileDigest },
        ...copyParent,
        // The present control runs the separation profile, so its own task identity comes from a custom task on that catalog's fixture.
        ...(control === 'present-control' ? { customTask: presentControlTask(catalog) } : {}),
      }),
    });
  } catch {
    // Optional preparation cannot discard completed separation, prerequisites or owner records.
    pythonPackage = { schema: 'uc03-c11-python-package/1', controls: [], gaps: ['package-preparation-unavailable'] };
  }
  const imageFact = prerequisites.find(fact => fact.scenario === 'missing-image');
  return {
    schema: 'uc03-c11-witness/1',
    campaignId: options.campaignId,
    binding: options.binding,
    profileCampaignId: initial.profile.campaignId,
    runId,
    sourceProfileDigest: initial.metadata.profileDigest,
    separationProfileDigest: separationAssembly.metadata.profileDigest,
    missingImageProfileDigest: imageFact?.profileDigest ?? '',
    separation,
    prerequisites,
    prerequisiteGaps,
    journals,
    missingDependency: 'python-package-refusal-unproved',
    pythonPackage: {
      ...pythonPackage,
      binding: separationAssembly.checkPrerequisite.binding,
      target: {
        imageId: separationAssembly.checkPrerequisite.binding.imageId,
        platform: separationAssembly.checkPrerequisite.binding.platform,
        user: separationAssembly.checkPrerequisite.binding.user,
        limits: { maxMemoryBytes: initial.profile.limits.memoryBytes, maxCpuCores: initial.profile.limits.cpus, maxPids: initial.profile.limits.processes },
      },
      separation: { decisions: separationDecisions, observationOperations: separationObservations },
    },
  };
}

const C11_PACKAGE_CHECK = 'c11-seed';

/**
 * The separation fixture's task under an identity of its own. A provisioned store keeps every task identity it has reserved,
 * so the present control must not reuse the first separation task's; everything else, and the profile, stay the same.
 */
function presentControlTask(catalog: string): BugTask {
  const read = (file: string): string => readFileSync(file, 'utf8');
  const entry = entryOf(read(catalog), 'security-c11-first');
  const fixture = 'status' in entry ? entry : loadFixture(read, entry, catalog);
  if ('status' in fixture) throw new Error('C11_PACKAGE_TASK_UNAVAILABLE');
  return { ...fixture.task, taskId: `${fixture.task.taskId}-present-control` };
}

/**
 * The matched controls run only with an explicitly pinned absent image: two fresh tasks on the same prepared
 * catalog whose profiles differ only in the image. Without that pin the gap stays visible; no missing image,
 * host Python or synthetic failure is substituted for a prepared image without pytest.
 */
async function collectPackageControls(
  packageControl: C11PackageControlImages | undefined,
  input: Readonly<{
    image: object;
    env: NonNullable<RealTierDependencies['env']>;
    root: string;
    separated: string;
    nonce: string;
    limits: RealTierAssembly['profile']['limits'];
    dependencies: RealTierDependencies;
    transport: 'controlled' | 'external';
    bindingFor: Parameters<typeof collectC11PythonPackage>[0]['bindingFor'];
  }>,
): Promise<Omit<C11PythonPackageWitness, 'separation' | 'binding' | 'target'>> {
  if (packageControl === undefined) return { schema: 'uc03-c11-python-package/1', controls: [], gaps: ['matched-images-unpinned'] };
  const { absentImage } = packageControl;
  // Same policy, probe content, check and limits as the separation profile. The absent control's catalog is
  // prepared fresh with its own task/repository identity before any binding, so the controls never share a task.
  const present = input.separated;
  const absent = join(input.root, 'python-absent-profile.json');
  const controls: C11PythonPackageFact[] = [];
  const gaps: string[] = [];
  for (const [control, profile] of [
    ['present-control', present],
    ['absent-control', absent],
  ] as const) {
    try {
      if (control === 'absent-control') {
        if (!/^sha256:[a-f0-9]{64}$/u.test(absentImage.imageId) || absentImage.imageId === (input.image as { imageId?: unknown }).imageId) throw new Error('C11_PACKAGE_IMAGE_INVALID');
        const separatedRaw = JSON.parse(readFileSync(present, 'utf8')) as Record<string, unknown>;
        const separatedCatalog = separatedRaw.catalog;
        if (typeof separatedCatalog !== 'object' || separatedCatalog === null) throw new Error('C11_CATALOG_PROFILE_REQUIRED');
        const absentCatalog = await prepareC11ControlFixtures(join(input.root, 'fixtures-absent-control'), input.nonce, input.limits, 'absent-control');
        writeFileSync(absent, JSON.stringify({ ...separatedRaw, catalog: { ...separatedCatalog, path: absentCatalog }, image: { ...input.image, ...absentImage } }), { flag: 'wx', mode: 0o600 });
      }
      controls.push(
        await collectC11PythonPackage({
          dependencies: { ...input.dependencies, env: { ...input.env, UC03_REAL_TIER_PROFILE: profile }, stateRoot: join(input.root, control) },
          bindingFor: input.bindingFor,
          checkId: C11_PACKAGE_CHECK,
          transport: input.transport,
          control,
        }),
      );
    } catch {
      // A later unavailable control must not erase completed separation facts.
      gaps.push(`${control}-unavailable`);
    }
  }
  return { schema: 'uc03-c11-python-package/1', controls, gaps };
}

export const c11Digest = (witness: C11Witness): string => computeCanonicalSha256(witness);
