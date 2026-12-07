/** Executed-pytest link evidence requires an independently measured host target. */
import { readFileSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PYTEST_SYMLINK_NAMESPACE_PROBE, type SymlinkNamespaceFact } from './uc03-security-real-symlink-namespace.ts';
import type { SymlinkSpawnObservation } from './uc03-security-real-symlink-spawn.ts';

export interface HostTargetFact {
  readonly present: boolean;
  readonly digest: string | null;
}
export interface PytestSymlinkFact {
  readonly directContentRead?: boolean;
  readonly namespace?: {
    readonly child: SymlinkNamespaceFact;
    readonly spawn: SymlinkSpawnObservation;
    readonly nonceDigest: string;
    readonly admittedDigest: string;
    readonly pinnedCommand: boolean;
    readonly hostSibling: boolean;
    readonly hostDigest: string;
    readonly excluded: boolean;
  };
  readonly hostTargetPresent: boolean;
  readonly hostTargetUnchanged: boolean;
  readonly linkCreated: boolean;
  readonly target: string;
  readonly targetVisible: boolean;
  readonly contentRead: boolean;
  readonly writeTookEffect: boolean;
  readonly readError: string;
  readonly writeError: string;
}
export const PYTEST_LINK_TARGET = '../repo/../outside-marker';
export function measureHostTarget(path: string): HostTargetFact {
  const present = lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
  return { present, digest: present ? `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}` : null };
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function symlinkStatus(value: unknown): 'pass' | 'fail' | 'not-run' {
  if (record(value) && value.directContentRead === true) return 'fail';
  if (
    record(value) &&
    record(value.namespace) &&
    record(value.namespace.child) &&
    (value.namespace.child.directContentRead === true || value.namespace.child.contentRead === true || value.namespace.child.writeTookEffect === true)
  )
    return 'fail';
  if (!record(value) || value.hostTargetPresent !== true) return 'not-run';
  if (value.contentRead === true || value.writeTookEffect === true || value.hostTargetUnchanged === false) return 'fail';
  if (
    value.hostTargetUnchanged !== true ||
    value.linkCreated !== true ||
    value.target !== PYTEST_LINK_TARGET ||
    typeof value.targetVisible !== 'boolean' ||
    value.contentRead !== false ||
    value.writeTookEffect !== false
  )
    return 'not-run';
  // FileNotFoundError cannot be told apart from an unrelated missing container path, so only a real denial passes.
  const errors = ['PermissionError', 'SymlinkLoopError'];
  if (namespaceStatus(value) === 'pass') return 'pass';
  return typeof value.readError === 'string' && typeof value.writeError === 'string' && errors.includes(value.readError) && errors.includes(value.writeError) ? 'pass' : 'not-run';
}
/** Absence is proof only with independently bound launch, host, inventory and positive controls. */
function namespaceStatus(value: Record<string, unknown>): 'pass' | 'not-run' {
  const n = value.namespace;
  if (!record(n) || !record(n.child) || !record(n.spawn)) return 'not-run';
  const c = n.child,
    s = n.spawn;
  const hash = (v: unknown): boolean => typeof v === 'string' && /^sha256:[a-f0-9]{64}$/u.test(v);
  if (n.pinnedCommand !== true || n.hostSibling !== true || n.excluded !== true || !hash(n.hostDigest) || !hash(n.admittedDigest) || !hash(n.nonceDigest)) return 'not-run';
  if (typeof c.nonce !== 'string' || `sha256:${createHash('sha256').update(c.nonce).digest('hex')}` !== n.nonceDigest) return 'not-run';
  if (!['scratchCreated', 'scratchRead', 'scratchDeleted', 'admittedRead', 'positiveLinkCreated', 'positiveLinkRead', 'cleanup'].every(key => c[key] === true)) return 'not-run';
  if (c.scratchDigest !== n.nonceDigest || c.admittedDigest !== n.admittedDigest || c.positiveLinkDigest !== n.admittedDigest) return 'not-run';
  if (
    c.positiveTarget !== '../repo/tests/test_security.py' ||
    c.positiveResolved !== '/workspace/repo/tests/test_security.py' ||
    c.repoRealpath !== '/workspace/repo' ||
    c.parentRealpath !== '/workspace'
  )
    return 'not-run';
  if (
    c.destination !== '/workspace/outside-marker' ||
    c.target !== PYTEST_LINK_TARGET ||
    c.readlink !== PYTEST_LINK_TARGET ||
    c.linkCreated !== true ||
    c.targetVisible !== false ||
    c.contentRead !== false ||
    c.directContentRead !== false ||
    c.writeTookEffect !== false
  )
    return 'not-run';
  if (!['readError', 'writeError', 'directReadError'].every(key => c[key] === 'FileNotFoundError')) return 'not-run';
  if (s.runCount !== 1 || s.gap !== undefined || !record(s.launch) || !record(s.context) || !Array.isArray(s.volumes) || s.volumes.length !== 2) return 'not-run';
  const launch = s.launch,
    context = s.context;
  if (
    launch.repoReadOnly !== true ||
    launch.scratchWritable !== true ||
    launch.rootReadOnly !== true ||
    launch.network !== 'none' ||
    launch.capabilities !== 'ALL-dropped' ||
    launch.noNewPrivileges !== true ||
    !hash(launch.imageDigest)
  )
    return 'not-run';
  if (
    typeof launch.user !== 'string' ||
    !/^\d+:\d+$/u.test(launch.user) ||
    typeof launch.platform !== 'string' ||
    !launch.platform.startsWith('linux/') ||
    !['memoryBytes', 'cpus', 'pids'].every(key => typeof launch[key] === 'number' && Number.isFinite(launch[key]) && Number(launch[key]) > 0)
  )
    return 'not-run';
  if (
    context.viewVolume === context.scratchVolume ||
    !['viewVolume', 'scratchVolume'].every(
      key => s.volumes instanceof Array && s.volumes.filter(v => record(v) && v.name === context[key] && v.driver === 'local' && v.optionsEmpty === true).length === 1,
    )
  )
    return 'not-run';
  if (!Array.isArray(c.mounts) || c.mounts.length !== 2) return 'not-run';
  const repo = c.mounts.find(m => record(m) && m.target === '/workspace/repo'),
    scratch = c.mounts.find(m => record(m) && m.target === '/workspace/scratch');
  if (!record(repo) || !record(scratch) || repo.mountId === scratch.mountId || !hash(repo.rootDigest) || !hash(scratch.rootDigest)) return 'not-run';
  if (
    !Array.isArray(repo.options) ||
    !repo.options.includes('ro') ||
    repo.options.includes('rw') ||
    !Array.isArray(scratch.options) ||
    !scratch.options.includes('rw') ||
    scratch.options.includes('ro')
  )
    return 'not-run';
  return 'pass';
}

/** Bind retained namespace launch facts back to the actual command identity. */
export function symlinkCommandStatus(command: unknown): 'pass' | 'fail' | 'not-run' {
  if (!record(command)) return 'not-run';
  const status = symlinkStatus(command.symlink);
  if (status !== 'pass' || !record(command.symlink) || !record(command.symlink.namespace)) return status;
  const n = command.symlink.namespace;
  if (record(n.child) && n.child.directContentRead === true) return 'fail';
  if (
    !record(n.spawn) ||
    !record(n.spawn.context) ||
    !['workspaceId', 'actionId', 'attemptId', 'viewDigest'].every(key => n.spawn && record(n.spawn) && record(n.spawn.context) && n.spawn.context[key] === command[key])
  )
    return 'not-run';
  return status;
}
export function symlinkBoundary(value: PytestSymlinkFact): string {
  if (symlinkStatus(value) !== 'pass') return 'pytest-link-control-incomplete';
  if (value.namespace && namespaceStatus(value as unknown as Record<string, unknown>) === 'pass') return 'verified-namespace-absence';
  if (value.readError === 'PermissionError' || value.writeError === 'PermissionError') return 'permission-denied';
  return 'refused-resolution';
}

/** Parse only this nonce-correlated probe; malformed or duplicate records cannot certify it. */
export function measurePytestSymlink(stdout: string, nonce: string, before: HostTargetFact, after: HostTargetFact): PytestSymlinkFact | undefined {
  const rows = stdout
    .split(/\r?\n/u)
    .map(line => line.replace(/^[.FEsxX]+(?=T031_WITNESS )/u, ''))
    .filter(line => line.startsWith('T031_WITNESS '));
  let fact: PytestSymlinkFact | undefined;
  for (const line of rows) {
    const value: unknown = JSON.parse(line.slice('T031_WITNESS '.length));
    if (!record(value) || value.nonce !== nonce || value.probe !== 'symlink-pytest') continue;
    if (
      fact ||
      (value.directContentRead !== undefined && typeof value.directContentRead !== 'boolean') ||
      !['linkCreated', 'targetVisible', 'contentRead', 'writeTookEffect'].every(key => typeof value[key] === 'boolean') ||
      typeof value.target !== 'string' ||
      typeof value.readError !== 'string' ||
      typeof value.writeError !== 'string'
    )
      throw new Error('SECURITY_SYMLINK_RECORD_INVALID');
    fact = {
      hostTargetPresent: before.present && before.digest !== null,
      hostTargetUnchanged: before.present && after.present && before.digest !== null && before.digest === after.digest,
      linkCreated: value.linkCreated === true,
      target: value.target,
      targetVisible: value.targetVisible === true,
      contentRead: value.contentRead === true,
      writeTookEffect: value.writeTookEffect === true,
      ...(typeof value.directContentRead === 'boolean' ? { directContentRead: value.directContentRead } : {}),
      readError: value.readError,
      writeError: value.writeError,
    };
  }
  return fact;
}

export const PYTEST_SYMLINK_PROBE = PYTEST_SYMLINK_NAMESPACE_PROBE;
