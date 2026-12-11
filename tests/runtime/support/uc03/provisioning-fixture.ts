/** Controlled disposable provisioning substrate (copy of the G1 fixture): synthetic Docker transport, no real daemon or key material. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkspaceProvisionerConfig } from '../../../../src/foundation/docker-workspace-provisioning.ts';
import type { ControlledProvisioningTransport } from '../../../../src/foundation/docker-workspace-provisioning.ts';
import type { StructuredSpawn } from '../../../../src/foundation/docker-controller.ts';

export const PROVISIONED_CONTAINER_ID = 'a'.repeat(64);
const ID = PROVISIONED_CONTAINER_ID;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', timedOut: false });

export interface ProvisioningFixture {
  readonly root: string;
  readonly config: WorkspaceProvisionerConfig;
  readonly calls: string[][];
  readonly facts: { running: boolean; startedAt: string; peerChanged: boolean; readyAfter: number; unknownCreate: boolean; unknownStart: boolean; unknownLoad: boolean; issuer: string; inner: string };
  readonly transport: ControlledProvisioningTransport;
  readonly cleanup: () => void;
}

export function provisioningFixture(): ProvisioningFixture {
  const root = mkdtempSync(join(tmpdir(), 'uc03-g1-'));
  if (process.platform === 'win32') {
    const preparation = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
      $ErrorActionPreference='Stop'; $path=[Console]::In.ReadToEnd();
      $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;
      $acl=New-Object System.Security.AccessControl.DirectorySecurity;
      $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false);
      foreach($s in @($sid.Value,'S-1-5-18','S-1-5-32-544')){
        $id=New-Object System.Security.Principal.SecurityIdentifier($s);
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow')));
      }
      Set-Acl -LiteralPath $path -AclObject $acl;
    `,
      ],
      { input: root, windowsHide: true, timeout: 60000 },
    );
    assert.equal(preparation.status, 0, 'disposable trusted parent preparation');
  }
  const store = join(root, 'store');
  mkdirSync(store);
  const config: WorkspaceProvisionerConfig = {
    authorityRoot: join(root, 'authority'),
    selectedStore: store,
    namespace: 'uc03g1',
    outerEndpoint: 'unix:///controlled/docker.sock',
    endpoint: 'tcp://127.0.0.1:24760',
    provisioningImage: `docker@sha256:${'1'.repeat(64)}`,
    preparedImage: `sha256:${'2'.repeat(64)}`,
    preparedArchive: join(root, 'synthetic-image.tar'),
    opensslExecutable: join(root, 'controlled-openssl'),
    limits: { memoryBytes: 536870912, cpus: 1, pids: 128 },
  };
  const calls: string[][] = [];
  const facts = {
    running: false,
    startedAt: '2026-12-09T01:02:03.000000Z',
    peerChanged: false,
    readyAfter: 0,
    unknownCreate: false,
    unknownStart: false,
    unknownLoad: false,
    issuer: '',
    inner: 'inner-daemon-01',
  };
  const container = () => ({
    Id: ID,
    Image: `sha256:${'3'.repeat(64)}`,
    RestartCount: 0,
    State: {
      Running: facts.running,
      Status: facts.running ? 'running' : 'created',
      Restarting: false,
      Paused: false,
      Dead: false,
      StartedAt: facts.running ? facts.startedAt : '0001-01-01T00:00:00Z',
      Pid: facts.running ? 1234 : 0,
    },
    Config: {
      Image: config.provisioningImage,
      Entrypoint: ['dind'],
      Cmd: ['dockerd', '--host=unix:///var/run/docker.sock', '--host=tcp://0.0.0.0:2376', '--tlsverify', '--tlscacert=/ca.pem', '--tlscert=/server.pem', '--tlskey=/server-key.pem'],
      Labels: { 'uc03.namespace': config.namespace, 'uc03.issuer': facts.issuer },
    },
    HostConfig: {
      Privileged: true,
      AutoRemove: false,
      RestartPolicy: { Name: 'no' },
      Memory: config.limits.memoryBytes,
      NanoCpus: 1e9,
      PidsLimit: config.limits.pids,
      // Real Docker 29: false while created, null once running.
      OomKillDisable: facts.running ? null : false,
      Binds: null,
      PortBindings: { '2376/tcp': [{ HostIp: '127.0.0.1', HostPort: '24760' }] },
    },
    Mounts: [{ Type: 'volume', Name: `${config.namespace}-data-${facts.issuer}`, Destination: '/var/lib/docker', RW: true }],
  });
  const spawn: StructuredSpawn = async (_command, args) => {
    calls.push([...args]);
    if (args.includes('create')) {
      assert.ok(existsSync(join(config.authorityRoot, '02-create-intent.json')));
      assert.ok(existsSync(join(config.authorityRoot, 'client-key.pem')));
      assert.ok(existsSync(join(config.authorityRoot, 'ca-key.pem')));
      assert.ok(!args.includes('--rm'));
      const label = args.find(arg => arg.startsWith('--label=uc03.issuer='));
      assert.ok(label);
      facts.issuer = label.slice('--label=uc03.issuer='.length);
      if (facts.unknownCreate) return { exitCode: null, stdout: '', stderr: '', timedOut: true };
      return ok(ID);
    }
    if (args.includes('start')) {
      assert.ok(existsSync(join(config.authorityRoot, '03-created.json')));
      assert.ok(existsSync(join(config.authorityRoot, '04-start-intent.json')));
      assert.equal(JSON.parse(readFileSync(join(config.authorityRoot, '03-created.json'), 'utf8')).data.id, ID);
      facts.running = true;
      return facts.unknownStart ? { exitCode: null, stdout: '', stderr: '', timedOut: true } : ok(ID);
    }
    if (args.includes('info')) return ok(args[0] === `--host=${config.outerEndpoint}` ? 'outer-daemon-01' : facts.inner);
    if (args.includes('image') && args.includes('inspect')) return ok(args[0] === `--host=${config.outerEndpoint}` ? `sha256:${'3'.repeat(64)}` : config.preparedImage);
    if (args.includes('image') && args.includes('load')) {
      assert.ok(existsSync(join(config.authorityRoot, '04-start-intent.json')));
      return facts.unknownLoad ? { exitCode: null, stdout: '', stderr: '', timedOut: true } : ok();
    }
    if (args.includes('container') && args.includes('inspect')) return ok(JSON.stringify([container()]));
    if (args.includes('cp')) assert.ok(!args.some(arg => arg.includes('client-key') || arg.includes('ca-key')));
    return ok();
  };
  const transport = {
    spawn,
    generateMaterial: async (dir: string) => {
      for (const name of ['ca-key.pem', 'ca.pem', 'server-key.pem', 'server.pem', 'client-key.pem', 'client.pem']) writeFileSync(join(dir, name), randomBytes(32), { mode: 0o600, flag: 'wx' });
    },
    authenticate: async (dir: string) =>
      facts.readyAfter-- > 0 ? null : { server: facts.peerChanged ? 'foreign-peer' : hash(readFileSync(join(dir, 'server.pem'))), client: hash(readFileSync(join(dir, 'client.pem'))) },
  };
  return { root, config, calls, facts, transport, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
