/**
 * G-PROFILE operator real-tier profile (T047, `uc03-real-tier-profile/1`).
 *
 * `loadRealTierProfile(env)` reads the file named by `UC03_REAL_TIER_PROFILE`, validates it against the
 * real-tier contract §(d), resolves exactly one endpoint (profile, `ANTHROPIC_BASE_URL`, or the pinned
 * default) and one model (profile or `ANTHROPIC_MODEL`). Exact Groq/Gemini pins use a profile model and their own key.
 * It never reads the process environment itself or touches the network.
 *
 * Privacy: the profile lives outside every checkout, and the returned value serializes to `endpointDigest`
 * and the scheme only. The normalized `href` and the credential are non-enumerable, so JSON, a digest input
 * or an error never carries the URL, the host or the key bytes.
 *
 * `endpointDigest` is HMAC-SHA256 under the operator's `provider.endpointDigestKey`, because a private
 * host:port would be brute-forceable from an unsalted digest. Only the public default endpoint skips the
 * key and keeps the plain SHA-256.
 */
import { isHostCredential } from '../foundation/deepseek-transport.ts';
import { GROQ_ENDPOINT } from '../foundation/groq.ts';
import { GEMINI_ENDPOINT } from '../foundation/gemini.ts';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isModelId } from '../contracts/approvals/v01/validation.ts';
import { validateWorkspaceLifecycleHostConfig, type WorkspaceLifecycleHostConfig } from '../foundation/docker-workspace-host.ts';
import { sha256Text, type Validation } from '../uc01/contracts.ts';
import { collect, deny, IMAGE_DIGEST, keysOf, limitsOf, positiveInteger, pricingOf, text } from './evaluation-profile-primitives.ts';
import type { EvaluationLimits, EvaluationPricing } from './evaluation-profile-types.ts';

/** The pinned default when neither the profile nor the environment supplies an endpoint. */
export const DEFAULT_REAL_TIER_ENDPOINT = 'https://api.deepseek.com/anthropic/v1/messages';
export const PROFILE_SCHEMA = 'uc03-real-tier-profile/1';

const PINNED_BASE = /^[a-z0-9][a-z0-9._:/-]*@sha256:[a-f0-9]{64}$/u;
const DIGEST_KEY = /^[a-f0-9]{64}$/u;
const DEFAULT_HREF = new URL(DEFAULT_REAL_TIER_ENDPOINT).href;
const PROFILE_KEYS = ['schema', 'campaignId', 'stateRoot', 'provider', 'pricing', 'runLimits', 'limits', 'image', 'privacy', 'catalog', 'artifacts', 'approvalPolicy', 'workspaceLifecycle'] as const;
const PROVIDER_KEYS = ['endpoint', 'allowInsecureHttp', 'model', 'mode', 'timeoutMs', 'endpointDigestKey'] as const;
const RUN_LIMIT_KEYS = ['perRunInputTokens', 'perRunOutputTokens'] as const;
const IMAGE_KEYS = ['label', 'imageId', 'base', 'platform', 'user'] as const;
const ARTIFACT_KEYS = ['retainRoot', 'retainRawStreams'] as const;
const PRIVACY_KEYS = ['additionalPrivateEndpoints'] as const;
const MAX_PRIVATE_ENDPOINTS = 8;

/** In-memory endpoint identity: the `href` is never enumerable, so it cannot be serialized or digested. */
export type ResolvedEndpoint = Readonly<{
  readonly href: string;
  readonly scheme: 'https' | 'http';
  readonly endpointDigest: string;
  readonly insecureHttpAcknowledged: boolean;
  readonly model: string;
}>;

export type RealTierRunLimits = Readonly<{ perRunInputTokens: number; perRunOutputTokens: number }>;

export type RealTierImage = Readonly<{ label: string; imageId: string; base: string; platform: string; user: string }>;

export type RealTierProfile = Readonly<{
  schema: typeof PROFILE_SCHEMA;
  campaignId: string;
  stateRoot: string;
  endpoint: ResolvedEndpoint;
  /** `insecure-http-acknowledged` while an acknowledged cleartext hop is in force. */
  transport: 'https' | 'insecure-http-acknowledged';
  pricing: EvaluationPricing;
  runLimits: RealTierRunLimits;
  limits: EvaluationLimits;
  image: RealTierImage;
  catalog: Readonly<{ path: string }>;
  artifacts: Readonly<{ retainRoot: string; retainRawStreams: false }>;
  approvalPolicy: Readonly<{ profileVersion: string }>;
  /**
   * Optional pinned workspace-lifecycle host inputs (endpoint, daemon identity, namespace, selected store,
   * provisioning reference). Present only when configured, so legacy profile digests are unchanged. These
   * are inputs, not trust: they never establish exclusive namespace control or daemon lifetime.
   */
  workspaceLifecycle?: WorkspaceLifecycleHostConfig;
  /** sha256 over the serializable fields, so it changes with any pinned identity and never with the key. */
  profileDigest: string;
  /** Non-enumerable credential handle; the only place the key bytes live. */
  readonly credential: string;
  /** Non-enumerable HMAC key for `endpointDigest`; empty when the public default endpoint needs none. */
  readonly endpointDigestKey: string;
  /**
   * Non-enumerable remote private endpoints hidden behind a loopback tunnel, for the leak scanner (T057).
   * Empty when the profile lists none; never serialized, digested or logged.
   */
  readonly privacy: Readonly<{ additionalPrivateEndpoints: readonly string[] }>;
}>;

/** A profile or environment value: absent or blank values are absent. */
export type RealTierEnvironment = Readonly<Record<string, string | undefined>>;

export type RealTierProfileOptions = Readonly<{ repositoryRoot?: string }>;

function defined(env: RealTierEnvironment, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function absolutePath(value: unknown, path: string): string {
  const candidate = text(value, path, 1024);
  return isAbsolute(candidate) ? resolve(candidate) : deny('INVALID_PATH', path);
}

/** The real path; a leaf that does not exist yet keeps its name after its deepest existing ancestor. */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
}

/** Resolves both sides to real paths and reports whether the target lands inside the checkout. */
function insideRepository(root: string, target: string): boolean {
  const from = relative(realPath(resolve(root)).toLowerCase(), realPath(target).toLowerCase());
  // Only the parent segment `..` leaves the root; `..private` is an ordinary name inside it.
  return from === '' || (from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from));
}

function refuseInside(root: string, target: string, reasonCode: string): string {
  if (insideRepository(root, target)) deny(reasonCode, '$');
  return target;
}

const normalizeUrl = (raw: string): string => (URL.canParse(raw) ? new URL(raw).href : raw.trim());

/** One `<base>/messages` URL from the environment, with any trailing slash collapsed. */
function endpointFromBase(base: string): string {
  return `${base.replace(/\/+$/u, '')}/messages`;
}

/** An absolute `http:`/`https:` URL with a host and no credentials, query or fragment. */
function absoluteHttpUrl(raw: string): URL | undefined {
  if (!URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  const shape = (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '' && url.search === '' && url.hash === '' && url.hostname !== '';
  return shape ? url : undefined;
}

function endpointOf(raw: string, allowInsecureHttp: boolean | undefined, model: string, digestKey: string | undefined): ResolvedEndpoint {
  const url = absoluteHttpUrl(raw);
  if (url === undefined || (raw !== GROQ_ENDPOINT && raw !== GEMINI_ENDPOINT && !url.pathname.endsWith('/messages'))) deny('endpoint-invalid', '$');
  const scheme = url.protocol === 'https:' ? 'https' : 'http';
  const acknowledged = scheme === 'http' && allowInsecureHttp === true;
  if (scheme === 'http' && !acknowledged) deny('insecure-endpoint-unacknowledged', '$');
  const href = url.href;
  // A private host:port is brute-forceable from a published digest, so only the public default may go unkeyed.
  if (digestKey === undefined && href !== DEFAULT_HREF) deny('endpoint-digest-key-missing', '$.provider.endpointDigestKey');
  const endpointDigest = digestKey === undefined ? sha256Text(href) : createHmac('sha256', digestKey).update(href, 'utf8').digest('hex');
  const endpoint = { endpointDigest, scheme, insecureHttpAcknowledged: acknowledged, model };
  // The URL is a host-only memory value: non-enumerable, so it never reaches JSON, a digest or a log.
  return Object.freeze(Object.defineProperty(endpoint, 'href', { value: href, enumerable: false })) as ResolvedEndpoint;
}

/** The operator's HMAC key: a 64-character lowercase hex string, absent only where the public default allows it. */
function digestKeyOf(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !DIGEST_KEY.test(value)) deny('endpoint-digest-key-missing', '$.provider.endpointDigestKey');
  // Obviously weak keys stay guessable, so a retained digest would confirm endpoint guesses. A period ≤ 8
  // string holds at most 8 distinct characters, so the first rule also refuses every repeating pattern.
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  if (counts.size < 10 || Math.max(...counts.values()) > 16) deny('endpoint-digest-key-weak', '$.provider.endpointDigestKey');
  return value;
}

function imageOf(value: unknown): RealTierImage {
  const record = keysOf(value, IMAGE_KEYS, '$.image');
  const imageId = record.imageId;
  if (typeof imageId !== 'string' || !IMAGE_DIGEST.test(imageId)) deny('unpinned-image', '$.image.imageId');
  const base = text(record.base, '$.image.base', 512);
  if (!PINNED_BASE.test(base)) deny('unpinned-image', '$.image.base');
  return Object.freeze({
    label: text(record.label, '$.image.label', 256),
    imageId,
    base,
    platform: text(record.platform, '$.image.platform', 128),
    user: text(record.user, '$.image.user', 128),
  });
}

/** Absent stays absent (legacy identity); present must be exact and name this profile's selected store. */
function workspaceLifecycleOf(value: unknown, stateRoot: string): WorkspaceLifecycleHostConfig | undefined {
  if (value === undefined) return undefined;
  const config = validateWorkspaceLifecycleHostConfig(value) ?? deny('workspace-lifecycle-invalid', '$.workspaceLifecycle');
  if (resolve(config.selectedStore) !== join(stateRoot, 'store')) deny('workspace-lifecycle-store-mismatch', '$.workspaceLifecycle.selectedStore');
  return config;
}

function runLimitsOf(value: unknown): RealTierRunLimits {
  const record = keysOf(value, RUN_LIMIT_KEYS, '$.runLimits');
  return Object.freeze({
    perRunInputTokens: positiveInteger(record.perRunInputTokens, '$.runLimits.perRunInputTokens', 'run-limits-invalid'),
    perRunOutputTokens: positiveInteger(record.perRunOutputTokens, '$.runLimits.perRunOutputTokens', 'run-limits-invalid'),
  });
}

/**
 * The remote private endpoints behind a loopback tunnel, for the leak scanner's needles (T057).
 * The path is free-form (a base URL is as useful as a `/messages` one), and `http:` is allowed
 * without the endpoint acknowledgement: the remote hop stays inside the operator's tunnel.
 */
function privateEndpointsOf(value: unknown): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  const listed = keysOf(value, PRIVACY_KEYS, '$.privacy').additionalPrivateEndpoints;
  if (!Array.isArray(listed) || listed.length > MAX_PRIVATE_ENDPOINTS) deny('private-endpoints-invalid', '$.privacy.additionalPrivateEndpoints');
  return Object.freeze(
    listed.map((entry, index) => {
      const path = `$.privacy.additionalPrivateEndpoints[${index}]`;
      if (typeof entry !== 'string' || !entry.trim() || Buffer.byteLength(entry) > 2048) deny('private-endpoints-invalid', path);
      const url = absoluteHttpUrl(entry);
      return url === undefined ? deny('private-endpoints-invalid', path) : url.href;
    }),
  );
}

const freeProfiles = new WeakSet<object>();

/** Preserve the operator confirmation only on the frozen instance that passed profile loading. */
export function confirmedFreeProfile(profile: unknown): boolean {
  return typeof profile === 'object' && profile !== null && freeProfiles.has(profile);
}

function checkProfile(raw: unknown, root: string, env: RealTierEnvironment): RealTierProfile {
  const record = keysOf(raw, PROFILE_KEYS, '$');
  if (record.schema !== PROFILE_SCHEMA) deny('INVALID_SCHEMA', '$.schema');

  const provider = keysOf(record.provider, PROVIDER_KEYS, '$.provider');
  const allowInsecureHttp = provider.allowInsecureHttp;
  if (allowInsecureHttp !== undefined && typeof allowInsecureHttp !== 'boolean') deny('INVALID_INPUT', '$.provider.allowInsecureHttp');
  if (provider.mode !== 'nonstreaming') deny('INVALID_MODE', '$.provider.mode');
  positiveInteger(provider.timeoutMs, '$.provider.timeoutMs', 'INVALID_LIMIT');

  const profileEndpoint = provider.endpoint === undefined ? undefined : text(provider.endpoint, '$.provider.endpoint', 2048);
  const groq = profileEndpoint === GROQ_ENDPOINT;
  const gemini = profileEndpoint === GEMINI_ENDPOINT;
  const credential = gemini ? (env.GEMINI_API_KEY?.trim() ? env.GEMINI_API_KEY : env.GOOGLE_API_KEY) : groq ? env.GROQ_API_KEY : env.ANTHROPIC_API_KEY;
  if (!credential?.trim()) deny('credential-missing', '$');
  if (!isHostCredential(credential)) deny('credential-invalid', '$');
  const baseEndpoint = groq || gemini ? undefined : defined(env, 'ANTHROPIC_BASE_URL');
  const environmentEndpoint = baseEndpoint === undefined ? undefined : endpointFromBase(baseEndpoint);
  if (profileEndpoint !== undefined && environmentEndpoint !== undefined && normalizeUrl(profileEndpoint) !== normalizeUrl(environmentEndpoint)) {
    deny('endpoint-ambiguous', '$.provider.endpoint');
  }

  const profileModel = provider.model;
  if (profileModel !== undefined && !isModelId(profileModel)) deny('model-invalid', '$.provider.model');
  const environmentModel = groq || gemini ? undefined : defined(env, 'ANTHROPIC_MODEL');
  if (profileModel !== undefined && environmentModel !== undefined && profileModel !== environmentModel) deny('model-ambiguous', '$.provider.model');
  const model = profileModel ?? environmentModel;
  if (model === undefined) deny('model-missing', '$.provider.model');
  if (!isModelId(model)) deny('model-invalid', '$.provider.model');

  const digestKey = digestKeyOf(provider.endpointDigestKey);
  const endpoint = endpointOf(profileEndpoint ?? environmentEndpoint ?? DEFAULT_REAL_TIER_ENDPOINT, allowInsecureHttp, model, digestKey);

  const stateRoot = refuseInside(root, absolutePath(record.stateRoot, '$.stateRoot'), 'state-root-inside-repository');
  const artifactsRecord = keysOf(record.artifacts, ARTIFACT_KEYS, '$.artifacts');
  if (artifactsRecord.retainRawStreams !== false) deny('raw-streams-retained', '$.artifacts.retainRawStreams');
  const retainRoot = refuseInside(root, absolutePath(artifactsRecord.retainRoot, '$.artifacts.retainRoot'), 'artifacts-inside-repository');
  // The catalog and its fixtures are deliberately repository-local; only profile/state/artifact paths stay outside.
  const catalog = Object.freeze({ path: absolutePath(keysOf(record.catalog, ['path'], '$.catalog').path, '$.catalog.path') });
  const approvalPolicy = Object.freeze({ profileVersion: text(keysOf(record.approvalPolicy, ['profileVersion'], '$.approvalPolicy').profileVersion, '$.approvalPolicy.profileVersion', 128) });

  const lifecycle = workspaceLifecycleOf(record.workspaceLifecycle, stateRoot);
  const fields = {
    schema: PROFILE_SCHEMA,
    campaignId: text(record.campaignId, '$.campaignId', 256),
    stateRoot,
    endpoint,
    transport: endpoint.scheme === 'http' ? ('insecure-http-acknowledged' as const) : ('https' as const),
    pricing: pricingOf(record.pricing, '$.pricing', groq && env['UC03_GROQ_FREE_ONLY_CONFIRMED'] === 'yes'),
    runLimits: runLimitsOf(record.runLimits),
    limits: limitsOf(record.limits, '$.limits'),
    image: imageOf(record.image),
    catalog,
    artifacts: Object.freeze({ retainRoot, retainRawStreams: false }),
    approvalPolicy,
    ...(lifecycle === undefined ? {} : { workspaceLifecycle: lifecycle }),
  };
  const profile = Object.defineProperty({ profileDigest: sha256Text(JSON.stringify(fields)), ...fields }, 'credential', { value: credential, enumerable: false });
  const keyed = Object.defineProperty(profile, 'endpointDigestKey', { value: digestKey ?? '', enumerable: false });
  if (lifecycle !== undefined) Object.defineProperty(keyed, 'workspaceLifecycle', { value: lifecycle, enumerable: false });
  // The private endpoints are host-bearing like `href`: non-enumerable, so they stay out of JSON and the digest.
  const privacy = Object.freeze({ additionalPrivateEndpoints: privateEndpointsOf(record.privacy) });
  const frozen = Object.freeze(Object.defineProperty(keyed, 'privacy', { value: privacy, enumerable: false })) as RealTierProfile;
  if (groq && env['UC03_GROQ_FREE_ONLY_CONFIRMED'] === 'yes' && frozen.pricing.inputRate === 0) freeProfiles.add(frozen);
  return frozen;
}

/**
 * Validates and freezes the operator profile named by `env.UC03_REAL_TIER_PROFILE`, which must resolve
 * outside `repositoryRoot` (default: the process working directory). Refusals carry a bounded reason code
 * and path; no file content, endpoint URL or credential value is ever returned or thrown.
 */
export function loadRealTierProfile(env: RealTierEnvironment, options: RealTierProfileOptions = {}): Validation<RealTierProfile> {
  const root = resolve(options.repositoryRoot ?? process.cwd());
  const reference = defined(env, 'UC03_REAL_TIER_PROFILE');
  if (reference === undefined) return { ok: false, status: 'invalid-input', reasonCode: 'profile-path-missing', path: '$' };
  const file = resolve(reference);
  if (insideRepository(root, file)) return { ok: false, status: 'invalid-input', reasonCode: 'profile-inside-repository', path: '$' };
  let source: string;
  try {
    source = readFileSync(file, 'utf8');
  } catch {
    return { ok: false, status: 'invalid-input', reasonCode: 'profile-unreadable', path: '$' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { ok: false, status: 'invalid-input', reasonCode: 'profile-unreadable', path: '$' };
  }
  return collect(() => checkProfile(parsed, root, env));
}
