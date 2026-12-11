/**
 * C01 trusted-host issuer over a synthetic controlled substrate: the isolated verification runs unchanged, but every
 * host it mints here stays `controlled`. No real Docker, credential or provisioning dossier is read.
 */
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import test from 'node:test';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { pinnedDockerSpawn, structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import {
  createControlledDockerHost,
  declareControlledWorkspaceSpawn,
  issueControlledIsolatedHost,
  issueIsolatedDockerHost,
  pinnedHostOf,
  provisioningReferenceOf,
  workspaceHostProvider,
  type TrustedDockerHost,
} from '../../../src/foundation/docker-workspace-host.ts';
import type { DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
import { initializeWorkspaceAuthority, type WorkspaceAuthorityBinding, type WorkspaceRecipientHandle } from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import type { DurableStore } from '../../../src/persistence/store.ts';
import { FIXTURE_IMAGE, BINDING, openStore, removeFixture, seedFixture } from '../support/uc03/workspace-operation-authority-child.ts';

const OUTER = 'unix:///run/uc03-outer/docker.sock';
const CONTAINER = 'c'.repeat(64);
const STARTED = '2026-12-09T01:02:03.456789Z';
const DAEMON = 'isolated-daemon-0001';
const ENDPOINT = 'tcp://127.0.0.1:23760';
const TLS = { caCert: '/synthetic/uc03/ca.pem', clientCert: '/synthetic/uc03/cert.pem', clientKey: '/synthetic/uc03/key.pem' };
const REFERENCE = provisioningReferenceOf({ endpoint: OUTER, containerId: CONTAINER, startedAt: STARTED });
const PROFILE: DockerProfile = {
  profileId: FIXTURE_IMAGE.label,
  image: FIXTURE_IMAGE.base,
  imageDigest: FIXTURE_IMAGE.imageId,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 60_000, maxMemoryBytes: 536_870_912, maxCpuCores: 1, maxPids: 64, maxOutputBytes: 65_536 },
  mounts: [],
};

interface Facts {
  startedAt: string;
  running: boolean;
  privileged: boolean;
  mounts: { Type: string }[];
  binds: string[] | null;
  hostIp: string;
  label: string;
  env: string[];
  restart: string;
  daemon: string;
  containers: string[];
  volumes: string[];
  labelled: string[];
}

/** Synthetic outer + inner daemons; records every argv so tests prove read-only issuance. */
function substrate(overrides: Partial<Facts> = {}) {
  const facts: Facts = {
    startedAt: STARTED,
    running: true,
    privileged: true,
    mounts: [{ Type: 'volume' }, { Type: 'volume' }],
    binds: null,
    hostIp: '127.0.0.1',
    label: 'uc03iso',
    env: ['PATH=/usr/bin', 'DOCKER_TLS_CERTDIR=/certs'],
    restart: 'no',
    daemon: DAEMON,
    containers: ['uc03iso-anchor-01234567-89ab-cdef-0123-456789abcdef'],
    volumes: ['repo-volume'],
    labelled: ['repo-volume'],
    ...overrides,
  };
  const calls: string[][] = [];
  const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
  const spawn: StructuredSpawn = async (command, args) => {
    assert.equal(command, 'docker');
    calls.push([...args]);
    if (args[0] === `--host=${OUTER}`) {
      assert.deepEqual(args.slice(1), ['container', 'inspect', CONTAINER]);
      const item = {
        Id: CONTAINER,
        State: { Running: facts.running, Status: facts.running ? 'running' : 'exited', Restarting: false, Paused: false, StartedAt: facts.startedAt, Pid: 4242 },
        Mounts: facts.mounts,
        HostConfig: { Privileged: facts.privileged, Binds: facts.binds, PortBindings: { '2376/tcp': [{ HostIp: facts.hostIp, HostPort: '23760' }] }, RestartPolicy: { Name: facts.restart } },
        Config: { Labels: { 'uc03.namespace': facts.label }, Env: facts.env },
      };
      return ok(JSON.stringify([item]));
    }
    assert.deepEqual(args.slice(0, 5), [`--host=${ENDPOINT}`, '--tlsverify', `--tlscacert=${TLS.caCert}`, `--tlscert=${TLS.clientCert}`, `--tlskey=${TLS.clientKey}`]);
    const rest = args.slice(5).join(' ');
    if (rest === 'info --format {{.ID}}') return ok(`${facts.daemon}\n`);
    if (rest === 'container ls --all --no-trunc --format {{.Names}}') return ok(facts.containers.map(name => `${name}\n`).join(''));
    if (rest === 'volume ls --format {{.Name}}') return ok(facts.volumes.map(name => `${name}\n`).join(''));
    if (rest === 'volume ls --filter label=uc03.lifecycle --format {{.Name}}') return ok(facts.labelled.map(name => `${name}\n`).join(''));
    return { exitCode: 125, stdout: '', stderr: 'unsupported', timedOut: false };
  };
  return { spawn, calls, facts };
}

function configFor(store: DurableStore, change: Record<string, unknown> = {}) {
  return {
    endpoint: ENDPOINT,
    daemonIdentity: DAEMON,
    namespace: 'uc03iso',
    selectedStore: store.baseDir,
    provisioningReference: REFERENCE,
    tls: TLS,
    provisioning: { endpoint: OUTER, containerId: CONTAINER },
    ...change,
  };
}

const MUTATING = /\b(?:create|start|rm|run|kill|stop|exec|prune)\b/u;

async function withStore(fn: (store: DurableStore) => Promise<void>): Promise<void> {
  const root = await seedFixture();
  try {
    await fn(openStore(root));
  } finally {
    removeFixture(root);
  }
}

test('C01 positive: verified isolated provisioning mints a pinned host bound to lifetime and store, and stays controlled', async () => {
  await withStore(async store => {
    const docker = substrate();
    const host = await issueControlledIsolatedHost(configFor(store), store, docker.spawn);
    assert.equal((host as TrustedDockerHost).tier, 'controlled');
    const pinned = pinnedHostOf(host);
    assert.ok(pinned);
    assert.equal(pinned.lifetime, REFERENCE);
    assert.equal(pinned.store, realpathSync(store.baseDir));
    assert.equal(pinned.endpoint, ENDPOINT);
    assert.equal(await pinned.verify(), null);
    // Issuance and verification are read-only observations through explicit endpoints.
    assert.ok(
      docker.calls.every(
        args =>
          args[0]?.startsWith('--host=') &&
          !MUTATING.test(
            args
              .slice(1)
              .filter(a => !a.startsWith('--'))
              .join(' '),
          ),
      ),
    );
    assert.equal(pinnedHostOf({ ...(host as object) }), undefined, 'a copied host is not authentic');
  });
});

const NEGATIVES: readonly (readonly [string, Partial<Facts>, string])[] = [
  ['restarted provisioning (different lifetime)', { startedAt: '2026-12-09T05:00:00Z' }, 'provisioning-lifetime-mismatch'],
  ['stopped provisioning', { running: false }, 'provisioning-not-running'],
  ['unprivileged provisioning', { privileged: false }, 'provisioning-not-isolated'],
  ['host bind mount', { mounts: [{ Type: 'bind' }] }, 'provisioning-not-isolated'],
  ['host binds', { binds: ['/home:/home'] }, 'provisioning-not-isolated'],
  ['non-loopback publication', { hostIp: '0.0.0.0' }, 'provisioning-endpoint-unpinned'],
  ['auto-restart policy', { restart: 'always' }, 'provisioning-endpoint-unpinned'],
  ['foreign namespace label', { label: 'other' }, 'provisioning-identity-mismatch'],
  ['no daemon TLS', { env: ['PATH=/usr/bin'] }, 'provisioning-identity-mismatch'],
  ['replaced inner daemon', { daemon: 'other-daemon-0002' }, 'daemon-identity-unverified'],
  ['foreign container', { containers: ['someone-else'] }, 'foreign-resources'],
  ['unlabelled volume', { volumes: ['repo-volume', 'stray'] }, 'foreign-resources'],
];

for (const [label, change, reason] of NEGATIVES) {
  test(`C01 negative: ${label} refuses without minting a host or any effect`, async () => {
    await withStore(async store => {
      const docker = substrate(change);
      assert.deepEqual(await issueControlledIsolatedHost(configFor(store), store, docker.spawn), { status: 'unavailable', reason });
      assert.ok(
        docker.calls.every(
          args =>
            !MUTATING.test(
              args
                .slice(1)
                .filter(a => !a.startsWith('--'))
                .join(' '),
            ),
        ),
      );
    });
  });
}

test('C01 negative: config, store and spawn facts refuse before any Docker call', async () => {
  await withStore(async store => {
    const docker = substrate();
    const refused = (reason: string) => ({ status: 'refused', reason });
    for (const change of [
      { tls: undefined },
      { provisioning: undefined },
      { endpoint: 'tcp://10.0.0.5:23760' },
      { provisioning: { endpoint: 'tcp://127.0.0.1:2375', containerId: CONTAINER } },
      { provisioning: { endpoint: OUTER, containerId: 'short' } },
      { exclusive: true },
    ]) {
      assert.deepEqual(await issueControlledIsolatedHost(configFor(store, change), store, docker.spawn), refused('isolated-config-invalid'));
    }
    assert.deepEqual(await issueControlledIsolatedHost(configFor(store, { selectedStore: `${store.baseDir}-other` }), store, docker.spawn), refused('selected-store-mismatch'));
    for (const real of [structuredSpawn, pinnedDockerSpawn]) assert.deepEqual(await issueControlledIsolatedHost(configFor(store), store, real), refused('controlled-spawn-required'));
    assert.deepEqual(await issueIsolatedDockerHost({ ...configFor(store), provisioning: undefined }, store), refused('isolated-config-invalid'));
    assert.equal(docker.calls.length, 0);
    assert.throws(() => createControlledDockerHost({ endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03iso', spawn: pinnedDockerSpawn }), /CONTROLLED_HOST_REQUIRES_CONTROLLED_SPAWN/u);
  });
});

test('C01 lifetime: a provisioning restart after issuance refuses every later operation and holds no effect', async () => {
  await withStore(async store => {
    const docker = substrate();
    const host = await issueControlledIsolatedHost(configFor(store), store, docker.spawn);
    const pinned = pinnedHostOf(host);
    assert.ok(pinned);
    docker.facts.startedAt = '2026-12-09T06:00:00Z';
    assert.equal(await pinned.verify(), 'provisioning-lifetime-mismatch');
    docker.facts.startedAt = STARTED;
    docker.facts.daemon = 'replacement-daemon-03';
    assert.equal(await pinned.verify(), 'daemon-identity-unverified');
  });
});

test('C01 binding: the lifecycle refuses a host issued for another store and binds its journal to the issued lifetime', async () => {
  await withStore(async store => {
    const binding: WorkspaceAuthorityBinding = { ...BINDING, daemon: { endpoint: ENDPOINT, identity: DAEMON } };
    const init = await initializeWorkspaceAuthority(store, binding);
    assert.equal(init.status, 'committed');
    const recipient = (init as { handle: WorkspaceRecipientHandle }).handle;
    const docker = substrate();
    const host = await issueControlledIsolatedHost(configFor(store), store, docker.spawn);
    const lifecycle = await createDockerOwnedLifecycle({ store, binding, recipient, host: host as TrustedDockerHost, profile: PROFILE });
    assert.ok(isDockerOwnedLifecycle(lifecycle));
    await withStore(async other => {
      const foreign = await issueControlledIsolatedHost(configFor(other), other, substrate().spawn);
      assert.deepEqual(await createDockerOwnedLifecycle({ store, binding, recipient, host: foreign as TrustedDockerHost, profile: PROFILE }), { status: 'refused', reason: 'foreign-store' });
    });
  });
});

test('C01 runtime selection: only a declared controlled spawn or the default production route can supply a host', async () => {
  await withStore(async store => {
    const declared = declareControlledWorkspaceSpawn(substrate().spawn, { endpoint: 'unix:///run/uc03-controlled.sock', daemonIdentity: 'controlled-daemon-01', namespace: 'uc03c' });
    const controlled = await workspaceHostProvider(declared, undefined)(store);
    assert.equal(pinnedHostOf(controlled)?.tier, 'controlled');
    assert.deepEqual(await workspaceHostProvider(substrate().spawn, configFor(store) as never)(store), { status: 'refused', reason: 'undeclared-controlled-spawn' });
    assert.deepEqual(await workspaceHostProvider(undefined, undefined)(store), { status: 'unavailable', reason: 'host-unconfigured' });
    assert.deepEqual(await workspaceHostProvider(structuredSpawn, undefined)(store), { status: 'unavailable', reason: 'host-unconfigured' });
    assert.throws(() => declareControlledWorkspaceSpawn(structuredSpawn, { endpoint: 'unix:///run/x.sock', daemonIdentity: 'controlled-daemon-01', namespace: 'uc03c' }), /CONTROLLED_HOST_REQUIRES/u);
  });
});

test('C01 production configuration and copied provisioning facts grant no host authority', async () => {
  await withStore(async store => {
    const result = await issueIsolatedDockerHost(configFor(store), store);
    assert.deepEqual(result, { status: 'unavailable', reason: 'trusted-provisioning-required' });
    assert.equal(pinnedHostOf(result), undefined);
    assert.deepEqual(await workspaceHostProvider(undefined, configFor(store) as never)(store), result);
  });
});
