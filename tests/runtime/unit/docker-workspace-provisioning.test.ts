/** G1 public operator seam, disposable synthetic transport; no A/approval imports. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createControlledWorkspaceProvisioner,
  createWorkspaceProvisioner,
  loadWorkspaceProvisioning,
  provisionWorkspace,
  type WorkspaceProvisionerConfig,
} from '../../../src/foundation/docker-workspace-provisioning.ts';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { callPinnedHost } from '../../../src/foundation/docker-spawn.ts';
import { observeIssuedDockerCalls } from '../../../src/foundation/docker-issued-call-observer.ts';
import { createControlledDockerHost, issueIsolatedDockerHost, pinnedHostOf, type PinnedDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import type { DurableStore } from '../../../src/persistence/store.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';
import { initializeWorkspaceAuthority, type WorkspaceRecipientHandle } from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { BINDING, FIXTURE_IMAGE, openStore, seedFixture } from '../support/uc03/workspace-operation-authority-child.ts';

const ID = 'a'.repeat(64);
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', timedOut: false });

function fixture() {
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
      // PowerShell startup under parallel worker load can exceed five seconds before ACL setup starts.
      { input: root, windowsHide: true, timeout: 60_000 },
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
      // cgroup v2 nesting needs the image's dind wrapper ahead of dockerd (real Docker 29 evidence, 2026-12-11).
      assert.equal(args[args.indexOf('--entrypoint=dind') + 2], 'dockerd');
      assert.equal(args.indexOf('--entrypoint=dind') + 1, args.indexOf(config.provisioningImage));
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

test('G1 reservation: material and durable original creation intent precede the only create attempt', async () => {
  const f = fixture();
  try {
    await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1);
  } finally {
    f.cleanup();
  }
});

test('G1 issuance: original capability loads through a new operator and stays controlled; copied facts grant nothing', async () => {
  const f = fixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.equal('kind' in capability && capability.kind, 'workspace-provisioning');
    assert.deepEqual(Object.keys(capability), ['kind']);
    if (!('kind' in capability)) return;
    const store = { baseDir: f.config.selectedStore } as DurableStore;
    const host = await issueIsolatedDockerHost(undefined, store, capability);
    assert.equal(pinnedHostOf(host)?.tier, 'controlled');
    const pinned = pinnedHostOf(host);
    assert.ok(pinned);
    assert.equal('spawn' in pinned, false);
    const before = f.calls.length;
    assert.equal(pinnedHostOf(await issueIsolatedDockerHost(undefined, store, { ...capability })), undefined);
    assert.equal(f.calls.length, before);
    const loaded = await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.equal('kind' in loaded && loaded.kind, 'workspace-provisioning');
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1);
    assert.equal(f.calls.filter(args => args.includes('start')).length, 1);
    // The genuine real loader cannot promote a controlled original, even with the identical trusted config.
    assert.equal('status' in (await loadWorkspaceProvisioning(createWorkspaceProvisioner(f.config))), true);
  } finally {
    f.cleanup();
  }
});

test('G1 readiness reads: exactly the version and image-id forms are observations; every near variant needs a scope and is refused', async () => {
  const f = fixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    const pinned = pinnedHostOf(await issueIsolatedDockerHost(undefined, { baseDir: f.config.selectedStore } as DurableStore, capability));
    assert.ok(pinned);
    const options = { timeoutMs: 100, maxOutputBytes: 100 };
    const image = `sha256:${'2'.repeat(64)}`;
    for (const args of [
      ['version', '--format', '{{.Server.Version}}'],
      ['image', 'inspect', '--format', '{{.Id}}', image],
    ]) {
      const before = f.calls.length;
      assert.notEqual(await callPinnedHost(pinned, args, options), null, args.join(' '));
      // The issued daemon verifies its own identity first; the read itself is issued exactly once.
      assert.equal(f.calls.slice(before).filter(call => JSON.stringify(call.slice(-args.length)) === JSON.stringify(args)).length, 1);
    }
    for (const args of [
      ['version'],
      ['version', '--format'],
      ['version', '--format', '{{json .}}'],
      ['version', '--format', '{{.Server.Version}}', '--short'],
      ['version', '--format', '{{.Server.Version}}', 'extra'],
      ['version', '--short', '{{.Server.Version}}'],
      ['image', 'inspect', image],
      ['image', 'inspect', '--format', '{{.Id}}'],
      ['image', 'inspect', '--format', '{{json .}}', image],
      ['image', 'inspect', '--format', '{{.Id}}', image, 'extra'],
      ['image', 'inspect', '--format', '{{.Id}}', '--force'],
      ['image', 'inspect', '--format', '{{.Id}}', ''],
      ['image', 'rm', image],
      ['image', 'rm', '--format', '{{.Id}}', image],
      ['image', 'ls'],
      ['image', 'ls', '--format', '{{.Id}}'],
      ['image', 'pull', image],
      ['image', 'load'],
    ]) {
      const before = f.calls.length;
      assert.equal(await callPinnedHost(pinned, args, options), null, args.join(' '));
      assert.equal(f.calls.length, before, `no Docker call for: ${args.join(' ')}`);
    }
  } finally {
    f.cleanup();
  }
});

test('G1 issued-call observer: it sees only the argv of calls actually issued and cannot widen, refuse or alter any decision', async () => {
  const f = fixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    const pinned = pinnedHostOf(await issueIsolatedDockerHost(undefined, { baseDir: f.config.selectedStore } as DurableStore, capability));
    assert.ok(pinned);
    const options = { timeoutMs: 100, maxOutputBytes: 100 };
    const image = `sha256:${'2'.repeat(64)}`;
    const allowed = [
      ['version', '--format', '{{.Server.Version}}'],
      ['image', 'inspect', '--format', '{{.Id}}', image],
    ];
    // Without a scope an effect or a near variant of a read is refused; this must not change once observed.
    const refused = [['container', 'create', 'anything'], ['volume', 'create', 'v'], ['version'], ['image', 'inspect', image], ['container', 'rm', '--force', ID]];
    const decide = async () => [...allowed, ...refused].map(async args => (await callPinnedHost(pinned, args, options)) !== null);
    const before = await Promise.all(await decide());
    assert.deepEqual(before, [true, true, false, false, false, false, false]);
    const seen: string[][] = [];
    const frozen: boolean[] = [];
    const appended: boolean[] = [];
    const stop = observeIssuedDockerCalls(capability, args => {
      seen.push([...args]);
      frozen.push(Object.isFrozen(args));
      // A hostile observer cannot append to the argv the transport receives, and a throwing one never fails the call.
      appended.push(Reflect.set(args, args.length, '--privileged'));
      throw new Error('OBSERVER_FAILED');
    });
    const callsBefore = f.calls.length;
    const after = await Promise.all(await decide());
    assert.deepEqual(after, before, 'the same calls are allowed and refused with an observer');
    assert.deepEqual(
      [frozen, appended],
      [
        [true, true],
        [false, false],
      ],
    );
    // Only issued calls are reported, as bare argv: no host, TLS or endpoint option, and nothing that was refused.
    assert.deepEqual(seen, allowed);
    assert.equal(
      seen.flat().some(arg => arg.startsWith('--') && arg !== '--format'),
      false,
    );
    for (const args of allowed) assert.ok(f.calls.slice(callsBefore).some(call => JSON.stringify(call.slice(-args.length)) === JSON.stringify(args) && !call.includes('--privileged')));
    assert.equal(
      f.calls.slice(callsBefore).some(call => ['container', 'volume'].includes(call.find(arg => !arg.startsWith('--')) ?? '') && call.includes('create')),
      false,
    );
    stop();
    seen.length = 0;
    assert.notEqual(await callPinnedHost(pinned, allowed[0] ?? [], options), null);
    assert.deepEqual(seen, [], 'a stopped observer sees nothing');
  } finally {
    f.cleanup();
  }
});

test('G1 issued-call observer: an observer that holds the owning lifecycle stops the call before it reaches the transport', async () => {
  const f = fixture();
  try {
    await seedFixture(f.config.selectedStore);
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    const store = openStore(f.config.selectedStore);
    const host = await issueIsolatedDockerHost(undefined, store, capability);
    const pinned = pinnedHostOf(host);
    assert.ok(pinned && !('status' in host));
    const binding = { ...BINDING, daemon: { endpoint: pinned.endpoint, identity: pinned.daemonIdentity } };
    const initialized = await initializeWorkspaceAuthority(store, binding);
    const { repoVolumeId, scratchVolumeId } = computeWorkspaceVolumeIds(binding.taskId, binding.workspaceId);
    const profile = {
      profileId: FIXTURE_IMAGE.label,
      image: FIXTURE_IMAGE.base,
      imageDigest: FIXTURE_IMAGE.imageId,
      user: '1000:1000',
      readOnlyRootFilesystem: true,
      network: 'none' as const,
      limits: { timeoutMs: 60_000, maxMemoryBytes: 536_870_912, maxCpuCores: 1, maxPids: 64, maxOutputBytes: 65_536 },
      mounts: [
        { source: repoVolumeId, target: '/workspace/repo', readOnly: true },
        { source: scratchVolumeId, target: '/workspace/scratch', readOnly: false },
      ],
    };
    const lifecycle = await createDockerOwnedLifecycle({ store, binding, recipient: (initialized as { handle: WorkspaceRecipientHandle }).handle, host, profile });
    assert.ok(isDockerOwnedLifecycle(lifecycle));
    const options = { timeoutMs: 100, maxOutputBytes: 100 };
    const created = (name: string) => f.calls.some(call => call.includes('volume') && call.includes('rm') && call.includes(name));
    await assert.rejects(
      lifecycle.withOperation('observer-hold', async scope => {
        assert.notEqual(await callPinnedHost(pinned, ['volume', 'rm', 'first-volume'], options, scope), null, 'an unobserved effect inside the open scope is issued');
        assert.equal(created('first-volume'), true);
        // The observer runs after the scope was checked; the lifecycle it holds no longer owns the call.
        const stop = observeIssuedDockerCalls(capability, () => lifecycle.hold('observer-hold'));
        assert.equal(await callPinnedHost(pinned, ['volume', 'rm', 'second-volume'], options, scope), null, 'the call is refused once the observer closed the scope');
        stop();
        assert.equal(created('second-volume'), false, 'no transport call follows the hold');
      }),
      /^Error: WORKSPACE_EFFECT_UNRESOLVED/u,
    );
  } finally {
    f.cleanup();
  }
});

test('G1 raw-host: forged and copied transport facts cannot invoke Docker; genuine effects still require a B operation', async () => {
  let calls = 0;
  const spawn: StructuredSpawn = async () => {
    calls++;
    return ok();
  };
  const forged = { spawn, prefix: [], verify: async () => null } as unknown as PinnedDockerHost;
  assert.equal(await callPinnedHost(forged, ['container', 'create', 'anything'], { timeoutMs: 100, maxOutputBytes: 100 }), null);
  assert.equal(calls, 0);
  const host = createControlledDockerHost({ endpoint: 'unix:///controlled/docker.sock', daemonIdentity: 'controlled-daemon-01', namespace: 'uc03g1', spawn });
  const facts = pinnedHostOf(host);
  assert.ok(facts);
  assert.equal(await callPinnedHost(facts, ['container', 'create', 'anything'], { timeoutMs: 100, maxOutputBytes: 100 }), null);
  assert.equal(await callPinnedHost({ ...facts }, ['info'], { timeoutMs: 100, maxOutputBytes: 100 }), null);
  assert.equal('spawn' in facts, false, 'raw credential-bearing transport stays private');
  assert.equal(calls, 0);
});

test('G1 lifetime: changed retained start permanently holds capability and fresh loading without issuer rewrites', async () => {
  const f = fixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    const host = await issueIsolatedDockerHost(undefined, { baseDir: f.config.selectedStore } as DurableStore, capability);
    const pinned = pinnedHostOf(host);
    assert.ok(pinned);
    const issued = readFileSync(join(f.config.authorityRoot, '05-issued.json'));
    f.facts.startedAt = '2026-12-09T02:03:04.000000Z';
    assert.equal(await pinned.verify(), 'provisioning-lifetime-held');
    assert.deepEqual(JSON.parse(readFileSync(join(f.config.authorityRoot, '06-held.json'), 'utf8')), { schema: 1, reason: 'original-lifetime-held', cause: 'original-verification-failed' });
    f.facts.startedAt = '2026-12-09T01:02:03.000000Z';
    assert.equal(await pinned.verify(), 'provisioning-lifetime-held');
    assert.equal('status' in (await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(f.config, f.transport))), true);
    assert.deepEqual(readFileSync(join(f.config.authorityRoot, '05-issued.json')), issued);
    assert.equal(f.calls.filter(args => args.includes('start')).length, 1);
  } finally {
    f.cleanup();
  }
});

for (const tail of ['Create', 'Start'] as const) {
  test(`G1 unknown-${tail}: lost reply retains the only original attempt and refuses any second binding`, async () => {
    const f = fixture();
    try {
      f.facts[`unknown${tail}`] = true;
      const operator = createControlledWorkspaceProvisioner(f.config, f.transport);
      assert.equal('status' in (await provisionWorkspace(operator)), true);
      const calls = f.calls.length;
      assert.equal('status' in (await provisionWorkspace(operator)), true);
      assert.equal('status' in (await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport))), true);
      assert.equal('status' in (await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(f.config, f.transport))), true);
      assert.equal(f.calls.length, calls, 'no retry, cleanup, replacement or observation-only enrollment');
      assert.equal(existsSync(join(f.config.authorityRoot, '05-issued.json')), false);
      assert.equal(existsSync(join(f.config.authorityRoot, tail === 'Create' ? '02-create-intent.json' : '04-start-intent.json')), true);
      assert.equal(f.calls.filter(args => args.includes('create')).length, 1);
      assert.equal(f.calls.filter(args => args.includes('start')).length, tail === 'Create' ? 0 : 1);
    } finally {
      f.cleanup();
    }
  });
}

test('G1 bindings: namespace/store/root copies and a second enrollment refuse without new Docker effects', async () => {
  const f = fixture();
  try {
    const cap = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in cap);
    const before = f.calls.length;
    const otherStore = join(f.root, 'other-store');
    mkdirSync(otherStore);
    for (const change of [{ namespace: 'other' }, { selectedStore: otherStore }]) {
      assert.equal('status' in (await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner({ ...f.config, ...change }, f.transport))), true);
    }
    assert.equal(pinnedHostOf(await issueIsolatedDockerHost(undefined, { baseDir: otherStore } as DurableStore, cap)), undefined);
    const copy = join(f.root, 'copied-authority');
    cpSync(f.config.authorityRoot, copy, { recursive: true });
    assert.equal('status' in (await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner({ ...f.config, authorityRoot: copy }, f.transport))), true);
    assert.equal('status' in (await provisionWorkspace(createControlledWorkspaceProvisioner({ ...f.config, authorityRoot: join(f.root, 'second-authority') }, f.transport))), true);
    assert.equal(f.calls.length, before);
  } finally {
    f.cleanup();
  }
});

test('G1 certificate: a changed authenticated peer irreversibly refuses the original host', async () => {
  const f = fixture();
  try {
    const cap = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in cap);
    const host = await issueIsolatedDockerHost(undefined, { baseDir: f.config.selectedStore } as DurableStore, cap);
    const pinned = pinnedHostOf(host);
    assert.ok(pinned);
    f.facts.peerChanged = true;
    assert.equal(await pinned.verify(), 'provisioning-lifetime-held');
    f.facts.peerChanged = false;
    assert.equal('status' in (await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(f.config, f.transport))), true);
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1);
  } finally {
    f.cleanup();
  }
});

test('G1 custody: broad private-key access is refused by actual OS protection checks before transport', async () => {
  const f = fixture();
  try {
    const cap = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in cap);
    const key = join(f.config.authorityRoot, 'client-key.pem');
    if (process.platform === 'win32') {
      const changed = spawnSync('icacls.exe', [key, '/grant', '*S-1-1-0:R'], { windowsHide: true, timeout: 5000 });
      assert.equal(changed.status, 0);
    } else chmodSync(key, 0o644);
    const before = f.calls.length;
    assert.equal('status' in (await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(f.config, f.transport))), true);
    assert.equal(f.calls.length, before);
  } finally {
    f.cleanup();
  }
});

test('G1 fresh-process: protected original issuance is loadable without a prior process registry', async () => {
  const f = fixture();
  try {
    assert.ok('kind' in (await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport))));
    const module = new URL('../../../src/foundation/docker-workspace-provisioning.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js'), import.meta.url).href;
    const hostModule = new URL('../../../src/foundation/docker-workspace-host.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js'), import.meta.url).href;
    const child = `
      import {readFileSync} from 'node:fs';
      import {join} from 'node:path';
      import {createControlledWorkspaceProvisioner,loadWorkspaceProvisioning} from ${JSON.stringify(module)};
      import {issueIsolatedDockerHost,pinnedHostOf} from ${JSON.stringify(hostModule)};
      const config=JSON.parse(process.argv[1]);
      const record=JSON.parse(readFileSync(join(config.authorityRoot,'05-issued.json'),'utf8')).data;
      const ok=stdout=>({exitCode:0,stdout,stderr:'',timedOut:false});
      const transport={generateMaterial:async()=>{throw Error('no generation')},authenticate:async()=>({server:record.material.server,client:record.material.client}),spawn:async(_command,args)=>{
        if(args.includes('info'))return ok(args[0]==='--host='+config.outerEndpoint?record.outer:record.inner);
        if(args.includes('image')&&args.includes('inspect'))return ok(config.preparedImage);
        if(args.includes('inspect'))return ok(JSON.stringify([{Id:record.id,Image:record.configuration.image,Config:record.configuration.config,HostConfig:record.configuration.host,Mounts:record.configuration.mounts,RestartCount:0,State:{Running:true,Status:'running',Restarting:false,Paused:false,Dead:false,StartedAt:record.lifetime.startedAt,Pid:record.lifetime.pid}}]));
        throw Error('effects forbidden');
      }};
      const cap=await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(config,transport));
      if(!('kind'in cap))process.exit(2);
      const host=await issueIsolatedDockerHost(undefined,{baseDir:config.selectedStore},cap);
      if(pinnedHostOf(host)?.tier!=='controlled')process.exit(3);
      console.log('FRESH_CONTROLLED_LOADED');
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', child, JSON.stringify(f.config)], { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 4096 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'FRESH_CONTROLLED_LOADED');
  } finally {
    f.cleanup();
  }
});

test('G1 readiness: one confirmed start can await bounded TLS readiness without repeating an effect', async () => {
  const f = fixture();
  try {
    f.facts.readyAfter = 2;
    assert.ok('kind' in (await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport))));
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1);
    assert.equal(f.calls.filter(args => args.includes('start')).length, 1);
  } finally {
    f.cleanup();
  }
});

test('G1 cached-image: an unknown offline image load cannot mint authority or retry any effect', async () => {
  const f = fixture();
  try {
    f.facts.unknownLoad = true;
    assert.equal('status' in (await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport))), true);
    const count = f.calls.length;
    assert.equal('status' in (await loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(f.config, f.transport))), true);
    assert.equal(f.calls.length, count);
    assert.equal(f.calls.filter(args => args.includes('load')).length, 1);
    assert.equal(existsSync(join(f.config.authorityRoot, '05-issued.json')), false);
  } finally {
    f.cleanup();
  }
});
