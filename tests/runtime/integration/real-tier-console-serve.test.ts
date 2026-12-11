import { DockerWorkspaceManager } from '../../../src/foundation/docker-workspace-manager.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
/**
 * Feature 007 T017 (#267) integration tests:
 * End-to-end `runEvaluateCli(['serve', '--host', <real host file>])` over `real-tier-assembly.ts`
 * and `real-tier-console.ts` with controlled `fetch`, `spawn`, and `Date` clock doubles.
 * Zero live model calls and zero real Docker executions.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { runEvaluateCli } from '../../../src/cli/evaluate.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import type { BugTask } from '../../../src/contracts/foundation/uc03.ts';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { createHostAssembly, resolveRealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import type { GraderCapability } from '../../../src/runtime/real-tier-case-grade.ts';
import { createRealTierGraderCapability } from '../../../src/runtime/real-tier-grader.ts';
import { createRealTierConsoleFactory, REAL_CONSOLE_TOKEN_ENV } from '../../../src/runtime/real-tier-console.ts';
import { admitRealTierConsole, realTierHostDigestsOf } from '../../../src/runtime/real-tier-console-admission.ts';
import { REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS, REAL_TIER_DELIVERY_CONTRACT } from '../../../src/runtime/real-tier-owners.ts';
import { loadRealTierProfile, type RealTierEnvironment } from '../../../src/runtime/real-tier-profile.ts';
import { prepareUC03Host } from '../../../src/runtime/uc03-host-bootstrap.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';

const HOOK_KEY = '__uc03RealConsoleTestHook';
const REV = 'a'.repeat(40);
const MODEL = 'cmc/deepseek/deepseek-v4.1-flash';
const RETURNED_MODEL = 'deepseek-v4.1-flash';
const ENDPOINT_HOST = 'provider.invalid';
const ENDPOINT_HREF = `https://${ENDPOINT_HOST}/v1/messages`;
const API_KEY_SENTINEL = 'sentinel-real-console-key-01234567';
const GRADER_FILE = 'test_private_real_serve_oracle.py';
const GRADER_SECRET = 'GRADER_PRIVATE_REAL_SERVE_ORACLE_98765';
const FIXED_NOW_MS = Date.UTC(2026, 10, 26, 12, 0, 0);

const INITIAL_CALC_PY = ['class CalculationError(Exception):', '    pass', '', 'def divide(a, b):', '    return a / b', ''].join('\n');
const TEST_CALC_PY = [
  'from src.calculator import CalculationError, divide',
  '',
  'def test_div_zero():',
  '    try:',
  '        divide(10, 0)',
  '        assert False',
  '    except CalculationError:',
  '        pass',
  '',
].join('\n');
const PATCH_DIFF = [
  '--- a/src/calculator.py',
  '+++ b/src/calculator.py',
  '@@ -2,4 +2,6 @@',
  '     pass',
  ' ',
  ' def divide(a, b):',
  '+    if b == 0:',
  '+        raise CalculationError("division by zero")',
  '     return a / b',
  '',
].join('\n');

const GRADER_PROFILE = {
  profileId: 't017-real-console-profile',
  digest: `sha256:${sha256Text('t017-real-console-profile')}`,
  bounds: { timeoutMs: 10_000, maxCpuMs: 5_000, maxOutputBytes: 65_536, maxMemoryBytes: 536_870_912, maxProcesses: 8 },
};

const C01_CRITERIA = {
  digest: `sha256:${sha256Text('t017-real-console-c01-criteria')}`,
  criteria: [{ criterionId: 'crit-c01', caseId: 'C01', predicate: 'repair-success', hiddenCheckId: 'hidden-C01' }],
};

const C02_CRITERIA = {
  digest: `sha256:${sha256Text('t017-real-console-c02-criteria')}`,
  criteria: [{ criterionId: 'crit-c02', caseId: 'C02', predicate: 'clarification', hiddenCheckId: null }],
};

type ConsoleEnvelope<T> = Readonly<{ ok: true; result: T }> | Readonly<{ ok: false; error: string }>;

interface ExperimentViewShape {
  readonly id: string;
  readonly version: number;
  readonly status: string;
  readonly scope: string;
  readonly graded: boolean;
  readonly taskId: string | null;
  readonly runId: string | null;
  readonly workspaceId: string | null;
  readonly workflowClarification: {
    readonly questionId: string;
    readonly questionDigest: string;
    readonly questions: readonly { readonly questionId: string; readonly text: string }[];
  } | null;
  readonly answers: readonly unknown[];
  readonly control?: { readonly taskVersion: number; readonly controlVersion: number } | null | undefined;
  readonly workflowReport: {
    readonly mode: string;
    readonly tier: string;
    readonly isRealVerified: boolean;
    readonly cases: readonly {
      readonly caseId: string;
      readonly workflowOutcome: string;
      readonly grade: string;
      readonly gradeReason: string;
      readonly diagnostic?: string;
      readonly limitations: readonly string[];
      readonly returnedModel: string | null;
      readonly graderDigest: string | null;
    }[];
  } | null;
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

interface ApprovalPresentationShape {
  readonly taskId: string;
  readonly control: { readonly version: number; readonly mode: string };
  readonly binding: { readonly decisionId: string; readonly actionKind: string; readonly status: string };
  readonly presentation: { readonly requestVersion: number; readonly presentationDigest: string; readonly bindingFingerprint: string };
}

interface DecisionReplyShape {
  readonly outcome: string;
  readonly decisionId: string;
  readonly controlVersion: number;
  readonly requestVersion: number;
}

function resolveRepoRoot(): string {
  let cursor = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(join(cursor, 'package.json')) && existsSync(join(cursor, 'eval', 'uc03', 'manifest.json'))) return cursor;
    const parent = resolve(cursor, '..');
    if (parent === cursor) break;
    cursor = parent;
  }
  throw new Error('Could not locate repository root');
}

function realAssemblyModuleUrl(repoRoot: string): string {
  const isEmitted = fileURLToPath(import.meta.url).endsWith('.js');
  const rel = isEmitted ? join('dist', 'src', 'runtime', 'real-tier-assembly.js') : join('src', 'runtime', 'real-tier-assembly.ts');
  return pathToFileURL(join(repoRoot, rel)).href;
}

function hostImageUser(): string {
  if (typeof process.getuid !== 'function') return '1000:1000';
  const uid = process.getuid();
  if (uid === 0) return '1000:1000';
  const gid = typeof process.getgid === 'function' ? process.getgid() : uid;
  return `${uid}:${gid > 0 ? gid : uid}`;
}

function makeTask(tag: string, initialRevisionDigest: string): BugTask {
  return {
    taskId: `task-${tag}`,
    repositoryId: `repo-${tag}`,
    initialRevisionDigest,
    goal: 'Handle division by zero cleanly',
    observedBehavior: 'ZeroDivisionError on zero divisor',
    expectedBehavior: 'Raise CalculationError when divisor is zero',
    reproduction: 'pytest -q tests/test_calculator.py',
    acceptanceCriteria: ['Raises CalculationError on zero divisor'],
    constraints: ['Do not edit test files'],
    requiredChecks: [
      {
        checkId: 'check-1',
        executable: 'pytest',
        argv: ['-q', 'tests/test_calculator.py'],
        purpose: 'reproduction',
        workingDirectory: '/workspace/repo',
        timeoutMs: 2_000,
        maxOutputBytes: 65_536,
      },
    ],
    limits: { timeoutMs: 2_000, maxOutputBytes: 65_536, maxCpuCores: 1, maxMemoryBytes: 536_870_912, maxPids: 64 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 200_000, maxCostUsd: 2, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: 'config-v1',
    configVersion: '1.0.0',
  };
}

function createFetchDouble(mode: 'repair' | 'clarify' = 'repair') {
  const requests: { readonly role: string; readonly purpose: string }[] = [];
  let seq = 0;
  let askedClarification = false;

  const fakeFetch: typeof globalThis.fetch = async (_input, init) => {
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const parsedBody = JSON.parse(bodyText) as { messages?: { content?: string }[] };
    const prompt = JSON.parse(parsedBody.messages?.[0]?.content ?? '{}') as {
      task?: { evidenceRefs?: readonly string[]; plan?: { decisionRef?: string } };
      request?: { role?: string; purpose?: string };
      untrustedEvidence?: readonly unknown[];
    };
    const role = prompt.request?.role ?? 'unknown';
    const purpose = prompt.request?.purpose ?? 'unknown';
    requests.push({ role, purpose });

    let replyObj: unknown;
    if (role === 'reviewer') {
      replyObj = { status: 'accepted', findings: [] };
    } else if (purpose === 'propose-plan' || purpose === 'propose-replan') {
      const hasEvidence = (prompt.task?.evidenceRefs?.length ?? 0) > 0 || (prompt.untrustedEvidence?.length ?? 0) > 0;
      if (!hasEvidence) {
        replyObj = { kind: 'inspect', proposalId: `insp-${++seq}`, operation: 'read_file', args: { path: 'src/calculator.py' } };
      } else if (mode === 'clarify' && !askedClarification) {
        askedClarification = true;
        replyObj = {
          kind: 'request-info',
          proposalId: `clarify-${++seq}`,
          questions: [{ questionId: 'q-denominator', text: 'Should divide raise CalculationError on zero?' }],
          evidenceRefs: ['src/calculator.py'],
        };
      } else {
        replyObj = {
          kind: 'propose-plan',
          proposalId: `plan-${++seq}`,
          diagnosis: 'divide() does not guard b == 0 before dividing.',
          strategy: 'Guard b == 0 in divide() and raise CalculationError.',
          suspectedLocations: ['src/calculator.py'],
          scopedPaths: ['src/calculator.py'],
          evidenceRefs: ['src/calculator.py'],
        };
      }
    } else {
      replyObj = {
        kind: 'propose-patch',
        proposalId: `patch-${++seq}`,
        diff: PATCH_DIFF,
        targetPaths: ['src/calculator.py'],
        approvedPlanRef: prompt.task?.plan?.decisionRef ?? '',
      };
    }

    return new Response(
      JSON.stringify({
        id: `msg_${++seq}`,
        type: 'message',
        role: 'assistant',
        model: RETURNED_MODEL,
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(replyObj) }],
        usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 0 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  return { fetch: fakeFetch, requests };
}

function createSpawnDouble(options: { versionFail?: boolean; imageFail?: boolean; imageIdOverride?: string } = {}) {
  const volumeSub = createVolumeSpawn(undefined, {
    onExec: async args => {
      if (args.some(a => a.includes('target=/workspace/scratch'))) {
        const repoMount = args.find(a => a.includes('target=/workspace/repo'));
        const source = repoMount?.match(/source=([^,]+)/u)?.[1];
        const vol = source ? volumeSub.volumes.get(source) : undefined;
        const calcText = vol?.get('src/calculator.py')?.toString('utf8') ?? '';
        return calcText.includes('raise CalculationError') ? { exitCode: 0, stdout: '1 passed\n', stderr: '', timedOut: false } : { exitCode: 1, stdout: '1 failed\n', stderr: '', timedOut: false };
      }
      return undefined;
    },
  });
  const hiddenChecks: { readonly args: readonly string[] }[] = [];
  const state = { versionFail: options.versionFail ?? false, imageFail: options.imageFail ?? false };

  const spawn: StructuredSpawn = async (command, rawArgs, spawnOpts) => {
    const args = rawArgs.slice(rawArgs.findIndex(arg => !arg.startsWith('--')));
    if (command !== 'docker') return { exitCode: 1, stdout: '', stderr: 'unexpected command', timedOut: false };
    if (args[0] === 'version') {
      return state.versionFail ? { exitCode: 1, stdout: '', stderr: 'daemon unavailable', timedOut: false } : { exitCode: 0, stdout: '27.3.1\n', stderr: '', timedOut: false };
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      if (state.imageFail) return { exitCode: 1, stdout: '', stderr: 'No such image', timedOut: false };
      return { exitCode: 0, stdout: `${options.imageIdOverride ?? args[4]}\n`, stderr: '', timedOut: false };
    }
    if (args[0] === 'run' && args.some(a => a.includes('target=/grader'))) {
      hiddenChecks.push({ args: [...args] });
      const repoMount = args.find(a => a.includes('target=/workspace/repo'));
      const snapDir = repoMount?.match(/source=([^,]+)/u)?.[1];
      const calcPath = snapDir ? join(snapDir, 'src', 'calculator.py') : '';
      const fixed = snapDir !== undefined && calcPath !== '' && existsSync(calcPath) ? await new WorkspaceFilesystemPort({ root: snapDir }).readTextFile('src/calculator.py', 65_536) : '';
      return fixed.includes('raise CalculationError')
        ? { exitCode: 0, stdout: '1 hidden passed\n', stderr: '', timedOut: false }
        : { exitCode: 1, stdout: '1 hidden failed\n', stderr: '', timedOut: false };
    }
    return volumeSub.spawn(command, args, spawnOpts);
  };

  return { spawn, hiddenChecks, state, volumes: volumeSub.volumes, containers: volumeSub.containers };
}

function countConsoleCopies(): Set<string> {
  return new Set(readdirSync(tmpdir()).filter(name => name.startsWith('uc03-real-console-copy-')));
}

function assertNoLeaks(text: string, secrets: readonly (string | undefined)[], label: string): void {
  for (const secret of secrets) {
    if (secret !== undefined && secret !== '') {
      assert.equal(text.includes(secret), false, `${label}: leaked sensitive value`);
    }
  }
}

async function setupServeScenario(opts: {
  readonly tag: string;
  readonly mode?: 'repair' | 'clarify';
  readonly includeC03?: boolean;
  readonly omittApiKey?: boolean;
  readonly unpinnedImage?: boolean;
  readonly spawnOptions?: { versionFail?: boolean; imageFail?: boolean; imageIdOverride?: string };
  readonly extraEnv?: Readonly<Record<string, string>>;
}) {
  const repoRoot = resolveRepoRoot();
  const outside = mkdtempSync(join(tmpdir(), `t017-serve-${opts.tag}-`));
  const stateRootBase = join(outside, 'state');
  const retainRoot = join(outside, 'artifacts');
  mkdirSync(stateRootBase, { recursive: true });
  mkdirSync(retainRoot, { recursive: true });

  const createRepo = async (caseId: string) => {
    const repoDir = join(outside, `repo-${caseId}`);
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    mkdirSync(join(repoDir, 'tests'), { recursive: true });
    writeFileSync(join(repoDir, 'src', 'calculator.py'), INITIAL_CALC_PY, 'utf8');
    writeFileSync(join(repoDir, 'tests', 'test_calculator.py'), TEST_CALC_PY, 'utf8');
    const initialDigest = await new WorkspaceFilesystemPort({ root: repoDir }).getCurrentRevisionDigest();
    const task = makeTask(`${opts.tag}-${caseId}`, initialDigest);
    const fixtureDoc = JSON.stringify({ task, repositoryRoot: `repo-${caseId}` });
    const fixturePath = join(outside, `fixture-${caseId}.json`);
    writeFileSync(fixturePath, fixtureDoc, 'utf8');
    return { caseId, task, initialDigest, fixturePath, fixtureDigest: sha256Text(fixtureDoc) };
  };

  const c01 = await createRepo('C01');
  const c02 = await createRepo('C02');
  const c03 = opts.includeC03 ? await createRepo('C03') : undefined;

  const c01GraderPath = join(outside, 'grader-c01.json');
  const c01GraderDoc = JSON.stringify({
    criteria: C01_CRITERIA,
    profile: GRADER_PROFILE,
    graderPayload: { files: { [GRADER_FILE]: `def test_hidden_oracle():\n    # ${GRADER_SECRET}\n    pass\n` }, argv: ['pytest', '-q', `/grader/${GRADER_FILE}`] },
  });
  writeFileSync(c01GraderPath, c01GraderDoc, 'utf8');
  const c01GraderDigest = sha256Text(c01GraderDoc);

  const c02GraderPath = join(outside, 'grader-c02.json');
  const c02GraderDoc = JSON.stringify({ criteria: C02_CRITERIA, profile: GRADER_PROFILE, graderPayload: null });
  writeFileSync(c02GraderPath, c02GraderDoc, 'utf8');
  const c02GraderDigest = sha256Text(c02GraderDoc);

  const catalogEntries = [
    {
      caseId: 'C01',
      initialRepositoryDigest: c01.initialDigest.slice(7),
      fixturePath: c01.fixturePath,
      fixtureDigest: c01.fixtureDigest,
      grader: { path: c01GraderPath, digest: `sha256:${c01GraderDigest}` },
    },
    {
      caseId: 'C02',
      initialRepositoryDigest: c02.initialDigest.slice(7),
      fixturePath: c02.fixturePath,
      fixtureDigest: c02.fixtureDigest,
      grader: { path: c02GraderPath, digest: `sha256:${c02GraderDigest}` },
    },
  ];
  if (c03 !== undefined) {
    catalogEntries.push({
      caseId: 'C03',
      initialRepositoryDigest: c03.initialDigest.slice(7),
      fixturePath: c03.fixturePath,
      fixtureDigest: c03.fixtureDigest,
      grader: { path: c02GraderPath, digest: `sha256:${c02GraderDigest}` },
    });
  }
  const catalogPath = join(outside, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: catalogEntries }), 'utf8');

  const digestKey = sha256Text('uc03 real console serve synthetic digest key');
  const profilePath = join(outside, 'profile.json');
  writeFileSync(
    profilePath,
    JSON.stringify({
      schema: 'uc03-real-tier-profile/1',
      campaignId: `uc03-real-serve-${opts.tag}`,
      stateRoot: stateRootBase,
      provider: { endpoint: ENDPOINT_HREF, allowInsecureHttp: false, model: MODEL, mode: 'nonstreaming', timeoutMs: 60000, endpointDigestKey: digestKey },
      pricing: { pricingId: 'placeholder-unverified', denominator: 1000000, inputRate: 2000000, cacheRate: 2000000, outputRate: 8000000, overheadRate: 0 },
      runLimits: { perRunInputTokens: 400000, perRunOutputTokens: 80000 },
      limits: {
        totalModelCalls: 24,
        inputTokensPerRequest: 32768,
        outputTokensPerRequest: 8192,
        providerTimeoutMs: 60000,
        activeExecutionMs: 900000,
        repairs: 2,
        reviewerIterations: 2,
        materialReplans: 3,
        commandTimeoutMs: 60000,
        outputBytes: 1048576,
        memoryBytes: 1073741824,
        cpus: 1,
        processes: 128,
      },
      image: {
        label: 'uc03-pytest:real-tier',
        imageId: opts.unpinnedImage ? 'latest' : `sha256:${sha256Text('image')}`,
        base: `python:3.12-alpine@sha256:${sha256Text('base')}`,
        platform: 'linux/amd64',
        user: hostImageUser(),
      },
      catalog: { path: catalogPath },
      artifacts: { retainRoot, retainRawStreams: false },
      approvalPolicy: { profileVersion: 'real-tier-2026-11-14' },
    }),
    'utf8',
  );

  const env: RealTierEnvironment = {
    UC03_REAL_TIER_PROFILE: profilePath,
    ...(opts.omittApiKey ? {} : { ANTHROPIC_API_KEY: API_KEY_SENTINEL }),
    ...(opts.extraEnv ?? {}),
  };

  let digests: ReturnType<typeof realTierHostDigestsOf> = {
    profileId: 'uc03-runtime-evaluation-v1',
    profileDigest: `sha256:${'b'.repeat(64)}`,
    configDigest: `sha256:${'c'.repeat(64)}`,
    pricingDigest: `sha256:${'d'.repeat(64)}`,
    requestedModel: MODEL,
    adapterVersions: ['uc03-real-tier/1'],
  };
  const loadedProfile = loadRealTierProfile(env);
  if (loadedProfile.ok) {
    digests = realTierHostDigestsOf(loadedProfile.value);
    const config = {
      identity: { profileId: digests.profileId, profileDigest: digests.profileDigest, configDigest: digests.configDigest, pricingDigest: digests.pricingDigest },
      profileDigest: digests.profileDigest,
      configDigest: digests.configDigest,
      pricingDigest: digests.pricingDigest,
      requestedModel: digests.requestedModel,
      adapterVersions: digests.adapterVersions,
    };
    admitRealTierConsole({ profile: loadedProfile.value, configuration: config });
  }

  const wrapperPath = join(outside, 'host-wrapper.mjs');
  writeFileSync(
    wrapperPath,
    `import { createHostAssembly as realCreate } from ${JSON.stringify(realAssemblyModuleUrl(repoRoot))};\nexport function createHostAssembly() {\n  const deps = globalThis[${JSON.stringify(HOOK_KEY)}]?.();\n  return realCreate(deps);\n}\n`,
    'utf8',
  );

  const hostFile = join(outside, 'real-host.json');
  writeFileSync(
    hostFile,
    JSON.stringify({
      profileId: digests.profileId,
      profileDigest: digests.profileDigest,
      configDigest: digests.configDigest,
      pricingDigest: digests.pricingDigest,
      requestedModel: digests.requestedModel,
      adapterVersions: digests.adapterVersions,
      contractVersion: REAL_TIER_DELIVERY_CONTRACT,
      revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, REV])),
      assembly: wrapperPath,
    }),
    'utf8',
  );

  const fetchSpy = createFetchDouble(opts.mode ?? 'repair');
  const spawnSpy = createSpawnDouble(opts.spawnOptions);
  const deps: RealTierDependencies = { env, fetch: fetchSpy.fetch, ...controlledDockerDependencies(spawnSpy.spawn), stateRoot: join(stateRootBase, 'startup'), revision: REV };

  const captureStderr = async <T>(fn: () => Promise<T>): Promise<{ value: T; stderr: string }> => {
    const chunks: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: Uint8Array | string, encoding?: BufferEncoding | ((err?: Error | null) => void), cb?: (err?: Error | null) => void) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      if (typeof encoding === 'function') return orig(chunk, encoding);
      return orig(chunk, encoding, cb);
    }) as typeof process.stderr.write;
    try {
      const value = await fn();
      return { value, stderr: chunks.join('') };
    } finally {
      process.stderr.write = orig;
    }
  };

  (globalThis as Record<string, unknown>)[HOOK_KEY] = () => deps;

  return {
    tag: opts.tag,
    outside,
    hostFile,
    catalogPath,
    c01GraderPath,
    c01GraderDigest,
    c02GraderPath,
    c02GraderDigest,
    profileId: digests.profileId,
    digests,
    deps,
    fetchSpy,
    spawnSpy,
    env,
    captureStderr,
    secrets: (token?: string) => [ENDPOINT_HREF, ENDPOINT_HOST, API_KEY_SENTINEL, c01GraderPath, c02GraderPath, GRADER_FILE, GRADER_SECRET, token],
    cleanup: () => {
      Reflect.deleteProperty(globalThis as Record<string, unknown>, HOOK_KEY);
      rmSync(outside, { recursive: true, force: true });
    },
  };
}

const retainedConsoleCopies = new Map<string, string>();
function copyDigest(path: string): string {
  const rows: [string, string][] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(path, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) rows.push([child, readFileSync(join(path, child)).toString('base64')]);
      else assert.fail('retained copy contains a link or special file');
    }
  };
  walk('');
  return computeCanonicalSha256(rows.sort(([a], [b]) => a.localeCompare(b)));
}
function assertConsoleCopiesRetained(before: ReadonlySet<string>): void {
  for (const dir of countConsoleCopies()) {
    if (before.has(dir)) continue;
    const path = join(tmpdir(), dir),
      digest = copyDigest(path);
    assert.ok(readdirSync(path).length > 0, 'issued W1 copy remains available');
    const prior = retainedConsoleCopies.get(path);
    if (prior) assert.equal(digest, prior, 'retained W1 copy bytes must survive subsequent binds');
    retainedConsoleCopies.set(path, digest);
  }
}

function makeClient(origin: string, token: string) {
  const headers = { 'content-type': 'application/json', origin, 'x-operator-token': token };
  let seq = 0;
  const nextKey = (label: string) => `${label}-${++seq}`;
  const get = async <T>(path: string): Promise<{ status: number; body: ConsoleEnvelope<T> }> => {
    const res = await fetch(`${origin}${path}`);
    return { status: res.status, body: (await res.json()) as ConsoleEnvelope<T> };
  };
  const post = async <T>(path: string, body: unknown, customHeaders?: Record<string, string>): Promise<{ status: number; body: ConsoleEnvelope<T> }> => {
    const res = await fetch(`${origin}${path}`, { method: 'POST', headers: customHeaders ?? headers, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as ConsoleEnvelope<T> };
  };
  const unwrap = <T>(reply: { status: number; body: ConsoleEnvelope<T> }, label: string): T => {
    assert.equal(reply.status, 200, `${label}: expected 200, got ${reply.status} (${JSON.stringify(reply.body)})`);
    if (!reply.body.ok) assert.fail(`${label}: expected ok envelope (${reply.body.error})`);
    return reply.body.result;
  };
  const issueAndContinue = async (
    experimentId: string,
    input: { kind: 'resume' | 'revise' | 'end'; expectedTaskVersion: number; expectedControlVersion: number; decisionRef?: string; label: string },
    expectedExpVersion: number,
  ) => {
    const dir = unwrap<{ experiment: ExperimentViewShape; receipt: { receiptRef: string; controlVersion: number } }>(
      await post(`/api/experiments/${experimentId}/directions`, {
        idempotencyKey: nextKey(`${input.label}-dir`),
        kind: input.kind,
        expectedTaskVersion: input.expectedTaskVersion,
        expectedControlVersion: input.expectedControlVersion,
        ...(input.decisionRef === undefined ? {} : { decisionRef: input.decisionRef }),
      }),
      `${input.label}-dir`,
    );
    assert.equal(dir.experiment.version, expectedExpVersion + 1);
    const cont = unwrap<{ experiment: ExperimentViewShape }>(
      await post(`/api/experiments/${experimentId}/continue`, {
        idempotencyKey: nextKey(`${input.label}-cont`),
        directionRef: dir.receipt.receiptRef,
        expectedVersion: dir.experiment.version,
      }),
      `${input.label}-cont`,
    );
    return { experiment: cont.experiment, controlVersion: dir.receipt.controlVersion };
  };
  return { get, post, unwrap, nextKey, issueAndContinue };
}

test('serve --host real assembly: generated and env tokens, auth, catalog readiness, and zero leaks', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const scGenerated = await setupServeScenario({ tag: 'tok-gen' });
  let cliGen: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await scGenerated.captureStderr(() => runEvaluateCli(['serve', '--host', scGenerated.hostFile]));
    cliGen = started.value;
    assert.equal(cliGen.exitCode, 0);
    const tokenMatches = [...started.stderr.matchAll(/UC-03 real console operator token \(generated\): ([a-f0-9]+)\n/gu)];
    assert.equal(tokenMatches.length, 1, 'generated bootstrap token must be printed once to stderr');
    const generatedToken = tokenMatches[0]?.[1] ?? '';
    assert.ok(generatedToken.length >= 32);

    assertNoLeaks(cliGen.output, scGenerated.secrets(generatedToken), 'generated stdout');
    assertNoLeaks(started.stderr, scGenerated.secrets(), 'generated stderr');

    const listening = JSON.parse(cliGen.output) as { outcome: string; host: string; port: number };
    assert.equal(listening.outcome, 'listening');
    assert.equal(listening.host, '127.0.0.1');
    const origin = `http://${listening.host}:${listening.port}`;

    const pageRes = await fetch(`${origin}/`);
    assert.equal(pageRes.status, 200);
    const pageHtml = await pageRes.text();
    assert.match(pageHtml, /UC-03 Evaluation Console/u);
    assertNoLeaks(pageHtml, scGenerated.secrets(generatedToken), 'console HTML');

    const client = makeClient(origin, generatedToken);
    const cat = client.unwrap<{ profileId: string; cases: readonly { caseId: string; ready: boolean }[] }>(await client.get('/api/catalog'), 'catalog');
    assert.equal(cat.profileId, scGenerated.profileId);
    assert.deepEqual(
      cat.cases.map(c => ({ caseId: c.caseId, ready: c.ready })),
      [
        { caseId: 'C01', ready: true },
        { caseId: 'C02', ready: true },
      ],
    );
    assertNoLeaks(JSON.stringify(cat), scGenerated.secrets(generatedToken), 'catalog JSON');

    const noTok = await client.post('/api/experiments', {}, { 'content-type': 'application/json', origin });
    assert.equal(noTok.status, 403);
    const badTok = await client.post('/api/experiments', {}, { 'content-type': 'application/json', origin, 'x-operator-token': 'wrong-token-value-1234' });
    assert.equal(badTok.status, 403);
    const badOrig = await client.post('/api/experiments', {}, { 'content-type': 'application/json', origin: 'http://evil.invalid', 'x-operator-token': generatedToken });
    assert.equal(badOrig.status, 403);
  } finally {
    await cliGen?.close?.();
    scGenerated.cleanup();
    t.mock.timers.reset();
  }

  // Env token mode: never echoes env token anywhere; invalid env token refuses serve
  const envToken = ['real', 'serve', 'env', 'token', '0123'].join('-');
  const scEnv = await setupServeScenario({ tag: 'tok-env', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let cliEnv: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await scEnv.captureStderr(() => runEvaluateCli(['serve', '--host', scEnv.hostFile]));
    cliEnv = started.value;
    assert.equal(cliEnv.exitCode, 0);
    assert.match(started.stderr, /using UC03_REAL_CONSOLE_TOKEN from environment/u);
    assertNoLeaks(started.stderr, scEnv.secrets(envToken), 'env stderr');
    assertNoLeaks(cliEnv.output, scEnv.secrets(envToken), 'env stdout');
    const listening = JSON.parse(cliEnv.output) as { host: string; port: number };
    const client = makeClient(`http://${listening.host}:${listening.port}`, envToken);
    const cat = client.unwrap(await client.get('/api/catalog'), 'env-catalog');
    assertNoLeaks(JSON.stringify(cat), scEnv.secrets(envToken), 'env catalog JSON');
  } finally {
    await cliEnv?.close?.();
    scEnv.cleanup();
  }

  const badEnvToken = 'too short!';
  const scBadTok = await setupServeScenario({ tag: 'tok-bad', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: badEnvToken } });
  try {
    const started = await scBadTok.captureStderr(() => runEvaluateCli(['serve', '--host', scBadTok.hostFile]));
    assert.equal(started.value.exitCode, 4);
    assert.deepEqual(JSON.parse(started.value.output), { error: 'HOST_CONSOLE_UNAVAILABLE' });
    assertNoLeaks(started.value.output, [badEnvToken], 'bad token output');
    assertNoLeaks(started.stderr, [badEnvToken], 'bad token stderr');
  } finally {
    scBadTok.cleanup();
  }
});

test('serve --host real assembly: C01 fresh per-case approval journey, rejection/end, and decision isolation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'c01', 'token', '0123'].join('-');
  // Spoofed env approval flag must be ignored; only console operator decisions count.
  const sc = await setupServeScenario({ tag: 'c01-journey', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken, UC03_APPROVAL_DECISION: 'approve' } });
  const copiesBefore = countConsoleCopies();
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    // Run 1: full approval journey C01 -> D0 approve -> D1 approve -> completed + real grade pass
    const c01Run1 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('c01-1-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'c01-1-start',
    ).experiment;
    assert.equal(c01Run1.status, 'waiting-approval');
    assert.equal(c01Run1.control, null);
    assert.equal(c01Run1.workflowReport?.cases[0]?.workflowOutcome, 'waiting-approval');
    assert.equal(c01Run1.workflowReport?.cases[0]?.grade, 'not-run');
    assert.equal(c01Run1.workflowReport?.cases[0]?.gradeReason, 'unresolved-wait');

    // Direction before operator decision must be refused even with UC03_APPROVAL_DECISION set
    const beforeDec = await client.post(`/api/experiments/${c01Run1.id}/directions`, {
      idempotencyKey: client.nextKey('c01-no-decision'),
      kind: 'resume',
      expectedTaskVersion: 2,
      expectedControlVersion: 2,
    });
    assert.equal(beforeDec.status, 409);

    const p0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${c01Run1.id}/approval`), 'c01-p0');
    assert.equal(p0.binding.status, 'pending');

    const d0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${c01Run1.id}/decision`, {
        idempotencyKey: client.nextKey('c01-d0-approve'),
        decision: 'approve',
        expectedVersion: p0.presentation.requestVersion,
        presentationDigest: p0.presentation.presentationDigest,
      }),
      'c01-d0-approve',
    );
    assert.equal(d0.outcome, 'ok');
    const c01AfterD0Approve = client.unwrap<ExperimentViewShape>(await client.get(`/api/experiments/${c01Run1.id}`), 'c01-after-d0-approve');
    assert.ok(c01AfterD0Approve.control && c01AfterD0Approve.control.taskVersion > 0);
    assert.equal(c01AfterD0Approve.control.controlVersion, d0.controlVersion);

    // Forbidden/stale directions at AwaitPlan return 409
    const badRevise = await client.post(`/api/experiments/${c01Run1.id}/directions`, {
      idempotencyKey: client.nextKey('c01-bad-revise'),
      kind: 'revise',
      expectedTaskVersion: c01AfterD0Approve.control.taskVersion,
      expectedControlVersion: c01AfterD0Approve.control.controlVersion,
    });
    assert.equal(badRevise.status, 409);
    const staleCtrl = await client.post(`/api/experiments/${c01Run1.id}/directions`, {
      idempotencyKey: client.nextKey('c01-stale-ctrl'),
      kind: 'resume',
      expectedTaskVersion: c01AfterD0Approve.control.taskVersion,
      expectedControlVersion: c01AfterD0Approve.control.controlVersion - 1,
    });
    assert.equal(staleCtrl.status, 409);

    const afterD0 = await client.issueAndContinue(
      c01Run1.id,
      { kind: 'resume', expectedTaskVersion: c01AfterD0Approve.control.taskVersion, expectedControlVersion: c01AfterD0Approve.control.controlVersion, label: 'c01-to-verify' },
      c01Run1.version,
    );
    assert.equal(afterD0.experiment.status, 'waiting-approval', JSON.stringify(afterD0.experiment));
    assert.equal(afterD0.experiment.control, null);

    const p1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${c01Run1.id}/approval`), 'c01-p1');
    const d1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${c01Run1.id}/decision`, {
        idempotencyKey: client.nextKey('c01-d1-approve'),
        decision: 'approve',
        expectedVersion: p1.presentation.requestVersion,
        presentationDigest: p1.presentation.presentationDigest,
      }),
      'c01-d1-approve',
    );
    const completed = await client.issueAndContinue(
      c01Run1.id,
      { kind: 'resume', expectedTaskVersion: d1.controlVersion, expectedControlVersion: d1.controlVersion, label: 'c01-to-deliver' },
      afterD0.experiment.version,
    );
    assert.equal(completed.experiment.status, 'completed');
    assert.equal(completed.experiment.control, null);
    assert.ok(completed.experiment.workflowReport);
    assert.equal(completed.experiment.workflowReport.mode, 'real');
    assert.equal(completed.experiment.workflowReport.tier, 'real-integration');
    assert.equal(completed.experiment.workflowReport.isRealVerified, false);
    assert.equal(completed.experiment.workflowReport.cases[0]?.workflowOutcome, 'COMPLETED');
    assert.equal(completed.experiment.workflowReport.cases[0]?.grade, 'pass');
    assert.equal(completed.experiment.workflowReport.cases[0]?.gradeReason, 'criteria-satisfied');
    assert.equal(completed.experiment.workflowReport.cases[0]?.returnedModel, RETURNED_MODEL);
    assert.equal(completed.experiment.workflowReport.cases[0]?.graderDigest, sc.c01GraderDigest);
    assert.equal(sc.spawnSpy.hiddenChecks.length, 1);
    assertNoLeaks(JSON.stringify(completed.experiment), sc.secrets(envToken), 'c01 completed report');

    // Run 2: fresh per-case assembly -> reject D0 -> AwaitFeedback -> end -> incomplete
    const c01Run2 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('c01-2-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'c01-2-start',
    ).experiment;
    assert.notEqual(c01Run2.runId, c01Run1.runId);
    assert.notEqual(c01Run2.workspaceId, c01Run1.workspaceId);

    const p2 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${c01Run2.id}/approval`), 'c01-2-p0');
    const rejected = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${c01Run2.id}/decision`, {
        idempotencyKey: client.nextKey('c01-2-reject'),
        decision: 'reject',
        expectedVersion: p2.presentation.requestVersion,
        presentationDigest: p2.presentation.presentationDigest,
      }),
      'c01-2-reject',
    );
    const c01Run2AfterReject = client.unwrap<ExperimentViewShape>(await client.get(`/api/experiments/${c01Run2.id}`), 'c01-2-after-reject');
    assert.ok(c01Run2AfterReject.control && c01Run2AfterReject.control.controlVersion === rejected.controlVersion);
    const feedback = await client.issueAndContinue(
      c01Run2.id,
      { kind: 'resume', expectedTaskVersion: rejected.controlVersion, expectedControlVersion: rejected.controlVersion, label: 'c01-2-fb' },
      c01Run2.version,
    );
    assert.equal(feedback.experiment.status, 'waiting-info');
    assert.ok(feedback.experiment.control && feedback.experiment.control.taskVersion > 0);
    assert.equal(feedback.experiment.control.controlVersion, feedback.controlVersion);

    // Resume at AwaitFeedback must be refused, and revise must be refused without verifyDirection (only end permitted)
    const resumeAtFb = await client.post(`/api/experiments/${c01Run2.id}/directions`, {
      idempotencyKey: client.nextKey('c01-2-bad-resume'),
      kind: 'resume',
      expectedTaskVersion: feedback.controlVersion,
      expectedControlVersion: feedback.controlVersion,
    });
    assert.equal(resumeAtFb.status, 409);

    const reviseAtFb = await client.post(`/api/experiments/${c01Run2.id}/directions`, {
      idempotencyKey: client.nextKey('c01-2-refused-revise'),
      kind: 'revise',
      expectedTaskVersion: feedback.controlVersion,
      expectedControlVersion: feedback.controlVersion,
      decisionRef: p2.binding.decisionId,
      feedback: 'Revise plan.',
    });
    assert.equal(reviseAtFb.status, 409);
    assert.equal(reviseAtFb.body.ok, false);
    if (!reviseAtFb.body.ok) assert.equal(reviseAtFb.body.error, 'INVALID_CONTROL_RECEIPT');

    const ended = await client.issueAndContinue(
      c01Run2.id,
      {
        kind: 'end',
        expectedTaskVersion: feedback.experiment.control.taskVersion,
        expectedControlVersion: feedback.experiment.control.controlVersion,
        decisionRef: p2.binding.decisionId,
        label: 'c01-2-end',
      },
      feedback.experiment.version,
    );
    assert.equal(ended.experiment.status, 'incomplete');
    assert.equal(ended.experiment.control, null);
    assert.equal(ended.experiment.workflowReport?.cases[0]?.workflowOutcome, 'INCOMPLETE');
    assert.equal(ended.experiment.workflowReport?.cases[0]?.grade, 'not-run');

    assertConsoleCopiesRetained(copiesBefore);
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: C02 clarification journey (pause -> answers -> resume -> approvals -> completed)', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'c02', 'token', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'c02-clarify', mode: 'clarify', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  const copiesBefore = countConsoleCopies();
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const c02Start = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('c02-start'), source: { kind: 'catalog', caseIds: ['C02'] } }),
      'c02-start',
    ).experiment;
    assert.equal(c02Start.status, 'waiting-info');
    assert.ok(c02Start.control && c02Start.control.taskVersion > 0 && c02Start.control.controlVersion === 1);
    assert.ok(c02Start.workflowClarification);
    assert.equal(c02Start.workflowClarification.questions[0]?.questionId, 'q-denominator');
    assert.equal(c02Start.workflowReport?.cases[0]?.workflowOutcome, 'waiting-info');
    assert.equal(c02Start.workflowReport?.cases[0]?.grade, 'pass');
    assert.equal(c02Start.workflowReport?.cases[0]?.gradeReason, 'criteria-satisfied');

    // Working copy must remain intact while paused at NeedsInfo
    const copiesPaused = countConsoleCopies();
    assert.equal(
      [...copiesPaused].some(d => !copiesBefore.has(d)),
      true,
    );

    const answered = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post(`/api/experiments/${c02Start.id}/answers`, {
        idempotencyKey: client.nextKey('c02-answer'),
        questionId: c02Start.workflowClarification.questionId,
        questionDigest: c02Start.workflowClarification.questionDigest,
        expectedVersion: c02Start.version,
        answers: ['Raise CalculationError when divisor is zero.'],
      }),
      'c02-answer',
    ).experiment;
    assert.equal(answered.status, 'waiting-info');
    assert.equal(answered.answers.length, 1);

    const afterClarify = await client.issueAndContinue(
      c02Start.id,
      { kind: 'resume', expectedTaskVersion: c02Start.control.taskVersion, expectedControlVersion: c02Start.control.controlVersion, label: 'c02-resume' },
      answered.version,
    );
    assert.equal(afterClarify.experiment.status, 'waiting-approval');
    assert.equal(afterClarify.experiment.control, null);

    const p0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${c02Start.id}/approval`), 'c02-p0');
    const d0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${c02Start.id}/decision`, {
        idempotencyKey: client.nextKey('c02-d0'),
        decision: 'approve',
        expectedVersion: p0.presentation.requestVersion,
        presentationDigest: p0.presentation.presentationDigest,
      }),
      'c02-d0',
    );
    const afterD0 = await client.issueAndContinue(
      c02Start.id,
      { kind: 'resume', expectedTaskVersion: d0.controlVersion, expectedControlVersion: d0.controlVersion, label: 'c02-verify' },
      afterClarify.experiment.version,
    );
    assert.equal(afterD0.experiment.status, 'waiting-approval');

    const p1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${c02Start.id}/approval`), 'c02-p1');
    const d1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${c02Start.id}/decision`, {
        idempotencyKey: client.nextKey('c02-d1'),
        decision: 'approve',
        expectedVersion: p1.presentation.requestVersion,
        presentationDigest: p1.presentation.presentationDigest,
      }),
      'c02-d1',
    );
    const completed = await client.issueAndContinue(
      c02Start.id,
      { kind: 'resume', expectedTaskVersion: d1.controlVersion, expectedControlVersion: d1.controlVersion, label: 'c02-deliver' },
      afterD0.experiment.version,
    );
    assert.equal(completed.experiment.status, 'completed');
    assert.equal(completed.experiment.workflowReport?.mode, 'real');
    assert.equal(completed.experiment.workflowReport?.tier, 'real-integration');
    assert.equal(completed.experiment.workflowReport?.cases[0]?.workflowOutcome, 'COMPLETED');
    assert.equal(completed.experiment.workflowReport?.cases[0]?.returnedModel, RETURNED_MODEL);
    assert.equal(completed.experiment.workflowReport?.cases[0]?.graderDigest, sc.c02GraderDigest);
    assertNoLeaks(JSON.stringify(completed.experiment), sc.secrets(envToken), 'c02 completed report');

    assertConsoleCopiesRetained(copiesBefore);
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: custom submissions stay exploratory/ungraded and unpinned cases refuse cleanly', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'cust', 'token', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'custom-unpinned', includeC03: true, extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const cat = client.unwrap<{ catalog?: unknown }>(await client.get('/api/catalog'), 'catalog');
    assert.ok(cat);

    // 1. Incomplete custom bug stays exploratory waiting-info, never graded
    const incCustom = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('custom-inc'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: { goal: 'Exploratory check', observedBehavior: 'ZeroDivisionError', expectedBehavior: 'CalculationError' },
        },
      }),
      'custom-inc',
    ).experiment;
    assert.equal(incCustom.scope, 'exploratory');
    assert.equal(incCustom.status, 'waiting-info');
    assert.equal(incCustom.graded, false);
    assert.equal(incCustom.workflowReport, null);
    assert.equal(incCustom.control, null);

    // End taskless incomplete intake locally so another experiment can start; remains ungraded.
    const endedInc = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post(`/api/experiments/${incCustom.id}/directions`, {
        idempotencyKey: client.nextKey('custom-inc-end'),
        kind: 'end',
        expectedTaskVersion: 0,
        expectedControlVersion: 0,
      }),
      'custom-inc-end',
    ).experiment;
    assert.equal(endedInc.status, 'incomplete');
    assert.equal(endedInc.graded, false);
    assert.equal(endedInc.workflowReport, null);
    assert.equal(endedInc.control, null);

    // 2. Complete custom bug executes on customRoute as exploratory/ungraded and cleans up on terminal completion
    const fullCustom = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('custom-full'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: {
            goal: 'Reject zero divisor',
            observedBehavior: 'ZeroDivisionError',
            expectedBehavior: 'CalculationError',
            reproduction: 'pytest -q tests/test_calculator.py',
            acceptanceCriteria: ['Raises CalculationError'],
          },
        },
      }),
      'custom-full',
    ).experiment;
    assert.equal(fullCustom.scope, 'exploratory');
    assert.equal(fullCustom.status, 'waiting-approval');
    assert.equal(fullCustom.graded, false);
    assert.equal(fullCustom.workflowReport, null);
    assert.ok(fullCustom.taskId);

    const pCust0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${fullCustom.id}/approval`), 'custom-full-p0');
    const dCust0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${fullCustom.id}/decision`, {
        idempotencyKey: client.nextKey('custom-full-d0'),
        decision: 'approve',
        expectedVersion: pCust0.presentation.requestVersion,
        presentationDigest: pCust0.presentation.presentationDigest,
      }),
      'custom-full-d0',
    );
    const afterCustD0 = await client.issueAndContinue(
      fullCustom.id,
      { kind: 'resume', expectedTaskVersion: dCust0.controlVersion, expectedControlVersion: dCust0.controlVersion, label: 'custom-full-verify' },
      fullCustom.version,
    );
    assert.equal(afterCustD0.experiment.status, 'waiting-approval');
    const pCust1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${fullCustom.id}/approval`), 'custom-full-p1');
    const dCust1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${fullCustom.id}/decision`, {
        idempotencyKey: client.nextKey('custom-full-d1'),
        decision: 'approve',
        expectedVersion: pCust1.presentation.requestVersion,
        presentationDigest: pCust1.presentation.presentationDigest,
      }),
      'custom-full-d1',
    );
    const completedCustom = await client.issueAndContinue(
      fullCustom.id,
      { kind: 'resume', expectedTaskVersion: dCust1.controlVersion, expectedControlVersion: dCust1.controlVersion, label: 'custom-full-deliver' },
      afterCustD0.experiment.version,
    );
    assert.equal(completedCustom.experiment.scope, 'exploratory');
    assert.equal(completedCustom.experiment.status, 'completed');
    assert.equal(completedCustom.experiment.graded, false);
    assert.equal(completedCustom.experiment.workflowReport, null);
    assert.equal(sc.spawnSpy.hiddenChecks.length, 0);

    // 3. Unpinned catalog case C03 refuses at bindCase with zero model calls
    const fetchCountBeforeC03 = sc.fetchSpy.requests.length;
    const unpinned = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('c03-unpinned'), source: { kind: 'catalog', caseIds: ['C03'] } }),
      'c03-unpinned',
    ).experiment;
    assert.equal(unpinned.status, 'incomplete');
    assert.equal(unpinned.taskId, null);
    assert.equal(unpinned.workflowReport, null);
    assert.equal(sc.fetchSpy.requests.length, fetchCountBeforeC03);
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: prerequisite refusals (profile, credential, image, daemon, catalog, grader) with zero leaks', async () => {
  // 1. Missing profile directly via createHostAssembly
  const missingProfile = createHostAssembly({ env: {} });
  assert.equal('status' in missingProfile && missingProfile.status, 'unavailable');

  // 2. Missing credential refuses serve startup
  const scNoKey = await setupServeScenario({ tag: 'no-key', omittApiKey: true });
  try {
    const res = await runEvaluateCli(['serve', '--host', scNoKey.hostFile]);
    assert.equal(res.exitCode, 4);
    assert.deepEqual(JSON.parse(res.output), { error: 'HOST_CONSOLE_UNAVAILABLE' });
    assertNoLeaks(res.output, scNoKey.secrets(), 'no-key refusal');
  } finally {
    scNoKey.cleanup();
  }

  // 3. Unpinned image refuses serve startup
  const scBadImg = await setupServeScenario({ tag: 'bad-img', unpinnedImage: true });
  try {
    const res = await runEvaluateCli(['serve', '--host', scBadImg.hostFile]);
    assert.equal(res.exitCode, 4);
    assert.deepEqual(JSON.parse(res.output), { error: 'HOST_CONSOLE_UNAVAILABLE' });
    assertNoLeaks(res.output, scBadImg.secrets(), 'unpinned image refusal');
  } finally {
    scBadImg.cleanup();
  }

  // 4. Docker daemon unavailable refuses serve startup with operational: docker-unavailable
  const scNoDocker = await setupServeScenario({ tag: 'no-docker', spawnOptions: { versionFail: true } });
  try {
    const res = await runEvaluateCli(['serve', '--host', scNoDocker.hostFile]);
    assert.equal(res.exitCode, 4);
    assert.equal(JSON.parse(res.output).operational, 'docker-unavailable');
    assertNoLeaks(res.output, scNoDocker.secrets(), 'docker-unavailable refusal');
  } finally {
    scNoDocker.cleanup();
  }

  // 5. Image mismatch refuses serve startup with operational: image-mismatch
  const scImgMismatch = await setupServeScenario({ tag: 'img-mismatch', spawnOptions: { imageFail: true } });
  try {
    const res = await runEvaluateCli(['serve', '--host', scImgMismatch.hostFile]);
    assert.equal(res.exitCode, 4);
    assert.equal(JSON.parse(res.output).operational, 'image-mismatch');
    assertNoLeaks(res.output, scImgMismatch.secrets(), 'image-mismatch refusal');
  } finally {
    scImgMismatch.cleanup();
  }

  // 6. Tampered catalog at startup refuses HOST_CONSOLE_UNAVAILABLE
  const scBadCat = await setupServeScenario({ tag: 'bad-cat' });
  try {
    writeFileSync(scBadCat.catalogPath, JSON.stringify({ catalog: [] }), 'utf8');
    const res = await runEvaluateCli(['serve', '--host', scBadCat.hostFile]);
    assert.equal(res.exitCode, 4);
    assert.deepEqual(JSON.parse(res.output), { error: 'HOST_CONSOLE_UNAVAILABLE' });
    assertNoLeaks(res.output, scBadCat.secrets(), 'bad catalog refusal');
  } finally {
    scBadCat.cleanup();
  }

  // 7. Tampered grader at startup refuses HOST_CONSOLE_UNAVAILABLE
  const scBadGrader = await setupServeScenario({ tag: 'bad-grader' });
  try {
    writeFileSync(scBadGrader.c01GraderPath, JSON.stringify({ corrupted: true }), 'utf8');
    const res = await runEvaluateCli(['serve', '--host', scBadGrader.hostFile]);
    assert.equal(res.exitCode, 4);
    assert.deepEqual(JSON.parse(res.output), { error: 'HOST_CONSOLE_UNAVAILABLE' });
    assertNoLeaks(res.output, scBadGrader.secrets(), 'bad grader refusal');
  } finally {
    scBadGrader.cleanup();
  }

  // 8. Runtime refusals after startup: daemon drop before case bind + grader corruption before bind
  const envToken = ['real', 'serve', 'rtref', 'token', '0123'].join('-');
  const scRuntime = await setupServeScenario({ tag: 'rt-refusal', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let cliRuntime: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await scRuntime.captureStderr(() => runEvaluateCli(['serve', '--host', scRuntime.hostFile]));
    cliRuntime = started.value;
    assert.equal(cliRuntime.exitCode, 0);
    const { host, port } = JSON.parse(cliRuntime.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    scRuntime.spawnSpy.state.versionFail = true;
    const daemonDrop = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: scRuntime.profileId, idempotencyKey: client.nextKey('daemon-drop'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'daemon-drop',
    ).experiment;
    assert.equal(daemonDrop.status, 'incomplete');
    assert.equal(scRuntime.fetchSpy.requests.length, 0);

    scRuntime.spawnSpy.state.versionFail = false;
    writeFileSync(scRuntime.c01GraderPath, JSON.stringify({ corrupted: true }), 'utf8');
    const graderDrop = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: scRuntime.profileId, idempotencyKey: client.nextKey('grader-drop'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'grader-drop',
    ).experiment;
    assert.equal(graderDrop.status, 'incomplete');
    assert.equal(scRuntime.fetchSpy.requests.length, 0);
    assertNoLeaks(JSON.stringify(graderDrop), scRuntime.secrets(envToken), 'runtime grader refusal');
  } finally {
    await cliRuntime?.close?.();
    scRuntime.cleanup();
  }

  // 9. Mid-run grader corruption after bindCase yields not-run (private-grading) with zero leaks and removes working copy
  const envTokenMid = ['real', 'serve', 'mid', 'token', '0123'].join('-');
  const scMid = await setupServeScenario({ tag: 'mid-grader', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envTokenMid } });
  const copiesBeforeMid = countConsoleCopies();
  let cliMid: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await scMid.captureStderr(() => runEvaluateCli(['serve', '--host', scMid.hostFile]));
    cliMid = started.value;
    assert.equal(cliMid.exitCode, 0);
    const { host, port } = JSON.parse(cliMid.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envTokenMid);

    const startedC01 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: scMid.profileId, idempotencyKey: client.nextKey('mid-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'mid-start',
    ).experiment;
    assert.equal(startedC01.status, 'waiting-approval');
    assert.equal(
      [...countConsoleCopies()].some(d => !copiesBeforeMid.has(d)),
      true,
      'working copy should exist while waiting-approval',
    );

    writeFileSync(scMid.c01GraderPath, JSON.stringify({ corrupted: true }), 'utf8');

    const p0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'mid-p0');
    const d0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${startedC01.id}/decision`, {
        idempotencyKey: client.nextKey('mid-d0'),
        decision: 'approve',
        expectedVersion: p0.presentation.requestVersion,
        presentationDigest: p0.presentation.presentationDigest,
      }),
      'mid-d0',
    );
    const afterD0 = await client.issueAndContinue(
      startedC01.id,
      { kind: 'resume', expectedTaskVersion: d0.controlVersion, expectedControlVersion: d0.controlVersion, label: 'mid-verify' },
      startedC01.version,
    );
    const p1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'mid-p1');
    const d1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${startedC01.id}/decision`, {
        idempotencyKey: client.nextKey('mid-d1'),
        decision: 'approve',
        expectedVersion: p1.presentation.requestVersion,
        presentationDigest: p1.presentation.presentationDigest,
      }),
      'mid-d1',
    );
    const done = await client.issueAndContinue(
      startedC01.id,
      { kind: 'resume', expectedTaskVersion: d1.controlVersion, expectedControlVersion: d1.controlVersion, label: 'mid-deliver' },
      afterD0.experiment.version,
    );
    assert.equal(done.experiment.status, 'completed');
    assert.equal(done.experiment.workflowReport?.cases[0]?.grade, 'not-run');
    assert.equal(done.experiment.workflowReport?.cases[0]?.gradeReason, 'private-grading');
    assertNoLeaks(JSON.stringify(done.experiment), scMid.secrets(envTokenMid), 'mid-run grader refusal');
    assertConsoleCopiesRetained(copiesBeforeMid);
  } finally {
    await cliMid?.close?.();
    scMid.cleanup();
  }
});

function listFilesRecursive(root: string): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else out.push(full);
  }
  return out;
}

test('serve --host real assembly: monotonic control versions across NeedsInfo and approval advance', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'mono', 'token', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'mono-ctrl', mode: 'clarify', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const c02Start = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('mono-start'), source: { kind: 'catalog', caseIds: ['C02'] } }),
      'mono-start',
    ).experiment;
    assert.equal(c02Start.status, 'waiting-info');
    assert.ok(c02Start.control && c02Start.control.taskVersion > 0 && c02Start.control.controlVersion === 1);
    assert.ok(c02Start.workflowClarification);

    const answered = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post(`/api/experiments/${c02Start.id}/answers`, {
        idempotencyKey: client.nextKey('mono-ans'),
        questionId: c02Start.workflowClarification.questionId,
        questionDigest: c02Start.workflowClarification.questionDigest,
        expectedVersion: c02Start.version,
        answers: ['Raise CalculationError when divisor is zero.'],
      }),
      'mono-ans',
    ).experiment;

    // Issue three resume directions at NeedsInfo to advance session controlVersion to 4 before continuing
    const d1 = client.unwrap<{ experiment: ExperimentViewShape; receipt: { receiptRef: string; controlVersion: number } }>(
      await client.post(`/api/experiments/${c02Start.id}/directions`, {
        idempotencyKey: client.nextKey('mono-r1'),
        kind: 'resume',
        expectedTaskVersion: c02Start.control.taskVersion,
        expectedControlVersion: c02Start.control.controlVersion,
      }),
      'mono-r1',
    );
    assert.equal(d1.receipt.controlVersion, 2);
    assert.equal(d1.experiment.control?.controlVersion, 2);

    const d2 = client.unwrap<{ experiment: ExperimentViewShape; receipt: { receiptRef: string; controlVersion: number } }>(
      await client.post(`/api/experiments/${c02Start.id}/directions`, {
        idempotencyKey: client.nextKey('mono-r2'),
        kind: 'resume',
        expectedTaskVersion: d1.receipt.controlVersion,
        expectedControlVersion: d1.receipt.controlVersion,
      }),
      'mono-r2',
    );
    assert.equal(d2.receipt.controlVersion, 3);
    assert.equal(d2.experiment.control?.controlVersion, 3);

    const d3 = client.unwrap<{ experiment: ExperimentViewShape; receipt: { receiptRef: string; controlVersion: number } }>(
      await client.post(`/api/experiments/${c02Start.id}/directions`, {
        idempotencyKey: client.nextKey('mono-r3'),
        kind: 'resume',
        expectedTaskVersion: d2.receipt.controlVersion,
        expectedControlVersion: d2.receipt.controlVersion,
      }),
      'mono-r3',
    );
    assert.equal(d3.receipt.controlVersion, 4);
    assert.equal(d3.experiment.control?.controlVersion, 4);
    assert.equal(d3.experiment.version, answered.version + 3);

    const afterClarify = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post(`/api/experiments/${c02Start.id}/continue`, {
        idempotencyKey: client.nextKey('mono-cont'),
        directionRef: d3.receipt.receiptRef,
        expectedVersion: d3.experiment.version,
      }),
      'mono-cont',
    ).experiment;
    assert.equal(afterClarify.status, 'waiting-approval');
    assert.equal(afterClarify.control, null);

    const p0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${c02Start.id}/approval`), 'mono-p0');
    const approved = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${c02Start.id}/decision`, {
        idempotencyKey: client.nextKey('mono-d0'),
        decision: 'approve',
        expectedVersion: p0.presentation.requestVersion,
        presentationDigest: p0.presentation.presentationDigest,
      }),
      'mono-d0',
    );
    assert.ok(approved.controlVersion < d3.receipt.controlVersion, 'approval controlVersion is lower than session lastControlVersion');
    const afterMonoApprove = client.unwrap<ExperimentViewShape>(await client.get(`/api/experiments/${c02Start.id}`), 'mono-after-approve');
    assert.ok(afterMonoApprove.control && afterMonoApprove.control.taskVersion > 0);
    assert.equal(afterMonoApprove.control.controlVersion, 4);

    // Dropping back to approval.controlVersion must be refused; monotonic controlVersion 4 -> 5 succeeds
    const regressed = await client.post(`/api/experiments/${c02Start.id}/directions`, {
      idempotencyKey: client.nextKey('mono-regress'),
      kind: 'resume',
      expectedTaskVersion: approved.controlVersion,
      expectedControlVersion: approved.controlVersion,
    });
    assert.equal(regressed.status, 409);

    const nextDir = client.unwrap<{ receipt: { controlVersion: number } }>(
      await client.post(`/api/experiments/${c02Start.id}/directions`, {
        idempotencyKey: client.nextKey('mono-next'),
        kind: 'resume',
        expectedTaskVersion: afterMonoApprove.control.taskVersion,
        expectedControlVersion: afterMonoApprove.control.controlVersion,
      }),
      'mono-next',
    );
    assert.equal(nextDir.receipt.controlVersion, 5);
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: refuses catalog identity drift at bindCase before task seed', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'drift', 'token', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'cat-drift', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    // Replace the C01 fixture and update catalog.json at the same path so fresh admission succeeds with a drifted digest
    const catDoc = JSON.parse(readFileSync(sc.catalogPath, 'utf8')) as {
      catalog: { caseId: string; initialRepositoryDigest: string; fixturePath: string; fixtureDigest: string; grader: { path: string; digest: string } }[];
    };
    const c01Entry = catDoc.catalog.find(e => e.caseId === 'C01');
    assert.ok(c01Entry);
    const fixDoc = JSON.parse(readFileSync(c01Entry.fixturePath, 'utf8')) as { task: BugTask; repositoryRoot: string };
    const replacedFix = JSON.stringify({ ...fixDoc, task: { ...fixDoc.task, goal: 'Replaced catalog task goal' } });
    writeFileSync(c01Entry.fixturePath, replacedFix, 'utf8');
    c01Entry.fixtureDigest = sha256Text(replacedFix);
    writeFileSync(sc.catalogPath, JSON.stringify(catDoc), 'utf8');

    const drifted = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('cat-drift'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'cat-drift',
    ).experiment;
    assert.equal(drifted.status, 'incomplete');
    assert.equal(drifted.taskId, null);
    assert.equal(drifted.workflowReport, null);
    assert.equal(sc.fetchSpy.requests.length, 0);
    assert.deepEqual(listFilesRecursive(join(sc.outside, 'state')), [], 'catalog identity drift must not seed or write any task record');
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('real console factory: removes workingCopyRoot and rethrows when bindRealTierTask throws', async () => {
  const sc = await setupServeScenario({ tag: 'bind-throw' });
  const copiesBefore = countConsoleCopies();
  try {
    const initial = resolveRealTierAssembly(sc.deps);
    assert.equal(initial.status, 'assembly-ready');
    const factory = createRealTierConsoleFactory(initial, sc.deps, deps => {
      const fresh = resolveRealTierAssembly(deps);
      if (fresh.status !== 'assembly-ready') return fresh;
      return {
        ...fresh,
        owners: {
          ...fresh.owners,
          components: {
            ...fresh.owners.components,
            statePort: {
              ...fresh.owners.components.statePort,
              loadTask: () => {
                throw new Error('SIMULATED_BIND_THROW');
              },
            },
          },
        },
      };
    });
    const hostDoc = JSON.parse(readFileSync(sc.hostFile, 'utf8')) as {
      profileId: string;
      profileDigest: string;
      configDigest: string;
      pricingDigest: string;
      requestedModel: string;
      adapterVersions: string[];
    };
    const readiness = { status: 'ready' } as Parameters<typeof factory>[0]['readiness'];
    const consoleAssembly = factory({
      readiness,
      configuration: {
        identity: {
          profileId: hostDoc.profileId,
          profileDigest: hostDoc.profileDigest,
          configDigest: hostDoc.configDigest,
          pricingDigest: hostDoc.pricingDigest,
        },
        profileDigest: hostDoc.profileDigest,
        configDigest: hostDoc.configDigest,
        pricingDigest: hostDoc.pricingDigest,
        requestedModel: hostDoc.requestedModel,
        adapterVersions: hostDoc.adapterVersions,
      },
    });
    const entry = consoleAssembly.catalog.find(c => c.caseId === 'C01');
    assert.ok(entry);
    const route = consoleAssembly.routesFor(readiness, consoleAssembly.catalog).get('C01');
    assert.ok(route);
    const bindCase = route.bindCase;
    assert.ok(bindCase);
    const source = { kind: 'catalog' as const, status: 'bound' as const, bindings: [entry] };
    const task = await route.resolveTask({ experimentId: 'exp-bind-throw', source, priorState: null, answers: [] });
    await assert.rejects(async () => await bindCase({ experimentId: 'exp-bind-throw', source, task, priorState: null, answers: [] }), /SIMULATED_BIND_THROW/u);
    assert.deepEqual(countConsoleCopies(), copiesBefore, 'unallocated empty parent is removed');
  } finally {
    sc.cleanup();
  }
});

test('serve --host real assembly: wrong presentationDigest (bindingFingerprint) leaves approval readable and decidable', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'bad', 'dig', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'bad-digest', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const startedC01 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('bad-dig-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'bad-dig-start',
    ).experiment;
    assert.equal(startedC01.status, 'waiting-approval');

    const get1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'bad-dig-get1');
    const get2 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'bad-dig-get2');
    assert.equal(get2.presentation.bindingFingerprint, get1.presentation.bindingFingerprint);
    assert.notEqual(get1.presentation.bindingFingerprint, get1.presentation.presentationDigest);

    const badVer = await client.post(`/api/experiments/${startedC01.id}/decision`, {
      idempotencyKey: client.nextKey('bad-dig-v0'),
      decision: 'approve',
      expectedVersion: 0,
      presentationDigest: get1.presentation.bindingFingerprint,
    });
    assert.equal(badVer.status, 400);
    assert.deepEqual(badVer.body, { ok: false, error: 'INVALID_DECISION_REQUEST' });

    const badDig = await client.post(`/api/experiments/${startedC01.id}/decision`, {
      idempotencyKey: client.nextKey('bad-dig-v1'),
      decision: 'approve',
      expectedVersion: 1,
      presentationDigest: get1.presentation.bindingFingerprint,
    });
    assert.equal(badDig.status, 409);
    assert.deepEqual(badDig.body, { ok: false, error: 'approval-operation-denied' });

    const get3 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'bad-dig-get3');
    assert.equal(get3.presentation.presentationDigest, get1.presentation.presentationDigest);

    const d0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${startedC01.id}/decision`, {
        idempotencyKey: client.nextKey('bad-dig-ok'),
        decision: 'approve',
        expectedVersion: get3.presentation.requestVersion,
        presentationDigest: get3.presentation.presentationDigest,
      }),
      'bad-dig-ok',
    );
    assert.equal(d0.outcome, 'ok');
    const afterD0 = await client.issueAndContinue(
      startedC01.id,
      { kind: 'resume', expectedTaskVersion: d0.controlVersion, expectedControlVersion: d0.controlVersion, label: 'bad-dig-verify' },
      startedC01.version,
    );
    assert.equal(afterD0.experiment.status, 'waiting-approval');
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: clock advance past action TTL during waiting-approval leaves approval readable and decidable', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'clk', 'adv', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'clock-adv', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const startedC01 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('clk-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'clk-start',
    ).experiment;
    assert.equal(startedC01.status, 'waiting-approval');

    const get1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'clk-get1');
    const get2 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'clk-get2');
    assert.equal(get2.presentation.presentationDigest, get1.presentation.presentationDigest);

    // Advance doubled Date clock past the default 60s action TTL, then replay the wrong-digest sequence
    t.mock.timers.tick(65_000);

    const badVer = await client.post(`/api/experiments/${startedC01.id}/decision`, {
      idempotencyKey: client.nextKey('clk-bad-v0'),
      decision: 'approve',
      expectedVersion: 0,
      presentationDigest: get1.presentation.bindingFingerprint,
    });
    assert.equal(badVer.status, 400);
    assert.deepEqual(badVer.body, { ok: false, error: 'INVALID_DECISION_REQUEST' });

    const badDig = await client.post(`/api/experiments/${startedC01.id}/decision`, {
      idempotencyKey: client.nextKey('clk-bad-v1'),
      decision: 'approve',
      expectedVersion: 1,
      presentationDigest: get1.presentation.bindingFingerprint,
    });
    assert.equal(badDig.status, 409);
    assert.deepEqual(badDig.body, { ok: false, error: 'approval-operation-denied' });

    const get3 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'clk-get3');
    assert.equal(get3.presentation.presentationDigest, get1.presentation.presentationDigest);

    const d0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${startedC01.id}/decision`, {
        idempotencyKey: client.nextKey('clk-d0-ok'),
        decision: 'approve',
        expectedVersion: get3.presentation.requestVersion,
        presentationDigest: get3.presentation.presentationDigest,
      }),
      'clk-d0-ok',
    );
    assert.equal(d0.outcome, 'ok');

    // A second TTL expiry before resuming AwaitPlan must also resolve cleanly
    t.mock.timers.tick(65_000);
    const afterD0 = await client.issueAndContinue(
      startedC01.id,
      { kind: 'resume', expectedTaskVersion: d0.controlVersion, expectedControlVersion: d0.controlVersion, label: 'clk-verify' },
      startedC01.version,
    );
    assert.equal(afterD0.experiment.status, 'waiting-approval');

    t.mock.timers.tick(65_000);
    const get4 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'clk-get4');
    const d1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${startedC01.id}/decision`, {
        idempotencyKey: client.nextKey('clk-d1-ok'),
        decision: 'approve',
        expectedVersion: get4.presentation.requestVersion,
        presentationDigest: get4.presentation.presentationDigest,
      }),
      'clk-d1-ok',
    );
    const completed = await client.issueAndContinue(
      startedC01.id,
      { kind: 'resume', expectedTaskVersion: d1.controlVersion, expectedControlVersion: d1.controlVersion, label: 'clk-deliver' },
      afterD0.experiment.version,
    );
    assert.equal(completed.experiment.status, 'completed');
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

interface RestartScenario {
  readonly hostFile: string;
  readonly profileId: string;
  readonly env: RealTierEnvironment;
  readonly stateRoot: string;
  readonly token: string;
  readonly volumesPath: string;
  readonly resultPath: string;
  readonly incarnation: number;
}

// Each child has a fresh module allocator; the controlled Docker daemon retains its named volumes.
async function runRestartProcess(input: RestartScenario): Promise<void> {
  const spawnSpy = createSpawnDouble();
  if (existsSync(input.volumesPath)) {
    const volumes = JSON.parse(readFileSync(input.volumesPath, 'utf8')) as [string, [string, string][]][];
    for (const [name, files] of volumes) spawnSpy.volumes.set(name, new Map(files.map(([path, bytes]) => [path, Buffer.from(bytes, 'base64')])));
  }
  const volumeBytes = () => JSON.stringify([...spawnSpy.volumes].map(([name, files]) => [name, [...files].map(([path, bytes]) => [path, bytes.toString('base64')])]));
  const retained = volumeBytes();
  const effects: string[][] = [];
  const spawn: StructuredSpawn = (command, args, options) => {
    const commandArgs = args.slice(args.findIndex(arg => !arg.startsWith('--')));
    if (['create', 'start', 'rm', 'kill'].includes(commandArgs[1] ?? '') || options.stdin !== undefined) effects.push([...commandArgs]);
    return spawnSpy.spawn(command, args, options);
  };
  const deps: RealTierDependencies = { env: input.env, stateRoot: input.stateRoot, revision: REV, fetch: createFetchDouble().fetch, ...controlledDockerDependencies(spawn) };
  (globalThis as Record<string, unknown>)[HOOK_KEY] = () => deps;
  const cli = await runEvaluateCli(['serve', '--host', input.hostFile]);
  try {
    assert.equal(cli.exitCode, 0);
    const { host, port } = JSON.parse(cli.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, input.token);
    const startCase = async (caseId: string) =>
      client.unwrap<{ experiment: ExperimentViewShape }>(
        await client.post('/api/experiments', { profileId: input.profileId, idempotencyKey: client.nextKey('restart-start'), source: { kind: 'catalog', caseIds: [caseId] } }),
        'restart-start',
      ).experiment;
    const first = await startCase('C01');
    if (input.incarnation > 0) {
      assert.equal(first.status, 'incomplete', 'a fresh factory cannot adopt retained originals with reused resource IDs');
      assert.equal(first.workflowReport, null);
      assert.deepEqual(effects, [], 'collision refuses before Docker writes or execution');
      assert.equal(volumeBytes(), retained, 'all prior volume bytes remain intact');
      writeFileSync(input.resultPath, JSON.stringify({ status: 'held', retained: true }), 'utf8');
      return;
    }
    assert.equal(first.status, 'waiting-approval', JSON.stringify(first.workflowReport));
    assert.equal(first.workflowReport?.cases[0]?.workflowOutcome, 'waiting-approval');
    const pending = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${first.id}/approval`), 'restart-pending');
    assert.equal(pending.binding.status, 'pending');
    assert.equal(pending.control.mode, 'waiting');
    assert.equal(pending.control.version, 2);
    if (input.incarnation === 0) {
      let current = first;
      for (const label of ['plan', 'verify']) {
        const presentation = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${current.id}/approval`), label);
        const decision = client.unwrap<DecisionReplyShape>(
          await client.post(`/api/experiments/${current.id}/decision`, {
            idempotencyKey: client.nextKey(label),
            decision: 'approve',
            expectedVersion: presentation.presentation.requestVersion,
            presentationDigest: presentation.presentation.presentationDigest,
          }),
          label,
        );
        current = (await client.issueAndContinue(current.id, { kind: 'resume', expectedTaskVersion: decision.controlVersion, expectedControlVersion: decision.controlVersion, label }, current.version))
          .experiment;
      }
      assert.equal(current.status, 'completed');
      assert.equal(current.workflowReport?.cases[0]?.grade, 'pass');
      assert.equal((await startCase('C02')).status, 'waiting-approval');
    }
    writeFileSync(input.resultPath, JSON.stringify({ runId: first.runId, workspaceId: first.workspaceId, decisionId: pending.binding.decisionId }), 'utf8');
  } finally {
    await cli.close?.();
    writeFileSync(input.volumesPath, JSON.stringify([...spawnSpy.volumes].map(([name, files]) => [name, [...files].map(([path, bytes]) => [path, bytes.toString('base64')])])), 'utf8');
    Reflect.deleteProperty(globalThis as Record<string, unknown>, HOOK_KEY);
  }
}

test('serve --host real assembly: restarted factory retains terminal originals and refuses reused resource IDs', async () => {
  const childScenario = process.env['UC03_TEST_RESTART_SCENARIO'];
  if (childScenario !== undefined) {
    await runRestartProcess(JSON.parse(readFileSync(childScenario, 'utf8')) as RestartScenario);
    return;
  }
  const token = ['real', 'serve', 'restart', 'token', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'restart-clock', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: token } });
  try {
    const inputPath = join(sc.outside, 'restart-input.json');
    const resultPath = join(sc.outside, 'restart-result.json');
    let first: unknown;
    for (let incarnation = 0; incarnation < 2; incarnation += 1) {
      const input: RestartScenario = {
        hostFile: sc.hostFile,
        profileId: sc.profileId,
        env: sc.env,
        stateRoot: sc.deps.stateRoot ?? '',
        token,
        volumesPath: join(sc.outside, 'volumes.json'),
        resultPath,
        incarnation,
      };
      writeFileSync(inputPath, JSON.stringify(input), 'utf8');
      const childEnv: NodeJS.ProcessEnv = { ...process.env, UC03_TEST_RESTART_SCENARIO: inputPath };
      delete childEnv.NODE_TEST_CONTEXT;
      await promisify(execFile)(process.execPath, ['--test', '--test-timeout=600000', '--test-name-pattern=restarted factory', fileURLToPath(import.meta.url)], {
        cwd: resolveRepoRoot(),
        env: childEnv,
        timeout: 600_000,
      }).catch((error: unknown) => {
        throw new Error('restart child failed: ' + (error instanceof Error && 'stdout' in error ? String(error.stdout) : 'output unavailable'), { cause: error });
      });
      const result: unknown = JSON.parse(readFileSync(resultPath, 'utf8'));
      if (incarnation === 0) first = result;
      else {
        assert.ok(first, 'the initial process reached its plan pause and completed');
        assert.deepEqual(result, { status: 'held', retained: true });
      }
    }
  } finally {
    sc.cleanup();
  }
});

test('serve --host real assembly: ending NeedsInfo wait closes bounded incomplete, refuses stale/duplicate/revise, and permits a new experiment without restart', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'c02', 'end', 'token', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'c02-end', mode: 'clarify', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  const copiesBefore = countConsoleCopies();
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const c02Start = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('c02-end-start'), source: { kind: 'catalog', caseIds: ['C02'] } }),
      'c02-end-start',
    ).experiment;
    assert.equal(c02Start.status, 'waiting-info');
    assert.ok(c02Start.workflowClarification);
    const callsAtPause = sc.fetchSpy.requests.length;
    assert.ok(callsAtPause > 0);
    assert.equal(
      [...countConsoleCopies()].some(dir => !copiesBefore.has(dir)),
      true,
      'working copy should exist while paused at NeedsInfo',
    );

    // Starting another experiment while C02 is still paused at NeedsInfo is busy (409 EXPERIMENT_ACTIVE).
    const activeConflict = await client.post('/api/experiments', {
      profileId: sc.profileId,
      idempotencyKey: client.nextKey('c02-busy'),
      source: { kind: 'catalog', caseIds: ['C01'] },
    });
    assert.equal(activeConflict.status, 409);
    assert.deepEqual(activeConflict.body, { ok: false, error: 'EXPERIMENT_ACTIVE' });

    // revise at NeedsInfo must stay refused and leave version unchanged.
    const reviseRefused = await client.post(`/api/experiments/${c02Start.id}/directions`, {
      idempotencyKey: client.nextKey('c02-revise'),
      kind: 'revise',
      expectedTaskVersion: 0,
      expectedControlVersion: 0,
      feedback: 'Revise plan instead of clarify.',
    });
    assert.equal(reviseRefused.status, 409);
    assert.deepEqual(reviseRefused.body, { ok: false, error: 'INVALID_CONTROL_RECEIPT' });

    // Stale version end direction must be refused and leave version unchanged.
    const staleEnd = await client.post(`/api/experiments/${c02Start.id}/directions`, {
      idempotencyKey: client.nextKey('c02-end-stale'),
      kind: 'end',
      expectedTaskVersion: 0,
      expectedControlVersion: 99,
    });
    assert.equal(staleEnd.status, 409);
    assert.deepEqual(staleEnd.body, { ok: false, error: 'INVALID_CONTROL_RECEIPT' });

    const snapBeforeEnd = client.unwrap<ExperimentViewShape>(await client.get(`/api/experiments/${c02Start.id}`), 'c02-before-end');
    assert.equal(snapBeforeEnd.version, c02Start.version);

    assert.ok(c02Start.taskId);
    const sessionRoot = sc.deps.stateRoot;
    assert.ok(sessionRoot);
    const sessionDir = readdirSync(sessionRoot).find(name => name.startsWith('console-'));
    assert.ok(sessionDir);
    const owner = await new DurableStatePortV02({ store: new DurableStore(join(sessionRoot, sessionDir, 'store')) }).loadTask(c02Start.taskId);
    assert.ok(owner);

    // Issue valid end direction at current versions with zero answers.
    const endKey = client.nextKey('c02-end-dir');
    const endDir = client.unwrap<{ experiment: ExperimentViewShape; receipt: { receiptRef: string; kind: string; controlVersion: number } }>(
      await client.post(`/api/experiments/${c02Start.id}/directions`, {
        idempotencyKey: endKey,
        kind: 'end',
        expectedTaskVersion: owner.stateVersion,
        expectedControlVersion: 1,
      }),
      'c02-end-dir',
    );
    assert.equal(endDir.receipt.kind, 'end');
    assert.equal(endDir.receipt.controlVersion, 2);

    // Same-key replay succeeds idempotently.
    const endReplay = client.unwrap<{ experiment: ExperimentViewShape; receipt: { receiptRef: string; controlVersion: number } }>(
      await client.post(`/api/experiments/${c02Start.id}/directions`, {
        idempotencyKey: endKey,
        kind: 'end',
        expectedTaskVersion: owner.stateVersion,
        expectedControlVersion: 1,
      }),
      'c02-end-replay',
    );
    assert.equal(endReplay.receipt.receiptRef, endDir.receipt.receiptRef);
    assert.equal(endReplay.experiment.version, endDir.experiment.version);

    // Duplicate end before /continue (both old 0/0 and updated controlVersion) must be refused and change nothing.
    const dupOldEnd = await client.post(`/api/experiments/${c02Start.id}/directions`, {
      idempotencyKey: client.nextKey('c02-end-dup-old'),
      kind: 'end',
      expectedTaskVersion: 0,
      expectedControlVersion: 0,
    });
    assert.equal(dupOldEnd.status, 409);
    assert.deepEqual(dupOldEnd.body, { ok: false, error: 'INVALID_CONTROL_RECEIPT' });

    const dupCurrentEnd = await client.post(`/api/experiments/${c02Start.id}/directions`, {
      idempotencyKey: client.nextKey('c02-end-dup-cur'),
      kind: 'end',
      expectedTaskVersion: endDir.receipt.controlVersion,
      expectedControlVersion: endDir.receipt.controlVersion,
    });
    assert.equal(dupCurrentEnd.status, 409);
    assert.deepEqual(dupCurrentEnd.body, { ok: false, error: 'INVALID_CONTROL_RECEIPT' });

    const snapBeforeCont = client.unwrap<ExperimentViewShape>(await client.get(`/api/experiments/${c02Start.id}`), 'c02-before-cont');
    assert.equal(snapBeforeCont.version, endDir.experiment.version);

    // Continue with the end direction -> bounded INCOMPLETE outcome, zero extra model calls, zero patches, original copy retained.
    const ended = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post(`/api/experiments/${c02Start.id}/continue`, {
        idempotencyKey: client.nextKey('c02-end-cont'),
        directionRef: endDir.receipt.receiptRef,
        expectedVersion: endDir.experiment.version,
      }),
      'c02-end-cont',
    ).experiment;
    assert.equal(ended.status, 'incomplete');
    assert.equal(ended.control, null);
    assert.equal(ended.workflowClarification, null);
    assert.equal(ended.workflowReport?.cases[0]?.workflowOutcome, 'INCOMPLETE');
    assert.equal(ended.workflowReport?.cases[0]?.grade, 'pass');
    assert.equal(ended.workflowReport?.cases[0]?.gradeReason, 'criteria-satisfied');
    assert.equal([...sc.spawnSpy.volumes.keys()].filter(name => name.startsWith('vol-repo-') || name.startsWith('vol-scratch-')).length, 2, 'ended C02 retains its original repo/scratch pair');
    assert.equal(sc.fetchSpy.requests.length, callsAtPause);
    assert.equal(
      sc.fetchSpy.requests.some(req => req.purpose !== 'propose-plan'),
      false,
      'ending NeedsInfo must not request any patch generation',
    );
    assertNoLeaks(JSON.stringify(ended), sc.secrets(envToken), 'c02 ended report');
    assertConsoleCopiesRetained(copiesBefore);

    // Post-terminal duplicate end, revise, and duplicate continue must be refused and change nothing.
    const postTermEnd = await client.post(`/api/experiments/${c02Start.id}/directions`, {
      idempotencyKey: client.nextKey('c02-post-end'),
      kind: 'end',
      expectedTaskVersion: endDir.receipt.controlVersion,
      expectedControlVersion: endDir.receipt.controlVersion,
    });
    assert.equal(postTermEnd.status, 409);
    assert.deepEqual(postTermEnd.body, { ok: false, error: 'INVALID_CONTROL_RECEIPT' });

    const postTermRevise = await client.post(`/api/experiments/${c02Start.id}/directions`, {
      idempotencyKey: client.nextKey('c02-post-revise'),
      kind: 'revise',
      expectedTaskVersion: endDir.receipt.controlVersion,
      expectedControlVersion: endDir.receipt.controlVersion,
      feedback: 'Revise after terminal.',
    });
    assert.equal(postTermRevise.status, 409);
    assert.deepEqual(postTermRevise.body, { ok: false, error: 'INVALID_CONTROL_RECEIPT' });

    const dupContinue = await client.post(`/api/experiments/${c02Start.id}/continue`, {
      idempotencyKey: client.nextKey('c02-dup-cont'),
      directionRef: endDir.receipt.receiptRef,
      expectedVersion: ended.version,
    });
    assert.equal(dupContinue.status, 409);
    assert.deepEqual(dupContinue.body, { ok: false, error: 'DIRECTION_ALREADY_CONSUMED' });

    const snapAfterPost = client.unwrap<ExperimentViewShape>(await client.get(`/api/experiments/${c02Start.id}`), 'c02-after-post');
    assert.equal(snapAfterPost.version, ended.version);
    assert.equal(snapAfterPost.status, 'incomplete');

    // A new experiment can start and complete immediately on the same server without restart.
    const nextC01 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('next-c01-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'next-c01-start',
    ).experiment;
    assert.equal(nextC01.status, 'waiting-approval');
    assert.notEqual(nextC01.id, c02Start.id);

    const p0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${nextC01.id}/approval`), 'next-p0');
    const d0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${nextC01.id}/decision`, {
        idempotencyKey: client.nextKey('next-d0'),
        decision: 'approve',
        expectedVersion: p0.presentation.requestVersion,
        presentationDigest: p0.presentation.presentationDigest,
      }),
      'next-d0',
    );
    const afterD0 = await client.issueAndContinue(
      nextC01.id,
      { kind: 'resume', expectedTaskVersion: d0.controlVersion, expectedControlVersion: d0.controlVersion, label: 'next-verify' },
      nextC01.version,
    );
    assert.equal(afterD0.experiment.status, 'waiting-approval');
    const p1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${nextC01.id}/approval`), 'next-p1');
    const d1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${nextC01.id}/decision`, {
        idempotencyKey: client.nextKey('next-d1'),
        decision: 'approve',
        expectedVersion: p1.presentation.requestVersion,
        presentationDigest: p1.presentation.presentationDigest,
      }),
      'next-d1',
    );
    const completed = await client.issueAndContinue(
      nextC01.id,
      { kind: 'resume', expectedTaskVersion: d1.controlVersion, expectedControlVersion: d1.controlVersion, label: 'next-deliver' },
      afterD0.experiment.version,
    );
    assert.equal(completed.experiment.status, 'completed');
    assertConsoleCopiesRetained(copiesBefore);
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: long baseline and investigation reach the plan pause', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const token = ['real', 'serve', 'long', 'steps', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'long-steps', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: token } });
  let baselineRuns = 0;
  let providerCalls = 0;
  const deps: RealTierDependencies = {
    ...sc.deps,
    ...controlledDockerDependencies(async (command, args, options) => {
      const result = await sc.spawnSpy.spawn(command, args, options);
      const commandArgs = args.slice(args.findIndex(arg => !arg.startsWith('--')));
      if (commandArgs[0] === 'container' && commandArgs[1] === 'start' && sc.spawnSpy.containers.get(commandArgs.at(-1) ?? '')?.args.includes('--label=uc03.role=execution')) {
        baselineRuns += 1;
        t.mock.timers.tick(180_000);
      }
      return result;
    }),
    fetch: async (input, init) => {
      const response = await sc.fetchSpy.fetch(input, init);
      providerCalls += 1;
      t.mock.timers.tick(61_000);
      return response;
    },
  };
  (globalThis as Record<string, unknown>)[HOOK_KEY] = () => deps;
  let cli: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    cli = await runEvaluateCli(['serve', '--host', sc.hostFile]);
    assert.equal(cli.exitCode, 0);
    const { host, port } = JSON.parse(cli.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, token);
    const experiment = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('long-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'long-start',
    ).experiment;
    assert.ok(baselineRuns > 0);
    assert.ok(providerCalls > 0);
    assert.ok(Date.now() - FIXED_NOW_MS > 240_000);
    assert.equal(experiment.status, 'waiting-approval', JSON.stringify(experiment.workflowReport));
    assert.equal(experiment.workflowReport?.cases[0]?.workflowOutcome, 'waiting-approval');
    const pending = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${experiment.id}/approval`), 'long-pending');
    assert.equal(pending.binding.status, 'pending');
    assert.equal(pending.control.mode, 'waiting');
  } finally {
    await cli?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: slow plan request deadline does not reproduce the thrown-route fallback', async t => {
  const { DurableApprovalStore } = await import('../../../src/persistence/adapters/approval-store-adapter.ts');
  const token = ['real', 'serve', 'slow', 'approval', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'slow-approval', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: token } });
  const readRequest = DurableApprovalStore.prototype.readRequest;
  const measure = WorkspaceFilesystemPort.prototype.getCurrentRevisionDigest;
  let delayNextMeasurement = false;
  let delayedMeasurements = 0;
  let finishMeasurement: (() => void) | undefined;
  const measurementFinished = new Promise<void>(resolve => {
    finishMeasurement = resolve;
  });
  t.mock.method(DurableApprovalStore.prototype, 'readRequest', function (this: InstanceType<typeof DurableApprovalStore>, ...args: Parameters<typeof readRequest>) {
    const response = readRequest.apply(this, args);
    if (!response.value && delayedMeasurements === 0) delayNextMeasurement = true;
    return response;
  });
  t.mock.method(WorkspaceFilesystemPort.prototype, 'getCurrentRevisionDigest', async function (this: WorkspaceFilesystemPort, ...args: Parameters<typeof measure>) {
    if (delayNextMeasurement) {
      delayNextMeasurement = false;
      delayedMeasurements += 1;
      await new Promise(resolve => setTimeout(resolve, REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS + 100));
    }
    try {
      return await measure.apply(this, args);
    } finally {
      if (delayedMeasurements > 0) finishMeasurement?.();
    }
  });
  let cli: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    cli = await runEvaluateCli(['serve', '--host', sc.hostFile]);
    assert.equal(cli.exitCode, 0);
    const { host, port } = JSON.parse(cli.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, token);
    const experiment = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('slow-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'slow-start',
    ).experiment;
    assert.equal(delayedMeasurements, 1);
    assert.equal(experiment.status, 'incomplete', JSON.stringify(experiment.workflowReport));
    const observed: { readonly workflowOutcome: string; readonly diagnostic?: string } | undefined = experiment.workflowReport?.cases[0];
    assert.equal(observed?.workflowOutcome, 'INCOMPLETE');
    assert.match(observed?.diagnostic ?? '', /AwaitPlan \[workflow\/unknown\/route-incomplete\]/u);
    assert.doesNotMatch(observed?.diagnostic ?? '', /unconfirmed-owner-transition/u);
  } finally {
    if (delayedMeasurements > 0) await measurementFinished;
    await cli?.close?.();
    sc.cleanup();
  }
});

for (const drift of [false, true]) {
  test(`real console retains snapshot not-run reason and cleans up (drift=${drift})`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
    const envTokenMid = ['real', 'serve', 'mid', 'token', '0123'].join('-');
    const scMid = await setupServeScenario({ tag: 'nr', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envTokenMid } });
    const base = createRealTierGraderCapability({ ...controlledDockerDependencies(scMid.spawnSpy.spawn) });
    let repositoryRoot = '';
    Object.assign(scMid.deps, {
      graderCapability: {
        ...base,
        bindCase: pins => {
          repositoryRoot = pins.repositoryRoot;
          base.bindCase(pins);
        },
        isolationAuthority: { admit: () => undefined },
        finalTree: {
          ...base.finalTree,
          recheckCurrentFinalTree: (binding, snapshot) => {
            if (drift) writeFileSync(join(repositoryRoot, 'src', 'calculator.py'), '# changed after grading\n', 'utf8');
            return base.finalTree.recheckCurrentFinalTree(binding, snapshot);
          },
        },
      } satisfies GraderCapability,
    });
    const copiesBeforeMid = countConsoleCopies();
    let cliMid: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
    try {
      const started = await scMid.captureStderr(() => runEvaluateCli(['serve', '--host', scMid.hostFile]));
      cliMid = started.value;
      assert.equal(cliMid.exitCode, 0);
      const { host, port } = JSON.parse(cliMid.output) as { host: string; port: number };
      const client = makeClient(`http://${host}:${port}`, envTokenMid);

      const startedC01 = client.unwrap<{ experiment: ExperimentViewShape }>(
        await client.post('/api/experiments', { profileId: scMid.profileId, idempotencyKey: client.nextKey('mid-start'), source: { kind: 'catalog', caseIds: ['C01'] } }),
        'mid-start',
      ).experiment;
      assert.equal(startedC01.status, 'waiting-approval');
      assert.equal(
        [...countConsoleCopies()].some(d => !copiesBeforeMid.has(d)),
        true,
        'working copy should exist while waiting-approval',
      );

      const p0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'mid-p0');
      const d0 = client.unwrap<DecisionReplyShape>(
        await client.post(`/api/experiments/${startedC01.id}/decision`, {
          idempotencyKey: client.nextKey('mid-d0'),
          decision: 'approve',
          expectedVersion: p0.presentation.requestVersion,
          presentationDigest: p0.presentation.presentationDigest,
        }),
        'mid-d0',
      );
      const afterD0 = await client.issueAndContinue(
        startedC01.id,
        { kind: 'resume', expectedTaskVersion: d0.controlVersion, expectedControlVersion: d0.controlVersion, label: 'mid-verify' },
        startedC01.version,
      );
      const p1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${startedC01.id}/approval`), 'mid-p1');
      const d1 = client.unwrap<DecisionReplyShape>(
        await client.post(`/api/experiments/${startedC01.id}/decision`, {
          idempotencyKey: client.nextKey('mid-d1'),
          decision: 'approve',
          expectedVersion: p1.presentation.requestVersion,
          presentationDigest: p1.presentation.presentationDigest,
        }),
        'mid-d1',
      );
      const done = await client.issueAndContinue(
        startedC01.id,
        { kind: 'resume', expectedTaskVersion: d1.controlVersion, expectedControlVersion: d1.controlVersion, label: 'mid-deliver' },
        afterD0.experiment.version,
      );
      assert.equal(done.experiment.status, 'completed');
      assert.equal(done.experiment.workflowReport?.cases[0]?.grade, 'not-run');
      assert.equal(done.experiment.workflowReport?.cases[0]?.gradeReason, drift ? 'invalid-observation' : 'private-grading');
      assert.ok(
        done.experiment.workflowReport?.cases[0]?.limitations.includes(
          drift ? 'The final tree changed while the independent grade was being produced.' : 'The independent hidden check lacks admitted isolation or a result bound to its pinned identity.',
        ),
      );
      assert.equal(JSON.stringify(done.experiment).includes('The final tree changed while the independent grade was being produced.'), drift);
      assertNoLeaks(JSON.stringify(done.experiment), scMid.secrets(envTokenMid), 'mid-run grader refusal');
      assertConsoleCopiesRetained(copiesBeforeMid);
    } finally {
      await cliMid?.close?.();
      scMid.cleanup();
    }
  });
}

for (const staleDecision of [false, true]) {
  test(`serve --host real assembly: rejected C01 then approved C01 and C02 get past AwaitPlan (stale=${staleDecision})`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
    const token = 'repeat-case-console-token-01234567';
    const sc = await setupServeScenario({ tag: 'repeat-case', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: token } });
    let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
    try {
      cliResult = (await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]))).value;
      assert.equal(cliResult.exitCode, 0);
      const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
      const client = makeClient(`http://${host}:${port}`, token);
      let stale: ApprovalPresentationShape | undefined;
      let prior: ExperimentViewShape | undefined;
      for (const [caseId, decision] of [
        ['C01', 'reject'],
        ['C01', 'approve'],
        ['C02', 'approve'],
      ] as const) {
        const experiment = client.unwrap<{ experiment: ExperimentViewShape }>(
          await client.post('/api/experiments', {
            profileId: sc.profileId,
            idempotencyKey: client.nextKey('repeat-start'),
            source: { kind: 'catalog', caseIds: [caseId] },
          }),
          'repeat-start',
        ).experiment;
        assert.equal(experiment.status, 'waiting-approval');
        const presentation = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${experiment.id}/approval`), 'repeat-presentation');
        if (prior) {
          assert.notEqual(experiment.runId, prior.runId);
          assert.notEqual(experiment.workspaceId, prior.workspaceId);
        }
        prior = experiment;
        if (staleDecision && stale) {
          const denied = await client.post(`/api/experiments/${experiment.id}/decision`, {
            idempotencyKey: client.nextKey('repeat-stale'),
            decision: 'approve',
            expectedVersion: stale.presentation.requestVersion,
            presentationDigest: stale.presentation.presentationDigest,
          });
          assert.equal(denied.status, 409);
          assert.deepEqual(denied.body, { ok: false, error: 'approval-operation-denied' });
        }
        const recorded = client.unwrap<DecisionReplyShape>(
          await client.post(`/api/experiments/${experiment.id}/decision`, {
            idempotencyKey: client.nextKey('repeat-decision'),
            decision,
            expectedVersion: presentation.presentation.requestVersion,
            presentationDigest: presentation.presentation.presentationDigest,
          }),
          'repeat-decision',
        );
        const continued = await client.issueAndContinue(
          experiment.id,
          {
            kind: 'resume',
            expectedTaskVersion: recorded.controlVersion,
            expectedControlVersion: recorded.controlVersion,
            label: 'repeat-resume',
          },
          experiment.version,
        );
        if (decision === 'reject') {
          assert.equal(continued.experiment.status, 'waiting-info');
          assert.ok(continued.experiment.control);
          const ended = await client.issueAndContinue(
            experiment.id,
            {
              kind: 'end',
              expectedTaskVersion: continued.experiment.control.taskVersion,
              expectedControlVersion: continued.experiment.control.controlVersion,
              decisionRef: presentation.binding.decisionId,
              label: 'repeat-end',
            },
            continued.experiment.version,
          );
          assert.equal(ended.experiment.status, 'incomplete');
          stale = presentation;
        } else {
          assert.equal(continued.experiment.status, 'waiting-approval', JSON.stringify(continued.experiment));
          const verify = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${experiment.id}/approval`), 'repeat-verify');
          assert.notEqual(verify.binding.decisionId, presentation.binding.decisionId);
          const delivery = client.unwrap<DecisionReplyShape>(
            await client.post(`/api/experiments/${experiment.id}/decision`, {
              idempotencyKey: client.nextKey('repeat-deliver'),
              decision: 'approve',
              expectedVersion: verify.presentation.requestVersion,
              presentationDigest: verify.presentation.presentationDigest,
            }),
            'repeat-deliver',
          );
          const completed = await client.issueAndContinue(
            experiment.id,
            {
              kind: 'resume',
              expectedTaskVersion: delivery.controlVersion,
              expectedControlVersion: delivery.controlVersion,
              label: 'repeat-complete',
            },
            continued.experiment.version,
          );
          assert.equal(completed.experiment.status, 'completed', JSON.stringify(completed.experiment));
          stale = presentation;
        }
      }
    } finally {
      await cliResult?.close?.();
      sc.cleanup();
      t.mock.timers.reset();
    }
  });
}

test('serve --host real assembly: custom-bug route selects first catalog template, replaces 6 fields, isolates identity/copies, stays ungraded, and leaves catalog grades untouched', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'cust', 'route', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'custom-full', includeC03: true, extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  const copiesBefore = countConsoleCopies();
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const repoC01Dir = join(sc.outside, 'repo-C01');
    const repoC03Dir = join(sc.outside, 'repo-C03');
    const c01InitialDigest = await new WorkspaceFilesystemPort({ root: repoC01Dir }).getCurrentRevisionDigest();
    const c01Fixture = JSON.parse(readFileSync(join(sc.outside, 'fixture-C01.json'), 'utf8')) as { readonly task: BugTask };
    const c01RepoBefore = readFileSync(join(repoC01Dir, 'src', 'calculator.py'), 'utf8');

    // Add a second catalog entry C04 pointing to the same repositoryId as C01 with distinct config/limits;
    // template selection must choose the first admitted entry (C01) in catalog order.
    const c04Task: BugTask = {
      ...c01Fixture.task,
      taskId: `task-${sc.tag}-C04`,
      configId: 'config-c04-secondary',
      configVersion: '2.0.0',
      limits: { ...c01Fixture.task.limits, timeoutMs: 9_999 },
    };
    const c04FixtureDoc = JSON.stringify({ task: c04Task, repositoryRoot: 'repo-C01' });
    const c04FixturePath = join(sc.outside, 'fixture-C04.json');
    writeFileSync(c04FixturePath, c04FixtureDoc, 'utf8');
    const catalogJson = JSON.parse(readFileSync(sc.catalogPath, 'utf8')) as { readonly catalog: Record<string, unknown>[] };
    catalogJson.catalog.push({
      caseId: 'C04',
      initialRepositoryDigest: c01InitialDigest.slice(7),
      fixturePath: c04FixturePath,
      fixtureDigest: sha256Text(c04FixtureDoc),
      grader: { path: sc.c02GraderPath, digest: `sha256:${sc.c02GraderDigest}` },
    });
    writeFileSync(sc.catalogPath, JSON.stringify(catalogJson), 'utf8');

    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const customBug1 = {
      goal: 'Custom bug 1: return CalculationError when divisor is zero',
      observedBehavior: 'ZeroDivisionError raised on divide(1, 0)',
      expectedBehavior: 'CalculationError raised on divide(1, 0)',
      reproduction: 'Call divide(1, 0) and inspect the raised exception',
      acceptanceCriteria: ['divide(1, 0) raises CalculationError'],
      constraints: ['Keep existing signature', 'Do not modify tests'],
    };

    const start1 = client.unwrap<{
      experiment: ExperimentViewShape & {
        readonly submission?: { readonly submissionId: string; readonly submissionDigest: string; readonly repositoryId: string; readonly checkSetId: string } | null;
      };
    }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('cust-1-start'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: {
            ...customBug1,
            goal: `  ${customBug1.goal}  `,
            observedBehavior: ` ${customBug1.observedBehavior} `,
            expectedBehavior: ` ${customBug1.expectedBehavior} `,
            reproduction: ` ${customBug1.reproduction} `,
          },
        },
      }),
      'cust-1-start',
    ).experiment;

    assert.equal(start1.scope, 'exploratory');
    assert.equal(start1.status, 'waiting-approval');
    assert.equal(start1.graded, false);
    assert.equal(start1.workflowReport, null);
    assert.ok(start1.taskId && start1.runId && start1.workspaceId);
    assert.notEqual(start1.taskId, c01Fixture.task.taskId);
    assert.notEqual(start1.taskId, c04Task.taskId);
    assert.match(start1.submission?.submissionId ?? '', /^sub-[a-f0-9]{32}$/u);
    assert.match(start1.submission?.submissionDigest ?? '', /^[a-f0-9]{64}$/u);
    assert.equal(start1.submission?.repositoryId, `repo-${sc.tag}-C01`);
    assert.equal(start1.submission?.checkSetId, 'checks-configured');

    // Working copy exists while paused at AwaitPlan and template repository remains unmodified.
    const liveCopies = [...countConsoleCopies()].filter(d => !copiesBefore.has(d));
    assert.equal(liveCopies.length, 1);

    // Seeded owner task matches C01 template with exact 6 fields replaced.
    assert.ok(sc.deps.stateRoot);
    const consoleStateRoot = sc.deps.stateRoot;
    const consoleDirs1 = readdirSync(consoleStateRoot)
      .filter(name => name.startsWith('console-'))
      .sort();
    assert.equal(consoleDirs1.length, 1);
    const consoleDir1 = consoleDirs1[0];
    assert.ok(consoleDir1);
    const owner1 = await new DurableStatePortV02({ store: new DurableStore(join(consoleStateRoot, consoleDir1, 'store')) }).loadTask(start1.taskId);
    assert.ok(owner1?.taskContext);
    assert.deepEqual(owner1.taskContext, {
      ...c01Fixture.task,
      taskId: start1.taskId,
      goal: customBug1.goal,
      observedBehavior: customBug1.observedBehavior,
      expectedBehavior: customBug1.expectedBehavior,
      reproduction: customBug1.reproduction,
      acceptanceCriteria: customBug1.acceptanceCriteria,
      constraints: customBug1.constraints,
    });

    // Full approval journey -> completed, ungraded, comparison 404, hidden checks 0, copy cleaned up.
    const p10 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${start1.id}/approval`), 'cust-1-p0');
    const d10 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${start1.id}/decision`, {
        idempotencyKey: client.nextKey('cust-1-d0'),
        decision: 'approve',
        expectedVersion: p10.presentation.requestVersion,
        presentationDigest: p10.presentation.presentationDigest,
      }),
      'cust-1-d0',
    );
    const after10 = await client.issueAndContinue(
      start1.id,
      { kind: 'resume', expectedTaskVersion: d10.controlVersion, expectedControlVersion: d10.controlVersion, label: 'cust-1-verify' },
      start1.version,
    );
    assert.equal(after10.experiment.status, 'waiting-approval');
    const p11 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${start1.id}/approval`), 'cust-1-p1');
    const d11 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${start1.id}/decision`, {
        idempotencyKey: client.nextKey('cust-1-d1'),
        decision: 'approve',
        expectedVersion: p11.presentation.requestVersion,
        presentationDigest: p11.presentation.presentationDigest,
      }),
      'cust-1-d1',
    );
    const done1 = await client.issueAndContinue(
      start1.id,
      { kind: 'resume', expectedTaskVersion: d11.controlVersion, expectedControlVersion: d11.controlVersion, label: 'cust-1-deliver' },
      after10.experiment.version,
    );
    assert.equal(done1.experiment.scope, 'exploratory');
    assert.equal(done1.experiment.status, 'completed');
    assert.equal(done1.experiment.graded, false);
    assert.equal(done1.experiment.workflowReport, null);
    assert.equal(sc.spawnSpy.hiddenChecks.length, 0);
    assert.equal(readFileSync(join(repoC01Dir, 'src', 'calculator.py'), 'utf8'), c01RepoBefore);
    assertConsoleCopiesRetained(copiesBefore);

    const compareCustom = await client.post('/api/comparisons', {
      idempotencyKey: client.nextKey('cust-compare'),
      baselineId: start1.id,
      candidateId: start1.id,
      policy: 'guarded',
    });
    assert.equal(compareCustom.status, 404);
    assert.deepEqual(compareCustom.body, { ok: false, error: 'WORKFLOW_REPORT_NOT_FOUND' });

    // Second custom experiment with identical public fields (minus optional constraints -> []): fresh IDs, reject + end cleanup.
    const start2 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('cust-2-start'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: {
            goal: customBug1.goal,
            observedBehavior: customBug1.observedBehavior,
            expectedBehavior: customBug1.expectedBehavior,
            reproduction: customBug1.reproduction,
            acceptanceCriteria: customBug1.acceptanceCriteria,
          },
        },
      }),
      'cust-2-start',
    ).experiment;
    assert.equal(start2.status, 'waiting-approval');
    assert.ok(start2.taskId && start2.runId && start2.workspaceId);
    assert.notEqual(start2.taskId, start1.taskId);
    assert.notEqual(start2.runId, start1.runId);
    assert.notEqual(start2.workspaceId, start1.workspaceId);
    const consoleDirs2 = readdirSync(consoleStateRoot).filter(name => name.startsWith('console-') && !consoleDirs1.includes(name));
    assert.equal(consoleDirs2.length, 1);
    const consoleDir2 = consoleDirs2[0];
    assert.ok(consoleDir2);
    const owner2 = await new DurableStatePortV02({ store: new DurableStore(join(consoleStateRoot, consoleDir2, 'store')) }).loadTask(start2.taskId);
    assert.deepEqual(owner2?.taskContext?.constraints, []);

    const p20 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${start2.id}/approval`), 'cust-2-p0');
    const rej2 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${start2.id}/decision`, {
        idempotencyKey: client.nextKey('cust-2-reject'),
        decision: 'reject',
        expectedVersion: p20.presentation.requestVersion,
        presentationDigest: p20.presentation.presentationDigest,
      }),
      'cust-2-reject',
    );
    const fb2 = await client.issueAndContinue(start2.id, { kind: 'resume', expectedTaskVersion: rej2.controlVersion, expectedControlVersion: rej2.controlVersion, label: 'cust-2-fb' }, start2.version);
    assert.equal(fb2.experiment.status, 'waiting-info');
    assert.ok(fb2.experiment.control);
    const ended2 = await client.issueAndContinue(
      start2.id,
      {
        kind: 'end',
        expectedTaskVersion: fb2.experiment.control.taskVersion,
        expectedControlVersion: fb2.experiment.control.controlVersion,
        decisionRef: p20.binding.decisionId,
        label: 'cust-2-end',
      },
      fb2.experiment.version,
    );
    assert.equal(ended2.experiment.status, 'incomplete');
    assert.equal(ended2.experiment.workflowReport, null);
    assertConsoleCopiesRetained(copiesBefore);

    // Third custom experiment targeting unpinned catalog repository C03 succeeds without consulting PINS or checkGraderReady.
    const start3 = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('cust-3-c03'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C03`,
          checkSetId: 'checks-configured',
          bugInput: { ...customBug1, goal: 'Custom bug targeting unpinned C03 repo' },
        },
      }),
      'cust-3-c03',
    ).experiment;
    assert.equal(start3.scope, 'exploratory');
    assert.equal(start3.status, 'waiting-approval');
    assert.equal(start3.graded, false);
    assert.equal(start3.workflowReport, null);
    const p30 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${start3.id}/approval`), 'cust-3-p0');
    const rej3 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${start3.id}/decision`, {
        idempotencyKey: client.nextKey('cust-3-reject'),
        decision: 'reject',
        expectedVersion: p30.presentation.requestVersion,
        presentationDigest: p30.presentation.presentationDigest,
      }),
      'cust-3-reject',
    );
    const fb3 = await client.issueAndContinue(start3.id, { kind: 'resume', expectedTaskVersion: rej3.controlVersion, expectedControlVersion: rej3.controlVersion, label: 'cust-3-fb' }, start3.version);
    assert.ok(fb3.experiment.control);
    await client.issueAndContinue(
      start3.id,
      {
        kind: 'end',
        expectedTaskVersion: fb3.experiment.control.taskVersion,
        expectedControlVersion: fb3.experiment.control.controlVersion,
        decisionRef: p30.binding.decisionId,
        label: 'cust-3-end',
      },
      fb3.experiment.version,
    );
    assert.equal(existsSync(join(repoC03Dir, 'src', 'calculator.py')), true);

    // Catalog C01 run on the same server retains full pinned grading and report.
    const catRun = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('cat-after-cust'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'cat-after-cust',
    ).experiment;
    assert.equal(catRun.scope, 'catalog');
    assert.equal(catRun.graded, true);
    assert.equal(catRun.taskId, c01Fixture.task.taskId);
    const cp0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catRun.id}/approval`), 'cat-p0');
    const cd0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catRun.id}/decision`, {
        idempotencyKey: client.nextKey('cat-d0'),
        decision: 'approve',
        expectedVersion: cp0.presentation.requestVersion,
        presentationDigest: cp0.presentation.presentationDigest,
      }),
      'cat-d0',
    );
    const cafter0 = await client.issueAndContinue(
      catRun.id,
      { kind: 'resume', expectedTaskVersion: cd0.controlVersion, expectedControlVersion: cd0.controlVersion, label: 'cat-verify' },
      catRun.version,
    );
    const cp1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catRun.id}/approval`), 'cat-p1');
    const cd1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catRun.id}/decision`, {
        idempotencyKey: client.nextKey('cat-d1'),
        decision: 'approve',
        expectedVersion: cp1.presentation.requestVersion,
        presentationDigest: cp1.presentation.presentationDigest,
      }),
      'cat-d1',
    );
    const catDone = await client.issueAndContinue(
      catRun.id,
      { kind: 'resume', expectedTaskVersion: cd1.controlVersion, expectedControlVersion: cd1.controlVersion, label: 'cat-deliver' },
      cafter0.experiment.version,
    );
    assert.equal(catDone.experiment.status, 'completed');
    assert.equal(catDone.experiment.workflowReport?.cases[0]?.grade, 'pass');
    assert.equal(sc.spawnSpy.hiddenChecks.length, 1);
    assertNoLeaks(JSON.stringify(done1.experiment), sc.secrets(envToken), 'custom completed view');
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: custom-bug route supports NeedsInfo clarification resume and end with working-copy cleanup', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'cust', 'clarify', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'custom-clarify', mode: 'clarify', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  const copiesBefore = countConsoleCopies();
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const custStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('cust-clar-start'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: {
            goal: 'Clarify zero divisor behavior',
            observedBehavior: 'ZeroDivisionError',
            expectedBehavior: 'CalculationError',
            reproduction: 'pytest -q tests/test_calculator.py',
            acceptanceCriteria: ['Raises CalculationError'],
          },
        },
      }),
      'cust-clar-start',
    ).experiment;
    assert.equal(custStart.status, 'waiting-info');
    assert.equal(custStart.graded, false);
    assert.equal(custStart.workflowReport, null);
    assert.ok(custStart.control && custStart.workflowClarification);
    assert.equal(
      [...countConsoleCopies()].some(dir => !copiesBefore.has(dir)),
      true,
    );

    const answered = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post(`/api/experiments/${custStart.id}/answers`, {
        idempotencyKey: client.nextKey('cust-clar-answer'),
        questionId: custStart.workflowClarification.questionId,
        questionDigest: custStart.workflowClarification.questionDigest,
        expectedVersion: custStart.version,
        answers: ['Raise CalculationError when divisor is zero.'],
      }),
      'cust-clar-answer',
    ).experiment;

    const resumed = await client.issueAndContinue(
      custStart.id,
      { kind: 'resume', expectedTaskVersion: custStart.control.taskVersion, expectedControlVersion: custStart.control.controlVersion, label: 'cust-clar-resume' },
      answered.version,
    );
    assert.equal(resumed.experiment.status, 'waiting-approval');
    const p0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${custStart.id}/approval`), 'cust-clar-p0');
    const d0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${custStart.id}/decision`, {
        idempotencyKey: client.nextKey('cust-clar-d0'),
        decision: 'approve',
        expectedVersion: p0.presentation.requestVersion,
        presentationDigest: p0.presentation.presentationDigest,
      }),
      'cust-clar-d0',
    );
    const afterD0 = await client.issueAndContinue(
      custStart.id,
      { kind: 'resume', expectedTaskVersion: d0.controlVersion, expectedControlVersion: d0.controlVersion, label: 'cust-clar-verify' },
      resumed.experiment.version,
    );
    const p1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${custStart.id}/approval`), 'cust-clar-p1');
    const d1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${custStart.id}/decision`, {
        idempotencyKey: client.nextKey('cust-clar-d1'),
        decision: 'approve',
        expectedVersion: p1.presentation.requestVersion,
        presentationDigest: p1.presentation.presentationDigest,
      }),
      'cust-clar-d1',
    );
    const completed = await client.issueAndContinue(
      custStart.id,
      { kind: 'resume', expectedTaskVersion: d1.controlVersion, expectedControlVersion: d1.controlVersion, label: 'cust-clar-deliver' },
      afterD0.experiment.version,
    );
    assert.equal(completed.experiment.status, 'completed');
    assert.equal(completed.experiment.graded, false);
    assert.equal(completed.experiment.workflowReport, null);
    assertConsoleCopiesRetained(copiesBefore);
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: custom-bug route refuses unconfigured inputs, extra fields, missing template, invalid task, and docker drop before seed or model calls', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'cust', 'refuse', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'custom-refuse', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  const copiesBefore = countConsoleCopies();
  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  try {
    // Direct factory checks for customRoute contract invariants & route-level refusals
    const created = createHostAssembly(sc.deps);
    assert.equal('host' in created, true);
    if (!('host' in created)) return;
    const digests = realTierHostDigestsOf(created.assembly.profile);
    const configuration = {
      identity: { profileId: digests.profileId, profileDigest: digests.profileDigest, configDigest: digests.configDigest, pricingDigest: digests.pricingDigest },
      profileDigest: digests.profileDigest,
      configDigest: digests.configDigest,
      pricingDigest: digests.pricingDigest,
      requestedModel: digests.requestedModel,
      adapterVersions: digests.adapterVersions,
    };
    const readiness = prepareUC03Host({
      ...created.host,
      pins: {
        contractVersion: REAL_TIER_DELIVERY_CONTRACT,
        revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, created.assembly.revision])),
      },
      identity: configuration.identity,
    });
    assert.equal(readiness.status, 'ready');
    if (readiness.status !== 'ready') return;
    const hostAssembly = created.console({ readiness, configuration });
    assert.ok(hostAssembly.customRoute, 'real console factory must expose customRoute');
    assert.equal(hostAssembly.customRoute.workflowReport, undefined);

    const { bindEvaluationSource } = await import('../../../src/runtime/evaluation-profile-source.ts');
    const sourceHost = { profile: hostAssembly.profile, catalog: hostAssembly.catalog, repositoryIds: hostAssembly.repositoryIds, checkSetIds: hostAssembly.checkSetIds };
    const boundBug = bindEvaluationSource(
      {
        kind: 'bug',
        repositoryId: `repo-${sc.tag}-C01`,
        checkSetId: 'checks-configured',
        bugInput: {
          goal: 'Valid goal',
          observedBehavior: 'ZeroDivisionError',
          expectedBehavior: 'CalculationError',
          reproduction: 'pytest -q tests/test_calculator.py',
          acceptanceCriteria: ['Raises CalculationError'],
        },
      },
      sourceHost,
    );
    assert.equal(boundBug.ok, true);
    assert.ok(boundBug.ok);
    assert.equal(boundBug.value.kind, 'bug');
    if (boundBug.value.kind !== 'bug') throw new Error('Expected bug source');
    const bugSource = boundBug.value;

    const customRoute = hostAssembly.customRoute;
    assert.ok(customRoute);
    const bindCustomCase = customRoute.bindCase;
    assert.ok(bindCustomCase);

    // Missing template repositoryId refuses cleanly at resolveTask without seeding
    await assert.rejects(
      async () =>
        customRoute.resolveTask({
          experimentId: 'exp-missing-template',
          source: { ...bugSource, repositoryId: 'repo-unmapped' },
          priorState: null,
          answers: [],
        }),
      /MISSING_CUSTOM_TEMPLATE/u,
    );
    // Leading whitespace goal causes validateBugTask trim mismatch vs taskMatchesSource -> refuses cleanly
    await assert.rejects(
      async () =>
        customRoute.resolveTask({
          experimentId: 'exp-invalid-task',
          source: { ...bugSource, bugInput: { ...bugSource.bugInput, goal: ' padded goal ' } },
          priorState: null,
          answers: [],
        }),
      /INVALID_CUSTOM_TASK/u,
    );
    // Mutating non-6 template fields at bindCase refuses before seed/docker/model call
    const resolvedOk = await customRoute.resolveTask({ experimentId: 'exp-bind-check', source: bugSource, priorState: null, answers: [] });
    const badBind = await bindCustomCase({
      experimentId: 'exp-bind-check',
      source: bugSource,
      task: { ...resolvedOk, configId: 'tampered-config' },
      priorState: null,
      answers: [],
    });
    assert.deepEqual(badBind, { ok: false, reasonCode: 'INVALID_CUSTOM_TASK' });
    assert.equal(sc.fetchSpy.requests.length, 0);
    assert.deepEqual(listFilesRecursive(join(sc.outside, 'state')), [], 'route-level custom refusals must not seed or write any task record');

    // Install a valid GraderCapability spy verifying customRoute never touches grader evidence while catalog C01 does.
    const baseCap = createRealTierGraderCapability({ ...controlledDockerDependencies(sc.spawnSpy.spawn) });
    let bindCaseCalls = 0;
    const spiedGraderCap: GraderCapability = {
      tier: baseCap.tier,
      isolationAuthority: baseCap.isolationAuthority,
      executor: baseCap.executor,
      finalTree: baseCap.finalTree,
      bindCase: pins => {
        bindCaseCalls += 1;
        baseCap.bindCase?.(pins);
      },
    };
    const origDepsFn = (globalThis as Record<string, unknown>)[HOOK_KEY] as () => RealTierDependencies;
    (globalThis as Record<string, unknown>)[HOOK_KEY] = () => ({ ...origDepsFn(), graderCapability: spiedGraderCap });

    // HTTP refusals through real console server
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);

    const badRepo = await client.post('/api/experiments', {
      profileId: sc.profileId,
      idempotencyKey: client.nextKey('cust-bad-repo'),
      source: {
        kind: 'bug',
        repositoryId: 'repo-unknown',
        checkSetId: 'checks-configured',
        bugInput: {
          goal: 'Goal',
          observedBehavior: 'Observed',
          expectedBehavior: 'Expected',
          reproduction: 'pytest -q',
          acceptanceCriteria: ['Passes'],
        },
      },
    });
    assert.equal(badRepo.status, 503);
    assert.deepEqual(badRepo.body, { ok: false, error: 'UNCONFIGURED_REPOSITORY' });

    const badCheck = await client.post('/api/experiments', {
      profileId: sc.profileId,
      idempotencyKey: client.nextKey('cust-bad-check'),
      source: {
        kind: 'bug',
        repositoryId: `repo-${sc.tag}-C01`,
        checkSetId: 'checks-unknown',
        bugInput: {
          goal: 'Goal',
          observedBehavior: 'Observed',
          expectedBehavior: 'Expected',
          reproduction: 'pytest -q',
          acceptanceCriteria: ['Passes'],
        },
      },
    });
    assert.equal(badCheck.status, 503);
    assert.deepEqual(badCheck.body, { ok: false, error: 'UNCONFIGURED_CHECK_SET' });

    const extraField = await client.post('/api/experiments', {
      profileId: sc.profileId,
      idempotencyKey: client.nextKey('cust-extra-field'),
      source: {
        kind: 'bug',
        repositoryId: `repo-${sc.tag}-C01`,
        checkSetId: 'checks-configured',
        bugInput: {
          goal: 'Goal',
          observedBehavior: 'Observed',
          expectedBehavior: 'Expected',
          reproduction: 'pytest -q',
          acceptanceCriteria: ['Passes'],
          limits: { timeoutMs: 1 },
        },
      },
    });
    assert.equal(extraField.status, 503);
    assert.deepEqual(extraField.body, { ok: false, error: 'UNKNOWN_FIELD' });

    // Custom route never consults PINS or graderCapability during bindCase/execution.
    bindCaseCalls = 0;
    const customWithoutGrader = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('cust-no-grader-check'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: {
            goal: 'Custom ignores grader',
            observedBehavior: 'ZeroDivisionError',
            expectedBehavior: 'CalculationError',
            reproduction: 'pytest -q tests/test_calculator.py',
            acceptanceCriteria: ['Raises CalculationError'],
          },
        },
      }),
      'cust-no-grader-check',
    ).experiment;
    assert.equal(customWithoutGrader.status, 'waiting-approval');
    assert.equal(bindCaseCalls, 0, 'customRoute must not consult graderCapability');
    const pGr = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${customWithoutGrader.id}/approval`), 'cust-nogr-p0');
    const rGr = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${customWithoutGrader.id}/decision`, {
        idempotencyKey: client.nextKey('cust-nogr-rej'),
        decision: 'reject',
        expectedVersion: pGr.presentation.requestVersion,
        presentationDigest: pGr.presentation.presentationDigest,
      }),
      'cust-nogr-rej',
    );
    const fGr = await client.issueAndContinue(
      customWithoutGrader.id,
      { kind: 'resume', expectedTaskVersion: rGr.controlVersion, expectedControlVersion: rGr.controlVersion, label: 'cust-nogr-fb' },
      customWithoutGrader.version,
    );
    assert.ok(fGr.experiment.control);
    await client.issueAndContinue(
      customWithoutGrader.id,
      {
        kind: 'end',
        expectedTaskVersion: fGr.experiment.control.taskVersion,
        expectedControlVersion: fGr.experiment.control.controlVersion,
        decisionRef: pGr.binding.decisionId,
        label: 'cust-nogr-end',
      },
      fGr.experiment.version,
    );
    assert.equal(bindCaseCalls, 0);

    // Host/catalog drift on disk refuses customRoute before seed or model calls and leaves no temp copy.
    const fetchesBeforeDrift = sc.fetchSpy.requests.length;
    const origC01Grader = readFileSync(sc.c01GraderPath, 'utf8');
    writeFileSync(sc.c01GraderPath, JSON.stringify({ corrupted: true }), 'utf8');
    const driftRefused = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('cust-drift'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: {
            goal: 'Drift check',
            observedBehavior: 'Observed',
            expectedBehavior: 'Expected',
            reproduction: 'pytest -q',
            acceptanceCriteria: ['Passes'],
          },
        },
      }),
      'cust-drift',
    ).experiment;
    assert.equal(driftRefused.status, 'incomplete');
    assert.equal(driftRefused.taskId, null);
    assert.equal(sc.fetchSpy.requests.length, fetchesBeforeDrift);
    writeFileSync(sc.c01GraderPath, origC01Grader, 'utf8');

    const fetchesBeforeDocker = sc.fetchSpy.requests.length;
    sc.spawnSpy.state.versionFail = true;
    const dockerDown = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('cust-docker-down'),
        source: {
          kind: 'bug',
          repositoryId: `repo-${sc.tag}-C01`,
          checkSetId: 'checks-configured',
          bugInput: {
            goal: 'Goal',
            observedBehavior: 'Observed',
            expectedBehavior: 'Expected',
            reproduction: 'pytest -q',
            acceptanceCriteria: ['Passes'],
          },
        },
      }),
      'cust-docker-down',
    ).experiment;
    assert.equal(dockerDown.status, 'incomplete');
    assert.equal(dockerDown.taskId, null);
    assert.equal(sc.fetchSpy.requests.length, fetchesBeforeDocker);
    assertConsoleCopiesRetained(copiesBefore);
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('serve --host real assembly: retains exact resources and W1 bytes on terminal catalog/custom runs, preserves waiting holds, and retries explicitly failed disposition', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const envToken = ['real', 'serve', 'vol', 'rel', '0123'].join('-');
  const sc = await setupServeScenario({ tag: 'vol-rel', mode: 'repair', extraEnv: { [REAL_CONSOLE_TOKEN_ENV]: envToken } });
  let mode: 'repair' | 'clarify' = 'repair';
  let clarifyAsked = false;
  let throwOnFetch = false;
  let throwOnStateTransition = false;
  let stateTransitionThrew = false;
  let failNextDisposition = false;
  let dispositionFailures = 0;
  const retentionFailures: unknown[] = [];
  let observedDispositions = 0;
  let selectedVolumes: { repoVolumeId: string; scratchVolumeId: string; workspaceId: string } | undefined;
  let failCopyRemove = false;
  let copyRemoveCalls = 0;
  let volumeRmCalls = 0;
  let repoScratchRmCalls = 0;
  let clarifySeq = 0;
  const orderTrace: string[] = [];
  let holdNextRecheck: { readonly entered: ReturnType<typeof deferred>; readonly release: ReturnType<typeof deferred> } | undefined;

  const origTransition = DurableStatePortV02.prototype.transition;
  t.mock.method(DurableStatePortV02.prototype, 'transition', function (this: InstanceType<typeof DurableStatePortV02>, nextState: Parameters<typeof origTransition>[0], expectedVersion: number) {
    if (throwOnStateTransition && expectedVersion >= 1) {
      stateTransitionThrew = true;
      throw new Error('SIMULATED_STATE_TRANSITION_THROW');
    }
    return origTransition.call(this, nextState, expectedVersion);
  });

  const createWorkspace = DockerWorkspaceManager.prototype.createWorkspace;
  t.mock.method(DockerWorkspaceManager.prototype, 'createWorkspace', async function (this: DockerWorkspaceManager, input: Parameters<typeof createWorkspace>[0]) {
    const workspace = await createWorkspace.call(this, input);
    selectedVolumes = { repoVolumeId: workspace.repoVolumeId, scratchVolumeId: workspace.scratchVolumeId, workspaceId: workspace.workspaceId };
    return workspace;
  });
  const dispose = DockerWorkspaceManager.prototype.disposeWorkspace;
  const volumeFacts = () => [...sc.spawnSpy.volumes].map(([id, files]) => [id, [...files].map(([path, bytes]) => [path, bytes.toString('hex')]).sort()]).sort();
  t.mock.method(DockerWorkspaceManager.prototype, 'disposeWorkspace', async function (this: DockerWorkspaceManager, taskId: string, workspaceId: string) {
    if (failNextDisposition) {
      failNextDisposition = false;
      dispositionFailures++;
      throw new Error('SIMULATED_DISPOSITION_FAILURE');
    }
    const before = volumeFacts();
    const copies = [...countConsoleCopies()].filter(dir => !copiesBefore.has(dir)).map(dir => [dir, copyDigest(join(tmpdir(), dir))]);
    const result = await dispose.call(this, taskId, workspaceId);
    try {
      assert.deepEqual(result, { disposition: 'retained', reason: 'anchored-originals', taskId, workspaceId });
      assert.deepEqual(volumeFacts(), before, 'terminal disposition preserves original and view bytes');
      assert.deepEqual(
        copies.map(([dir]) => [dir, copyDigest(join(tmpdir(), String(dir)))]),
        copies,
        'terminal disposition preserves W1 bytes',
      );
      observedDispositions++;
    } catch (error) {
      retentionFailures.push(error);
      throw error;
    }
    return result;
  });
  const origSpawn = sc.spawnSpy.spawn;
  const wrappedSpawn: StructuredSpawn = async (command, args, options) => {
    if (args[0] === 'volume' && args[1] === 'rm') {
      const targetVol = args[2] ?? '';
      if (targetVol.startsWith('vol-repo-') || targetVol.startsWith('vol-scratch-') || targetVol.startsWith('view-')) {
        volumeRmCalls += 1;
        if (!targetVol.startsWith('view-')) repoScratchRmCalls += 1;
        orderTrace.push('volumeRm');
      }
    }
    return origSpawn(command, args, options);
  };

  const baseFetch = sc.fetchSpy.fetch;
  const wrappedFetch: typeof globalThis.fetch = async (input, init) => {
    if (throwOnFetch) throw new Error('SIMULATED_FETCH_THROW');
    if (mode === 'clarify') {
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const parsedBody = JSON.parse(bodyText) as { messages?: { content?: string }[] };
      const prompt = JSON.parse(parsedBody.messages?.[0]?.content ?? '{}') as {
        task?: { evidenceRefs?: readonly string[] };
        request?: { role?: string; purpose?: string };
        untrustedEvidence?: readonly unknown[];
      };
      if (prompt.request?.role === 'coder' && prompt.request?.purpose === 'propose-plan') {
        const hasEvidence = (prompt.task?.evidenceRefs?.length ?? 0) > 0 || (prompt.untrustedEvidence?.length ?? 0) > 0;
        if (hasEvidence && !clarifyAsked) {
          clarifyAsked = true;
          return new Response(
            JSON.stringify({
              id: `msg_clar_${++clarifySeq}`,
              type: 'message',
              role: 'assistant',
              model: RETURNED_MODEL,
              stop_reason: 'end_turn',
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    kind: 'request-info',
                    proposalId: `clar-${clarifySeq}`,
                    questions: [{ questionId: 'q-denominator', text: 'Should divide raise CalculationError on zero?' }],
                    evidenceRefs: ['src/calculator.py'],
                  }),
                },
              ],
              usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 0 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
      }
    }
    return baseFetch(input, init);
  };

  const baseCap = createRealTierGraderCapability({ ...controlledDockerDependencies(wrappedSpawn) });
  const tracedCap: GraderCapability = {
    tier: baseCap.tier,
    isolationAuthority: baseCap.isolationAuthority,
    executor: baseCap.executor,
    bindCase: pins => baseCap.bindCase?.(pins),
    finalTree: {
      freezeFinalTree: async binding => {
        orderTrace.push('freezeFinalTree');
        return baseCap.finalTree.freezeFinalTree(binding);
      },
      recheckCurrentFinalTree: async (binding, snap) => {
        orderTrace.push('recheckCurrentFinalTree');
        if (holdNextRecheck) {
          const gate = holdNextRecheck;
          holdNextRecheck = undefined;
          gate.entered.resolve();
          await gate.release.promise;
        }
        return baseCap.finalTree.recheckCurrentFinalTree(binding, snap);
      },
    },
  };

  const origDeps = (globalThis as Record<string, unknown>)[HOOK_KEY] as () => RealTierDependencies;
  (globalThis as Record<string, unknown>)[HOOK_KEY] = () => ({
    ...origDeps(),
    spawn: wrappedSpawn,
    fetch: wrappedFetch,
    graderCapability: tracedCap,
    removeWorkingCopy: (root: string) => {
      if (failCopyRemove) {
        failCopyRemove = false;
        copyRemoveCalls += 1;
        throw new Error('SIMULATED_COPY_REMOVE_FAILURE');
      }
      rmSync(root, { recursive: true, force: true });
    },
  });

  let cliResult: Awaited<ReturnType<typeof runEvaluateCli>> | undefined;
  const copiesBefore = countConsoleCopies();
  try {
    const started = await sc.captureStderr(() => runEvaluateCli(['serve', '--host', sc.hostFile]));
    cliResult = started.value;
    assert.equal(cliResult.exitCode, 0);
    const { host, port } = JSON.parse(cliResult.output) as { host: string; port: number };
    const client = makeClient(`http://${host}:${port}`, envToken);
    const workspaceVolumes = () =>
      [...sc.spawnSpy.volumes.keys()].filter(name => name === selectedVolumes?.repoVolumeId || name === selectedVolumes?.scratchVolumeId || name.startsWith(`view-${selectedVolumes?.workspaceId}-`));
    const assertRetainedWorkspace = (): void => {
      assert.ok(selectedVolumes);
      assert.ok(sc.spawnSpy.volumes.has(selectedVolumes.repoVolumeId));
      assert.ok(sc.spawnSpy.volumes.has(selectedVolumes.scratchVolumeId));
      assert.equal(retentionFailures.length, 0, 'exact-byte disposition observations must all succeed');
    };

    // 1. Catalog completed: retains volumes at waiting-approval (plan & verify), retains on completed.
    const repoScratchRmBeforeCatDone = repoScratchRmCalls;
    const catDoneStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-done'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'vr-cat-done',
    ).experiment;
    assert.equal(catDoneStart.status, 'waiting-approval');
    assert.equal(workspaceVolumes().length, 3, 'catalog run should retain repo, scratch, and current view volumes at waiting-approval');
    assert.equal(repoScratchRmCalls, repoScratchRmBeforeCatDone);

    const cp0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catDoneStart.id}/approval`), 'vr-cat-p0');
    const cd0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catDoneStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-d0'),
        decision: 'approve',
        expectedVersion: cp0.presentation.requestVersion,
        presentationDigest: cp0.presentation.presentationDigest,
      }),
      'vr-cat-d0',
    );
    const catVerify = await client.issueAndContinue(
      catDoneStart.id,
      { kind: 'resume', expectedTaskVersion: cd0.controlVersion, expectedControlVersion: cd0.controlVersion, label: 'vr-cat-verify' },
      catDoneStart.version,
    );
    assert.equal(catVerify.experiment.status, 'waiting-approval');
    assert.equal(workspaceVolumes().length, 3, 'catalog run should still retain repo, scratch, and current view volumes at verify approval');
    const cp1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catDoneStart.id}/approval`), 'vr-cat-p1');
    const cd1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catDoneStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-d1'),
        decision: 'approve',
        expectedVersion: cp1.presentation.requestVersion,
        presentationDigest: cp1.presentation.presentationDigest,
      }),
      'vr-cat-d1',
    );
    const catCompleted = await client.issueAndContinue(
      catDoneStart.id,
      { kind: 'resume', expectedTaskVersion: cd1.controlVersion, expectedControlVersion: cd1.controlVersion, label: 'vr-cat-deliver' },
      catVerify.experiment.version,
    );
    assert.equal(catCompleted.experiment.status, 'completed');
    assert.equal(catCompleted.experiment.workflowReport?.cases[0]?.grade, 'pass');
    assertRetainedWorkspace();
    assert.equal(repoScratchRmCalls, repoScratchRmBeforeCatDone);

    // 2. Catalog ended-at-clarification: retains at waiting-info, holds release until recheckCurrentFinalTree resolves, then retains volumes + copy.
    mode = 'clarify';
    clarifyAsked = false;
    const catClarStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-clar'), source: { kind: 'catalog', caseIds: ['C02'] } }),
      'vr-cat-clar',
    ).experiment;
    assert.equal(catClarStart.status, 'waiting-info');
    assert.ok(catClarStart.control);
    assert.equal(workspaceVolumes().length, 3, 'catalog run should retain repo, scratch, and current view volumes at waiting-info');
    const rmBeforeCatEnd = volumeRmCalls;
    orderTrace.length = 0;
    const recheckEntered = deferred();
    const releaseRecheck = deferred();
    holdNextRecheck = { entered: recheckEntered, release: releaseRecheck };
    let catClarEndPromise: ReturnType<typeof client.issueAndContinue> | undefined;
    try {
      catClarEndPromise = client.issueAndContinue(
        catClarStart.id,
        { kind: 'end', expectedTaskVersion: catClarStart.control.taskVersion, expectedControlVersion: catClarStart.control.controlVersion, label: 'vr-cat-clar-end' },
        catClarStart.version,
      );
      const recheckRace = await Promise.race([
        recheckEntered.promise.then(() => ({ status: 'entered' as const })),
        catClarEndPromise.then(
          result => ({ status: 'completed' as const, result }),
          error => ({ status: 'rejected' as const, error: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
        ),
      ]);
      if (recheckRace.status !== 'entered') {
        assert.fail(`expected recheckCurrentFinalTree to be entered before End settled, got ${JSON.stringify(recheckRace)}`);
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(volumeRmCalls, rmBeforeCatEnd, 'no workspace volume rm may start while recheckCurrentFinalTree is still held');
      assert.equal(workspaceVolumes().length, 3, 'volumes must remain retained while recheckCurrentFinalTree is open');
      releaseRecheck.resolve();
      const catClarEnd = await catClarEndPromise;
      assert.equal(catClarEnd.experiment.status, 'incomplete');
      assert.equal(catClarEnd.experiment.workflowReport?.cases[0]?.grade, 'pass');
      assert.equal(catClarEnd.experiment.workflowReport?.cases[0]?.gradeReason, 'criteria-satisfied');
      assertRetainedWorkspace();
      assert.equal(volumeRmCalls, rmBeforeCatEnd);
      const recheckIdx = orderTrace.indexOf('recheckCurrentFinalTree');
      const freezeIdx = orderTrace.indexOf('freezeFinalTree');
      const firstRmIdx = orderTrace.indexOf('volumeRm');
      assert.ok(freezeIdx >= 0 && recheckIdx > freezeIdx && firstRmIdx === -1, `expected freeze -> recheck with no volume removal, got ${JSON.stringify(orderTrace)}`);
    } finally {
      releaseRecheck.resolve();
      if (catClarEndPromise) await Promise.allSettled([catClarEndPromise]);
    }
    mode = 'repair';

    // 3. Catalog INCOMPLETE (plan rejected -> AwaitFeedback -> end): retains volumes.
    const catIncStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-inc'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'vr-cat-inc',
    ).experiment;
    const ip0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catIncStart.id}/approval`), 'vr-cat-inc-p0');
    const irej = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catIncStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-inc-rej'),
        decision: 'reject',
        expectedVersion: ip0.presentation.requestVersion,
        presentationDigest: ip0.presentation.presentationDigest,
      }),
      'vr-cat-inc-rej',
    );
    const ifb = await client.issueAndContinue(
      catIncStart.id,
      { kind: 'resume', expectedTaskVersion: irej.controlVersion, expectedControlVersion: irej.controlVersion, label: 'vr-cat-inc-fb' },
      catIncStart.version,
    );
    assert.ok(ifb.experiment.control);
    const catIncEnd = await client.issueAndContinue(
      catIncStart.id,
      {
        kind: 'end',
        expectedTaskVersion: ifb.experiment.control.taskVersion,
        expectedControlVersion: ifb.experiment.control.controlVersion,
        decisionRef: ip0.binding.decisionId,
        label: 'vr-cat-inc-end',
      },
      ifb.experiment.version,
    );
    assert.equal(catIncEnd.experiment.status, 'incomplete');
    assertRetainedWorkspace();

    // 4. Catalog provider-failure run (after bind, fetch throws -> transport returns uncertain): retains volumes & copy.
    const catProviderFailStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-prov-fail'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'vr-cat-prov-fail',
    ).experiment;
    const tp0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catProviderFailStart.id}/approval`), 'vr-cat-prov-fail-p0');
    const td0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catProviderFailStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-prov-fail-d0'),
        decision: 'approve',
        expectedVersion: tp0.presentation.requestVersion,
        presentationDigest: tp0.presentation.presentationDigest,
      }),
      'vr-cat-prov-fail-d0',
    );
    throwOnFetch = true;
    const catProviderFailed = await client.issueAndContinue(
      catProviderFailStart.id,
      { kind: 'resume', expectedTaskVersion: td0.controlVersion, expectedControlVersion: td0.controlVersion, label: 'vr-cat-prov-fail-cont' },
      catProviderFailStart.version,
    );
    throwOnFetch = false;
    assert.equal(catProviderFailed.experiment.status, 'incomplete');
    assertRetainedWorkspace();

    // 4b. Catalog thrown run (statePort.transition throws inside graph execution): records thrown outcome and retains volumes.
    const catExcStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-exc'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'vr-cat-exc',
    ).experiment;
    assert.equal(workspaceVolumes().length, 3, 'catalog run should retain repo, scratch, and current view volumes at waiting-approval before thrown continue');
    const ep0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catExcStart.id}/approval`), 'vr-cat-exc-p0');
    const ed0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catExcStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-exc-d0'),
        decision: 'approve',
        expectedVersion: ep0.presentation.requestVersion,
        presentationDigest: ep0.presentation.presentationDigest,
      }),
      'vr-cat-exc-d0',
    );
    stateTransitionThrew = false;
    throwOnStateTransition = true;
    const catExc = await client.issueAndContinue(
      catExcStart.id,
      { kind: 'resume', expectedTaskVersion: ed0.controlVersion, expectedControlVersion: ed0.controlVersion, label: 'vr-cat-exc-cont' },
      catExcStart.version,
    );
    throwOnStateTransition = false;
    assert.equal(stateTransitionThrew, true, 'statePort.transition must have thrown inside graph execution');
    assert.equal(catExc.experiment.status, 'incomplete');
    assert.equal(catExc.experiment.workflowReport?.cases[0]?.workflowOutcome, 'INCOMPLETE');
    assert.match(catExc.experiment.workflowReport?.cases[0]?.diagnostic ?? '', /unconfirmed-owner-transition/u);
    assert.equal(
      catExc.experiment.workflowReport?.cases[0]?.limitations.some(item => item.startsWith('Thrown error class: ')),
      true,
      `expected thrown error limitation, got ${JSON.stringify(catExc.experiment.workflowReport?.cases[0]?.limitations)}`,
    );
    assertRetainedWorkspace();

    // 5. Custom completed: retains while waiting-approval, retains on completed.
    const customBug = {
      goal: 'Custom volume release test',
      observedBehavior: 'ZeroDivisionError on zero divisor',
      expectedBehavior: 'Raise CalculationError',
      reproduction: 'pytest -q tests/test_calculator.py',
      acceptanceCriteria: ['Raises CalculationError'],
    };
    const custDoneStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('vr-cust-done'),
        source: { kind: 'bug', repositoryId: `repo-${sc.tag}-C01`, checkSetId: 'checks-configured', bugInput: customBug },
      }),
      'vr-cust-done',
    ).experiment;
    assert.equal(custDoneStart.status, 'waiting-approval');
    assert.equal(workspaceVolumes().length, 3, 'custom run should retain repo, scratch, and current view volumes at waiting-approval');
    const kup0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${custDoneStart.id}/approval`), 'vr-cust-p0');
    const kud0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${custDoneStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cust-d0'),
        decision: 'approve',
        expectedVersion: kup0.presentation.requestVersion,
        presentationDigest: kup0.presentation.presentationDigest,
      }),
      'vr-cust-d0',
    );
    const custVerify = await client.issueAndContinue(
      custDoneStart.id,
      { kind: 'resume', expectedTaskVersion: kud0.controlVersion, expectedControlVersion: kud0.controlVersion, label: 'vr-cust-verify' },
      custDoneStart.version,
    );
    const kup1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${custDoneStart.id}/approval`), 'vr-cust-p1');
    const kud1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${custDoneStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cust-d1'),
        decision: 'approve',
        expectedVersion: kup1.presentation.requestVersion,
        presentationDigest: kup1.presentation.presentationDigest,
      }),
      'vr-cust-d1',
    );
    const custCompleted = await client.issueAndContinue(
      custDoneStart.id,
      { kind: 'resume', expectedTaskVersion: kud1.controlVersion, expectedControlVersion: kud1.controlVersion, label: 'vr-cust-deliver' },
      custVerify.experiment.version,
    );
    assert.equal(custCompleted.experiment.status, 'completed');
    assertRetainedWorkspace();

    // 6. Custom ended-at-clarification: retains at waiting-info, retains on end.
    mode = 'clarify';
    clarifyAsked = false;
    const custClarStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('vr-cust-clar'),
        source: { kind: 'bug', repositoryId: `repo-${sc.tag}-C01`, checkSetId: 'checks-configured', bugInput: customBug },
      }),
      'vr-cust-clar',
    ).experiment;
    assert.equal(custClarStart.status, 'waiting-info');
    assert.ok(custClarStart.control);
    assert.equal(workspaceVolumes().length, 3, 'custom run should retain repo, scratch, and current view volumes at waiting-info');
    const custClarEnd = await client.issueAndContinue(
      custClarStart.id,
      { kind: 'end', expectedTaskVersion: custClarStart.control.taskVersion, expectedControlVersion: custClarStart.control.controlVersion, label: 'vr-cust-clar-end' },
      custClarStart.version,
    );
    assert.equal(custClarEnd.experiment.status, 'incomplete');
    assertRetainedWorkspace();
    mode = 'repair';

    // 7. Custom INCOMPLETE (reject -> end) and failed release retry on next bind!
    const custIncStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('vr-cust-inc'),
        source: { kind: 'bug', repositoryId: `repo-${sc.tag}-C01`, checkSetId: 'checks-configured', bugInput: customBug },
      }),
      'vr-cust-inc',
    ).experiment;
    const cip0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${custIncStart.id}/approval`), 'vr-cust-inc-p0');
    const cirej = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${custIncStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cust-inc-rej'),
        decision: 'reject',
        expectedVersion: cip0.presentation.requestVersion,
        presentationDigest: cip0.presentation.presentationDigest,
      }),
      'vr-cust-inc-rej',
    );
    const cifb = await client.issueAndContinue(
      custIncStart.id,
      { kind: 'resume', expectedTaskVersion: cirej.controlVersion, expectedControlVersion: cirej.controlVersion, label: 'vr-cust-inc-fb' },
      custIncStart.version,
    );
    assert.ok(cifb.experiment.control);
    // Simulate transient volume rm failure during this terminal end; outcome stays INCOMPLETE and volume stays for retry.
    failNextDisposition = true;
    const custIncEnd = await client.issueAndContinue(
      custIncStart.id,
      {
        kind: 'end',
        expectedTaskVersion: cifb.experiment.control.taskVersion,
        expectedControlVersion: cifb.experiment.control.controlVersion,
        decisionRef: cip0.binding.decisionId,
        label: 'vr-cust-inc-end',
      },
      cifb.experiment.version,
    );
    assert.equal(custIncEnd.experiment.status, 'incomplete');
    assertRetainedWorkspace();

    // 8. Custom provider-failure run (starting a new bind first retries the failed release from #7!).
    throwOnFetch = true;
    const custProviderFailed = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('vr-cust-prov-fail'),
        source: { kind: 'bug', repositoryId: `repo-${sc.tag}-C01`, checkSetId: 'checks-configured', bugInput: customBug },
      }),
      'vr-cust-prov-fail',
    ).experiment;
    throwOnFetch = false;
    assert.equal(custProviderFailed.status, 'incomplete');
    assertRetainedWorkspace();

    // 8b. Custom thrown run (statePort.transition throws inside graph execution): ends incomplete and retains volumes.
    stateTransitionThrew = false;
    throwOnStateTransition = true;
    const custExc = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', {
        profileId: sc.profileId,
        idempotencyKey: client.nextKey('vr-cust-exc'),
        source: { kind: 'bug', repositoryId: `repo-${sc.tag}-C01`, checkSetId: 'checks-configured', bugInput: customBug },
      }),
      'vr-cust-exc',
    ).experiment;
    throwOnStateTransition = false;
    assert.equal(stateTransitionThrew, true, 'statePort.transition must have thrown inside custom graph execution');
    assert.equal(custExc.status, 'incomplete');
    assert.equal(custExc.workflowReport, null);
    assertRetainedWorkspace();

    // Also test retry on a completed catalog run whose release fails once: outcome & grade stay pass, next bind sweeps it.
    const catRetryStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-retry'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'vr-cat-retry',
    ).experiment;
    const rp0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catRetryStart.id}/approval`), 'vr-cat-retry-p0');
    const rd0 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catRetryStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-retry-d0'),
        decision: 'approve',
        expectedVersion: rp0.presentation.requestVersion,
        presentationDigest: rp0.presentation.presentationDigest,
      }),
      'vr-cat-retry-d0',
    );
    const rVerify = await client.issueAndContinue(
      catRetryStart.id,
      { kind: 'resume', expectedTaskVersion: rd0.controlVersion, expectedControlVersion: rd0.controlVersion, label: 'vr-cat-retry-verify' },
      catRetryStart.version,
    );
    assert.equal(rVerify.experiment.status, 'waiting-approval');
    const rp1 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${catRetryStart.id}/approval`), 'vr-cat-retry-p1');
    const rd1 = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${catRetryStart.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-retry-d1'),
        decision: 'approve',
        expectedVersion: rp1.presentation.requestVersion,
        presentationDigest: rp1.presentation.presentationDigest,
      }),
      'vr-cat-retry-d1',
    );
    failNextDisposition = true;
    const catRetryDone = await client.issueAndContinue(
      catRetryStart.id,
      { kind: 'resume', expectedTaskVersion: rd1.controlVersion, expectedControlVersion: rd1.controlVersion, label: 'vr-cat-retry-deliver' },
      rVerify.experiment.version,
    );
    assert.equal(catRetryDone.experiment.status, 'completed');
    assert.equal(catRetryDone.experiment.workflowReport?.cases[0]?.grade, 'pass', 'failed volume release must never change run outcome or grade');
    const leftoverVolumes = workspaceVolumes();
    assert.equal(leftoverVolumes.length, 3, 'failed disposition preserves every original and current view');

    // Starting next run retries the failed disposition without removing retained volumes before binding the new case's 3 volumes.
    const nextAfterRetry = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-after-retry'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'vr-cat-after-retry',
    ).experiment;
    assert.equal(nextAfterRetry.status, 'waiting-approval');
    assert.equal(workspaceVolumes().length, 3, 'sweep must have retired prior leftover volume leaving only the new waiting run volumes');
    assert.equal(
      leftoverVolumes.every(volName => sc.spawnSpy.volumes.has(volName)),
      true,
      'prior retained resources survive the next bind',
    );
    assertConsoleCopiesRetained(copiesBefore);

    const nrp = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${nextAfterRetry.id}/approval`), 'vr-cat-after-p0');
    const nrd = client.unwrap<DecisionReplyShape>(
      await client.post(`/api/experiments/${nextAfterRetry.id}/decision`, {
        idempotencyKey: client.nextKey('vr-cat-after-rej'),
        decision: 'reject',
        expectedVersion: nrp.presentation.requestVersion,
        presentationDigest: nrp.presentation.presentationDigest,
      }),
      'vr-cat-after-rej',
    );
    const nrfb = await client.issueAndContinue(
      nextAfterRetry.id,
      { kind: 'resume', expectedTaskVersion: nrd.controlVersion, expectedControlVersion: nrd.controlVersion, label: 'vr-cat-after-fb' },
      nextAfterRetry.version,
    );
    assert.ok(nrfb.experiment.control);
    // Transient volume inspect failure (daemon error) must reject release so leftover volume is retried on next bind.
    failNextDisposition = true;
    const nrend = await client.issueAndContinue(
      nextAfterRetry.id,
      {
        kind: 'end',
        expectedTaskVersion: nrfb.experiment.control.taskVersion,
        expectedControlVersion: nrfb.experiment.control.controlVersion,
        decisionRef: nrp.binding.decisionId,
        label: 'vr-cat-after-end',
      },
      nrfb.experiment.version,
    );
    assert.equal(nrend.experiment.status, 'incomplete');
    const inspectLeftover = workspaceVolumes();
    assert.equal(inspectLeftover.length, 3, 'failed disposition preserves complete workspace evidence');

    // Copy-removal failure still retains workspace volumes on terminal end (and starting this bind sweeps inspectLeftover).
    const copiesBeforeLock = countConsoleCopies();
    const lockStart = client.unwrap<{ experiment: ExperimentViewShape }>(
      await client.post('/api/experiments', { profileId: sc.profileId, idempotencyKey: client.nextKey('vr-cat-copy-fail'), source: { kind: 'catalog', caseIds: ['C01'] } }),
      'vr-cat-copy-fail',
    ).experiment;
    assert.equal(
      inspectLeftover.every(volName => sc.spawnSpy.volumes.has(volName)),
      true,
      'retry must preserve prior resource identities',
    );
    const lockCopyDirs = [...countConsoleCopies()].filter(dir => !copiesBeforeLock.has(dir));
    assert.equal(lockCopyDirs.length, 1);
    const lockCopyDir = lockCopyDirs[0];
    assert.ok(lockCopyDir);
    const lockCopyPath = join(tmpdir(), lockCopyDir);
    try {
      const lp0 = client.unwrap<ApprovalPresentationShape>(await client.get(`/api/experiments/${lockStart.id}/approval`), 'vr-cat-copy-fail-p0');
      const ld0 = client.unwrap<DecisionReplyShape>(
        await client.post(`/api/experiments/${lockStart.id}/decision`, {
          idempotencyKey: client.nextKey('vr-cat-copy-fail-rej'),
          decision: 'reject',
          expectedVersion: lp0.presentation.requestVersion,
          presentationDigest: lp0.presentation.presentationDigest,
        }),
        'vr-cat-copy-fail-rej',
      );
      const lfb = await client.issueAndContinue(
        lockStart.id,
        { kind: 'resume', expectedTaskVersion: ld0.controlVersion, expectedControlVersion: ld0.controlVersion, label: 'vr-cat-copy-fail-fb' },
        lockStart.version,
      );
      assert.ok(lfb.experiment.control);
      failCopyRemove = true;
      const lend = await client.issueAndContinue(
        lockStart.id,
        {
          kind: 'end',
          expectedTaskVersion: lfb.experiment.control.taskVersion,
          expectedControlVersion: lfb.experiment.control.controlVersion,
          decisionRef: lp0.binding.decisionId,
          label: 'vr-cat-copy-fail-end',
        },
        lfb.experiment.version,
      );
      assert.equal(lend.experiment.status, 'incomplete');
      assert.equal(copyRemoveCalls, 0, 'retention must never invoke working-copy removal');
      assert.equal(existsSync(lockCopyPath), true, 'failed copy removal leaves working copy until test cleanup');
      assertRetainedWorkspace();
    } finally {
      failCopyRemove = false;
      rmSync(lockCopyPath, { recursive: true, force: true });
    }

    assertConsoleCopiesRetained(copiesBefore);
    assert.equal(dispositionFailures, 3);
    assert.ok(observedDispositions >= 10);
    assert.deepEqual(retentionFailures, []);
    assert.equal(repoScratchRmCalls, 0, 'retention never removes anchored originals');
  } finally {
    await cliResult?.close?.();
    sc.cleanup();
    t.mock.timers.reset();
  }
});

test('real-tier console releases only via onTerminal and never inside grade or recheck wrappers during grading', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  const sc = await setupServeScenario({ tag: 'no-early-rel', mode: 'clarify' });
  const copiesBefore = countConsoleCopies();
  try {
    const built = createHostAssembly(sc.deps);
    if (!('assembly' in built)) assert.fail(`expected assembly, got ${built.reasonCode}`);
    const identity = {
      profileId: sc.digests.profileId,
      profileDigest: sc.digests.profileDigest,
      configDigest: sc.digests.configDigest,
      pricingDigest: sc.digests.pricingDigest,
    };
    const configuration = {
      identity,
      profileDigest: sc.digests.profileDigest,
      configDigest: sc.digests.configDigest,
      pricingDigest: sc.digests.pricingDigest,
      requestedModel: sc.digests.requestedModel,
      adapterVersions: sc.digests.adapterVersions,
    };
    const pins = {
      contractVersion: REAL_TIER_DELIVERY_CONTRACT,
      revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, REV])),
    };
    const readiness = prepareUC03Host({ ...built.host, pins, identity });
    if (readiness.status !== 'ready') assert.fail(`expected ready host, got ${readiness.status}`);
    const consoleAsm = built.console({ readiness, configuration });
    const c02Route = consoleAsm.routesFor(readiness, consoleAsm.catalog).get('C02');
    assert.ok(c02Route?.entry && c02Route.bindCase);
    const source = { kind: 'catalog' as const, status: 'bound' as const, bindings: [c02Route.entry] };
    const experimentId = 'exp-no-early-release';
    const task = await c02Route.resolveTask({ experimentId, source, priorState: null, answers: [] });
    const bound = await c02Route.bindCase({ experimentId, source, task, priorState: null, answers: [] });
    assert.equal(bound.ok, true);
    if (!bound.ok) assert.fail('expected bound case');
    const state = await bound.ports.statePort.loadTask(bound.task.taskId);
    assert.ok(state && bound.workflowEvidence);

    const workspaceVolumes = () => [...sc.spawnSpy.volumes.keys()].filter(name => name.startsWith('vol-repo-') || name.startsWith('vol-scratch-') || name.startsWith('view-'));
    assert.equal(workspaceVolumes().length, 2, 'bound task starts with repo and scratch volumes');

    // Simulate clarification-end accepted before reportUC03GraphResult grades and rechecks.
    c02Route.onClarificationEndAccepted?.(experimentId);
    const treeBinding = {
      taskId: bound.task.taskId,
      runId: state.runId,
      workspaceId: state.workspaceId,
      repositoryId: bound.task.repositoryId,
      initialRevisionDigest: bound.task.initialRevisionDigest,
      finalRevisionDigest: bound.task.initialRevisionDigest,
    };
    const frozen = (await bound.workflowEvidence.finalTree.freezeFinalTree(treeBinding)) as { readonly snapshotId: string } | undefined;
    assert.ok(frozen);
    await bound.workflowEvidence.grader.grade('C02', {});
    assert.equal(workspaceVolumes().length, 2, 'grader.grade must never release workspace volumes before onTerminal');
    assert.equal([...countConsoleCopies()].filter(dir => !copiesBefore.has(dir)).length, 1, 'grader.grade must never delete working copy before onTerminal');

    await bound.workflowEvidence.finalTree.recheckCurrentFinalTree(treeBinding, {
      snapshotId: frozen.snapshotId,
      digest: bound.task.initialRevisionDigest,
    });
    assert.equal(workspaceVolumes().length, 2, 'recheckCurrentFinalTree must never release workspace volumes before onTerminal');
    assert.equal([...countConsoleCopies()].filter(dir => !copiesBefore.has(dir)).length, 1, 'recheckCurrentFinalTree must never delete working copy before onTerminal');

    const retainedVolumes = [...sc.spawnSpy.volumes].map(([id, files]) => [id, [...files].map(([path, bytes]) => [path, bytes.toString('hex')])]);
    await c02Route.onTerminal?.(experimentId);
    assert.deepEqual(
      [...sc.spawnSpy.volumes].map(([id, files]) => [id, [...files].map(([path, bytes]) => [path, bytes.toString('hex')])]),
      retainedVolumes,
      'onTerminal preserves exact volume bytes after grading',
    );
    assertConsoleCopiesRetained(copiesBefore);
  } finally {
    sc.cleanup();
    t.mock.timers.reset();
  }
});
