import { originalVerificationsClosed } from './docker-lifecycle-records.ts';
/** Private original-issuance journal, OS custody and sole TLS material. Never accepts runtime profile authority. */
import { createHash, X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { connect } from 'node:tls';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { pinnedDockerSpawn, spawnSucceeded } from './docker-spawn.ts';
import type { WorkspaceProvisionerConfig } from './docker-workspace-provisioning.ts';

export const MATERIAL = ['ca-key.pem', 'ca.pem', 'server-key.pem', 'server.pem', 'client-key.pem', 'client.pem'] as const;
export const JOURNAL = ['00-reserved.json', '01-material.json', '02-create-intent.json', '03-created.json', '04-start-intent.json', '05-issued.json'] as const;
const MAX = 512 * 1024;
// Custody ACL checks start PowerShell; a loaded host must not turn slow startup into a permanent hold.
const OP = Object.freeze({ timeoutMs: 60_000, maxOutputBytes: MAX });
export const sha = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export type DirectoryIdentity = Readonly<{ path: string; dev: string; ino: string }>;
export type OriginalReservation = Readonly<{ schema: 1; issuer: string; tier: 'controlled' | 'isolated'; root: DirectoryIdentity; store: DirectoryIdentity; config: WorkspaceProvisionerConfig }>;
export type MaterialRecord = Readonly<{ files: Readonly<Record<string, string>>; server: string; client: string }>;
export type PrivateJournalEntry = Readonly<{ schema: 1; issuer: string; previous: string | null; data: unknown }>;
export const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const field = (value: unknown, key: string): unknown => (object(value) ? value[key] : undefined);
export const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** Reject links at every component, not just at the final file. */
export async function unlinked(path: string): Promise<void> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error('private-path-invalid');
  let current = path;
  for (;;) {
    const stat = await lstat(current);
    if (stat.isSymbolicLink()) throw new Error('private-path-linked');
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const canonical = await realpath(path);
  if (process.platform === 'win32' ? canonical.toLowerCase() !== path.toLowerCase() : canonical !== path) throw new Error('private-path-noncanonical');
}

export async function directoryIdentity(path: string): Promise<DirectoryIdentity> {
  await unlinked(path);
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) throw new Error('private-directory-invalid');
  return Object.freeze({ path: await realpath(path), dev: String(stat.dev), ino: String(stat.ino) });
}

const ACL = `$ErrorActionPreference='Stop';
$d=[Console]::In.ReadToEnd()|ConvertFrom-Json;
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;
$allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544');
if($d.protect){
 $acl=New-Object System.Security.AccessControl.DirectorySecurity;
 $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false);
 foreach($s in $allowed){
  $id=New-Object System.Security.Principal.SecurityIdentifier($s);
  $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow');
  $acl.AddAccessRule($rule);
 }
 Set-Acl -LiteralPath $d.root -AclObject $acl;
}
$items=@((Get-Item -LiteralPath $d.root -Force));
if($d.children){$items+=@(Get-ChildItem -LiteralPath $d.root -Force -Recurse)}
foreach($item in $items){
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'linked'}
 $a=Get-Acl -LiteralPath $item.FullName;
 if($allowed -notcontains $a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value){throw 'owner'}
 if($d.rootProtected -and $item.FullName -eq $d.root -and -not $a.AreAccessRulesProtected){throw 'inheritance'}
 $full=$false;
 foreach($r in $a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){
  if($r.AccessControlType -ne 'Allow' -or $allowed -notcontains $r.IdentityReference.Value){throw 'access'}
  if($r.IdentityReference.Value -eq $sid.Value -and ($r.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::FullControl) -eq [System.Security.AccessControl.FileSystemRights]::FullControl){$full=$true}
 }
 if(-not $full){throw 'rights'}
}
[Console]::Out.Write('CUSTODY_OK');`;

async function windowsCustody(root: string, protect: boolean, children: boolean, rootProtected: boolean): Promise<void> {
  const windows = process.env['SystemRoot'];
  if (!windows || !isAbsolute(windows)) throw new Error('custody-platform-unsupported');
  const result = await pinnedDockerSpawn(join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ACL], {
    ...OP,
    stdin: JSON.stringify({ root, protect, children, rootProtected }),
  });
  if (!spawnSucceeded(result) || result.stdout !== 'CUSTODY_OK') throw new Error('private-custody-unverified');
}

async function parentCustody(root: string): Promise<void> {
  if (!['win32', 'linux', 'darwin'].includes(process.platform)) throw new Error('custody-platform-unsupported');
  const parent = dirname(root);
  await unlinked(parent);
  if (process.platform === 'win32') return windowsCustody(parent, false, false, false);
  const stat = await lstat(parent);
  const uid = process.getuid?.();
  if (uid === undefined || (stat.uid !== uid && stat.uid !== 0) || (stat.mode & 0o022) !== 0) throw new Error('private-parent-unprotected');
}

/** Directory ACL is established before any secret; verification checks every retained child as well. */
export async function custody(root: string, protect = false): Promise<void> {
  await parentCustody(root);
  await unlinked(root);
  const entries = await readdir(root);
  if (entries.length > 32) throw new Error('private-root-content-invalid');
  for (const name of entries) {
    const stat = await lstat(join(root, name));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX) throw new Error('private-file-invalid');
  }
  if (process.platform === 'win32') {
    return windowsCustody(root, protect, true, true);
  }
  if (process.platform !== 'linux' && process.platform !== 'darwin') throw new Error('custody-platform-unsupported');
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('custody-platform-unsupported');
  for (const path of [root, ...entries.map(name => join(root, name))]) {
    const stat = await lstat(path);
    if (stat.uid !== uid || (stat.mode & 0o077) !== 0) throw new Error('private-custody-unverified');
  }
}

export async function privateBytes(root: string, name: string): Promise<Buffer> {
  if (!/^[a-z0-9.-]+$/u.test(name)) throw new Error('private-file-name-invalid');
  const path = join(root, name);
  await unlinked(path);
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || before.size > MAX) throw new Error('private-file-invalid');
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.nlink !== 1) throw new Error('private-file-replaced');
    const bytes = await handle.readFile();
    if (bytes.length > MAX) throw new Error('private-file-invalid');
    return bytes;
  } finally {
    await handle.close();
  }
}

/** Exclusive and flushed; no rewrite or tail recovery is offered. */
export async function exclusive(path: string, bytes: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (process.platform !== 'win32') {
    const parent = await open(dirname(path), 'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  }
}

export async function append(root: string, index: number, issuer: string, data: unknown): Promise<void> {
  const name = JOURNAL[index];
  if (name === undefined) throw new Error('journal-state-invalid');
  const previousName = JOURNAL[index - 1];
  const previous = previousName === undefined ? null : sha(await privateBytes(root, previousName));
  await exclusive(join(root, name), JSON.stringify({ schema: 1, issuer, previous, data }));
}

export async function journal(root: string): Promise<readonly PrivateJournalEntry[]> {
  if (existsSync(join(root, '06-held.json'))) throw new Error('original-lifetime-held');
  if (existsSync(join(root, VERIFICATIONS)) && !originalVerificationsClosed((await privateBytes(root, VERIFICATIONS)).toString('utf8'))) throw new Error('original-verification-unresolved');
  const entries: PrivateJournalEntry[] = [];
  let previous: string | null = null;
  for (const name of JOURNAL) {
    const bytes = await privateBytes(root, name);
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!object(value) || value['schema'] !== 1 || typeof value['issuer'] !== 'string' || value['previous'] !== previous || (entries[0] && entries[0].issuer !== value['issuer']))
      throw new Error('original-journal-invalid');
    entries.push({ schema: 1, issuer: value['issuer'], previous, data: value['data'] });
    previous = sha(bytes);
  }
  return entries;
}

export async function reserve(config: WorkspaceProvisionerConfig, issuer: string, controlled: boolean): Promise<OriginalReservation> {
  const store = await directoryIdentity(config.selectedStore);
  const parent = await directoryIdentity(dirname(config.authorityRoot));
  if (config.authorityRoot.startsWith(store.path + sep) || store.path.startsWith(config.authorityRoot + sep) || store.path === config.authorityRoot || parent.path !== dirname(config.authorityRoot))
    throw new Error('private-root-overlap');
  await parentCustody(config.authorityRoot);
  for (let path = parent.path; ; path = dirname(path)) {
    if (existsSync(join(path, '.git'))) throw new Error('private-root-in-repository');
    if (dirname(path) === path) break;
  }
  await mkdir(config.authorityRoot, { mode: 0o700 });
  await custody(config.authorityRoot, true);
  const root = await directoryIdentity(config.authorityRoot);
  const reservation: OriginalReservation = { schema: 1, issuer, tier: controlled ? 'controlled' : 'isolated', root, store, config };
  // This public marker is exclusion only; the protected original journal is always required for authority.
  await exclusive(join(store.path, '.uc03-provisioning-reservation'), JSON.stringify({ issuer, root, store, namespace: config.namespace }));
  await append(root.path, 0, issuer, reservation);
  return reservation;
}

/** A failed live verification permanently closes this original issuance, including for a fresh process. */
export async function holdOriginal(root: string, error?: unknown): Promise<void> {
  // Retain only a bounded code so the operator can see why the issuance closed.
  const cause = error instanceof Error && /^[a-z0-9-]{1,64}$/u.test(error.message) ? error.message : 'unclassified';
  if (!existsSync(join(root, '06-held.json'))) await exclusive(join(root, '06-held.json'), JSON.stringify({ schema: 1, reason: 'original-lifetime-held', cause }));
}

export async function reservationMatches(reservation: OriginalReservation, config: WorkspaceProvisionerConfig): Promise<boolean> {
  if (!same(reservation.config, config) || !same(reservation.root, await directoryIdentity(config.authorityRoot)) || !same(reservation.store, await directoryIdentity(config.selectedStore)))
    return false;
  const marker = JSON.parse((await privateBytes(config.selectedStore, '.uc03-provisioning-reservation')).toString('utf8')) as unknown;
  return same(marker, { issuer: reservation.issuer, root: reservation.root, store: reservation.store, namespace: config.namespace });
}

async function openssl(config: WorkspaceProvisionerConfig, args: readonly string[]): Promise<void> {
  const result = await pinnedDockerSpawn(config.opensslExecutable, args, OP);
  if (!spawnSucceeded(result)) throw new Error('material-generation-unavailable');
}

/** Sole original CA, server and client; never reissued. Only the server trio is copied to Docker. */
export async function generateMaterial(config: WorkspaceProvisionerConfig, issuer: string): Promise<void> {
  for (const path of [config.opensslExecutable, config.preparedArchive]) {
    await unlinked(path);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('operator-input-unverified');
  }
  const p = (name: string) => join(config.authorityRoot, name);
  await openssl(config, [
    'req',
    '-x509',
    '-newkey',
    'rsa:3072',
    '-nodes',
    '-keyout',
    p('ca-key.pem'),
    '-out',
    p('ca.pem'),
    '-days',
    '30',
    '-subj',
    `/CN=uc03-ca-${issuer}`,
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  ]);
  for (const role of ['server', 'client']) {
    await openssl(config, ['req', '-newkey', 'rsa:3072', '-nodes', '-keyout', p(`${role}-key.pem`), '-out', p(`${role}.csr`), '-subj', `/CN=uc03-${role}-${issuer}`]);
    await exclusive(
      p(`${role}.ext`),
      `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=${role}Auth\n${role === 'server' ? 'subjectAltName=IP:127.0.0.1\n' : ''}`,
    );
    await openssl(config, [
      'x509',
      '-req',
      '-in',
      p(`${role}.csr`),
      '-CA',
      p('ca.pem'),
      '-CAkey',
      p('ca-key.pem'),
      '-set_serial',
      role === 'server' ? '1' : '2',
      '-out',
      p(`${role}.pem`),
      '-days',
      '30',
      '-sha256',
      '-extfile',
      p(`${role}.ext`),
    ]);
  }
  // OpenSSL's POSIX creation mode depends on umask. Tighten before accepting material (Windows uses the inherited ACL).
  if (process.platform !== 'win32') {
    const { chmod } = await import('node:fs/promises');
    for (const name of await readdir(config.authorityRoot)) await chmod(p(name), 0o600);
  }
}

export async function materialRecord(root: string, controlled: boolean): Promise<MaterialRecord> {
  const files: Record<string, string> = {};
  const bytes = new Map<string, Buffer>();
  for (const name of MATERIAL) {
    const value = await privateBytes(root, name);
    files[name] = sha(value);
    bytes.set(name, value);
  }
  const required = (name: string): Buffer => {
    const value = bytes.get(name);
    if (!value) throw new Error('material-missing');
    return value;
  };
  const cert = (name: string) => new X509Certificate(required(name));
  if (controlled) return { files, server: sha(required('server.pem')), client: sha(required('client.pem')) };
  const ca = cert('ca.pem');
  if (!ca.ca || !ca.verify(ca.publicKey)) throw new Error('material-ca-invalid');
  for (const role of ['ca', 'server', 'client']) {
    const certificate = cert(`${role}.pem`);
    const publicKey = createPublicKey(createPrivateKey(required(`${role}-key.pem`))).export({ type: 'spki', format: 'der' });
    if (
      !publicKey.equals(certificate.publicKey.export({ type: 'spki', format: 'der' })) ||
      !certificate.verify(ca.publicKey) ||
      Date.parse(certificate.validFrom) > Date.now() ||
      Date.parse(certificate.validTo) <= Date.now()
    )
      throw new Error('material-identity-invalid');
    if (role !== 'ca' && !certificate.keyUsage?.includes(role === 'server' ? '1.3.6.1.5.5.7.3.1' : '1.3.6.1.5.5.7.3.2')) throw new Error('material-purpose-invalid');
  }
  if (!cert('server.pem').checkIP('127.0.0.1') || cert('client.pem').ca || cert('server.pem').ca) throw new Error('material-identity-invalid');
  return { files, server: sha(cert('server.pem').raw), client: sha(cert('client.pem').raw) };
}

/** Actual TLS verification, pinned leaf and sole client identity; never inferred from Docker info output. */
export async function authenticate(root: string, endpoint: string): Promise<Readonly<{ server: string; client: string }> | null> {
  const port = Number(/^tcp:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(endpoint)?.[1]);
  if (!port || port > 65535) return null;
  const [ca, cert, key] = await Promise.all(['ca.pem', 'client.pem', 'client-key.pem'].map(name => privateBytes(root, name)));
  return new Promise(resolve_ => {
    const socket = connect({ host: '127.0.0.1', port, ca, cert, key, rejectUnauthorized: true, minVersion: 'TLSv1.2' });
    const finish = (result: Readonly<{ server: string; client: string }> | null) => {
      clearTimeout(timer);
      socket.destroy();
      resolve_(result);
    };
    const timer = setTimeout(() => finish(null), 5000);
    socket.once('error', () => finish(null));
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate();
      const own = socket.getCertificate();
      finish(socket.authorized && peer.raw && own && 'raw' in own && Buffer.isBuffer(own.raw) ? { server: sha(peer.raw), client: sha(own.raw) } : null);
    });
  });
}

/** Exact original create intent, retained before Docker can allocate the fresh data volume or container. */
export function provisioningArguments(config: WorkspaceProvisionerConfig, issuer: string): readonly string[] {
  const port = /^tcp:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(config.endpoint)?.[1];
  if (!port) throw new Error('provisioning-endpoint-invalid');
  return [
    'container',
    'create',
    '--pull=never',
    `--name=${config.namespace}-provisioning-${issuer}`,
    '--privileged',
    '--restart=no',
    `--memory=${config.limits.memoryBytes}`,
    `--cpus=${config.limits.cpus}`,
    `--pids-limit=${config.limits.pids}`,
    `--label=uc03.namespace=${config.namespace}`,
    `--label=uc03.issuer=${issuer}`,
    `--publish=127.0.0.1:${port}:2376`,
    `--mount=type=volume,src=${config.namespace}-data-${issuer},dst=/var/lib/docker`,
    '--env=DOCKER_TLS_CERTDIR=',
    // The image's dind wrapper enables cgroup v2 nesting before dockerd; without it no inner container can start.
    '--entrypoint=dind',
    config.provisioningImage,
    'dockerd',
    '--host=unix:///var/run/docker.sock',
    '--host=tcp://0.0.0.0:2376',
    '--tlsverify',
    '--tlscacert=/ca.pem',
    '--tlscert=/server.pem',
    '--tlskey=/server-key.pem',
  ];
}

/** Exact outer container start reference; public facts alone still grant no issuance. */
export function provisioningReferenceOf(facts: Readonly<{ endpoint: string; containerId: string; startedAt: string }>): string {
  return computeCanonicalSha256({ protocol: 'uc03-isolated-provisioning/1', endpoint: facts.endpoint, containerId: facts.containerId, startedAt: facts.startedAt });
}

const VERIFICATIONS = '07-verification.jsonl';
export async function appendOriginalVerification(root: string, id: string, phase: 'intent' | 'verified'): Promise<void> {
  const path = join(root, VERIFICATIONS);
  const handle = await open(path, 'a', 0o600);
  try {
    // Finite private audit capacity; exhausting it requires explicit future operator reconciliation.
    if ((await handle.stat()).size > MAX - 256) throw new Error('verification-capacity-exhausted');
    await handle.writeFile(JSON.stringify({ id, phase }) + '\n');
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (process.platform !== 'win32') {
    const parent = await open(root, 'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  }
}
