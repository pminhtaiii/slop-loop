/**
 * Trusted operator CLI for the real-tier workspace host (UC-03 T032 custody supplement).
 *
 * `provision <config>` makes the single authorized provisioning attempt; `status <config>` loads the existing
 * issuance in a fresh process. Both print only the non-secret profile `workspaceLifecycle` section, or one fixed
 * refusal code on stderr with a nonzero exit. The config is an operator-only `WorkspaceProvisionerConfig` file;
 * no key material, config content or Docker output is ever printed. `status` never initializes records or adopts a daemon.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkspaceProvisioning, provisionWorkspace, createWorkspaceProvisioner } from '../foundation/docker-workspace-provisioning.ts';
import { lifecycleSectionOf, operatorProvisioner, type ProvisionerFactory } from '../runtime/real-tier-host-operator.ts';

/**
 * Atomically claims the single provisioning attempt with an exclusive sibling marker, so two concurrent
 * `provision` commands cannot both pass the existence check. The marker is never removed: one attempt per root.
 */
function claimAttempt(authorityRoot: string): boolean {
  try {
    mkdirSync(`${authorityRoot}.attempt`);
    return true;
  } catch (error) {
    // Translate: an existing marker or an uncreatable one both mean no attempt may start.
    if (error instanceof Error) return false;
    throw error;
  }
}

export type HostBootstrapIo = Readonly<{ stdout: (text: string) => void; stderr: (text: string) => void }>;

/** Runs one command and returns the process exit code. `provisionerFor` is a test seam; the entry uses the real provisioner. */
export async function runHostBootstrap(args: readonly string[], io: HostBootstrapIo, provisionerFor: ProvisionerFactory = createWorkspaceProvisioner): Promise<number> {
  const refuse = (code: string): number => {
    io.stderr(`HOST_BOOTSTRAP_REFUSED ${code}\n`);
    return 2;
  };
  const [command, path] = args;
  if (args.length !== 2 || (command !== 'provision' && command !== 'status') || path === undefined || path === '') return refuse('usage');
  const operator = operatorProvisioner(path, provisionerFor);
  if (!operator) return refuse('config-invalid');
  // A repeated attempt would fail inside the module and permanently hold the existing issuance, so refuse it first.
  if (command === 'provision' && (existsSync(operator.config.authorityRoot) || !claimAttempt(operator.config.authorityRoot))) return refuse('already-attempted');
  const capability = command === 'provision' ? await provisionWorkspace(operator.provisioner) : await loadWorkspaceProvisioning(operator.provisioner);
  if (!('kind' in capability)) return refuse(command === 'provision' ? 'provisioning-refused' : 'status-refused');
  const section = await lifecycleSectionOf(capability, operator.config);
  if (!section) return refuse('facts-unverified');
  io.stdout(`${JSON.stringify({ workspaceLifecycle: section }, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  void runHostBootstrap(process.argv.slice(2), { stdout: text => void process.stdout.write(text), stderr: text => void process.stderr.write(text) }).then(
    code => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write('HOST_BOOTSTRAP_REFUSED unexpected-failure\n');
      process.exitCode = 2;
    },
  );
}
