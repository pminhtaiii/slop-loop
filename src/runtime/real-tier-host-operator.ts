/**
 * Trusted operator bootstrap for the real-tier workspace host.
 *
 * Owns: reading the operator-only `WorkspaceProvisionerConfig` file, loading a genuine private
 * provisioning capability from it in a trusted entry, and deriving the non-secret profile
 * `workspaceLifecycle` section from the issued facts. The config path comes only from the operator
 * environment ({@link HOST_OPERATOR_ENV}); a profile, task or catalog can neither carry nor name it.
 * Reading the file and constructing the provisioner have no Docker effect; only `loadOperatorProvisioning`
 * (observation of an existing issuance) and the CLI `provision` command reach Docker.
 */
import { realpath } from 'node:fs/promises';
import { readFileSync, statSync } from 'node:fs';
import {
  createWorkspaceProvisioner,
  loadWorkspaceProvisioning,
  originalWorkspaceProvisioning,
  workspaceProvisioningHost,
  type WorkspaceProvisioner,
  type WorkspaceProvisionerConfig,
  type WorkspaceProvisioningCapability,
} from '../foundation/docker-workspace-provisioning.ts';
import { validateWorkspaceLifecycleHostConfig, type WorkspaceLifecycleHostConfig } from '../foundation/docker-workspace-host.ts';

export const HOST_OPERATOR_ENV = 'UC03_REAL_TIER_HOST_OPERATOR';
const MAX_CONFIG_BYTES = 16 * 1024;
const CONFIG_KEYS = ['authorityRoot', 'selectedStore', 'namespace', 'outerEndpoint', 'endpoint', 'provisioningImage', 'preparedImage', 'preparedArchive', 'opensslExecutable', 'limits'];
const LIMIT_KEYS = ['memoryBytes', 'cpus', 'pids'];
export type ProvisionerFactory = (config: WorkspaceProvisionerConfig) => WorkspaceProvisioner;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).length === keys.length && keys.every(key => key in value);

/** Reads and shape-checks the operator config. Any failure is one `null`; paths and content are never echoed. */
export function readOperatorConfig(path: string): WorkspaceProvisionerConfig | null {
  let parsed: unknown;
  try {
    // Translate: a looping, unreadable or malformed config is one refusal, never an escaping filesystem error.
    const stat = path === '' ? undefined : statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > MAX_CONFIG_BYTES) return null;
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !exactKeys(parsed, CONFIG_KEYS) || !isRecord(parsed['limits']) || !exactKeys(parsed['limits'], LIMIT_KEYS)) return null;
  const strings = CONFIG_KEYS.filter(key => key !== 'limits');
  // Field-level validation stays with createWorkspaceProvisioner, which refuses every bad value.
  return strings.every(key => typeof parsed[key] === 'string') ? (parsed as unknown as WorkspaceProvisionerConfig) : null;
}

/** Builds the provisioner for a config file, or null when the file or config is unusable. Effect-free. */
export function operatorProvisioner(
  path: string,
  provisionerFor: ProvisionerFactory = createWorkspaceProvisioner,
): Readonly<{ config: WorkspaceProvisionerConfig; provisioner: WorkspaceProvisioner }> | null {
  const config = readOperatorConfig(path);
  if (!config) return null;
  try {
    return Object.freeze({ config, provisioner: provisionerFor(config) });
  } catch {
    return null;
  }
}

/**
 * The non-secret `workspaceLifecycle` profile section for an issued capability: every value is derived from
 * the capability's verified pinned facts or from client-material file paths, never from key bytes.
 * Returns null when the capability does not verify against the operator's selected store.
 */
export async function lifecycleSectionOf(capability: WorkspaceProvisioningCapability, config: WorkspaceProvisionerConfig): Promise<WorkspaceLifecycleHostConfig | null> {
  const host = await workspaceProvisioningHost(capability, config.selectedStore);
  const containerId = (await originalWorkspaceProvisioning(capability))?.containerId;
  if (!host || !containerId || host.store !== (await realpath(config.selectedStore).catch(() => null))) return null;
  const argument = (flag: string) => host.prefix.find(entry => entry.startsWith(flag))?.slice(flag.length);
  return validateWorkspaceLifecycleHostConfig({
    endpoint: host.endpoint,
    daemonIdentity: host.daemonIdentity,
    namespace: host.namespace,
    selectedStore: config.selectedStore,
    provisioningReference: host.lifetime,
    tls: { caCert: argument('--tlscacert='), clientCert: argument('--tlscert='), clientKey: argument('--tlskey=') },
    provisioning: { endpoint: config.outerEndpoint, containerId },
  });
}

export type OperatorProvisioning = Readonly<{ workspaceProvisioning?: WorkspaceProvisioningCapability; refusal?: string }>;

/**
 * Trusted-entry composition: loads the capability named by the operator environment once. An absent variable,
 * unusable config or refusing load yields no capability, so the assembly keeps its existing refusal; nothing
 * initializes records or adopts a daemon.
 */
export async function loadOperatorProvisioning(env: Readonly<Record<string, string | undefined>>, provisionerFor: ProvisionerFactory = createWorkspaceProvisioner): Promise<OperatorProvisioning> {
  const path = env[HOST_OPERATOR_ENV];
  if (path === undefined || path === '') return {};
  const operator = operatorProvisioner(path, provisionerFor);
  if (!operator) return { refusal: 'host-operator-config-invalid' };
  const loaded = await loadWorkspaceProvisioning(operator.provisioner);
  return 'kind' in loaded ? { workspaceProvisioning: loaded } : { refusal: 'host-operator-load-refused' };
}

/** Entry helper: spreadable `{ workspaceProvisioning }` for the process environment, with one fixed stderr line on refusal. */
export async function operatorProvisioningFor(
  env: Readonly<Record<string, string | undefined>>,
  stderr: (text: string) => void = text => void process.stderr.write(text),
): Promise<Readonly<{ workspaceProvisioning?: WorkspaceProvisioningCapability }>> {
  const { workspaceProvisioning, refusal } = await loadOperatorProvisioning(env);
  if (refusal !== undefined) stderr(`HOST_OPERATOR_REFUSED ${refusal}\n`);
  return workspaceProvisioning === undefined ? {} : { workspaceProvisioning };
}
