import assert from 'node:assert/strict';
import test from 'node:test';
import { SNAPSHOT_SCRIPT, parseSnapshotEntries } from '../../../src/foundation/docker-controller-argv.ts';
import { measureRepositoryVolume } from '../../../src/foundation/docker-repository-measurement.ts';
import type { DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';

const PROFILE: DockerProfile = {
  profileId: 'measurement',
  image: 'runtime',
  imageDigest: `sha256:${'1'.repeat(64)}`,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  mounts: [],
  limits: { timeoutMs: 1000, maxOutputBytes: 4096, maxMemoryBytes: 268435456, maxCpuCores: 1, maxPids: 32 },
};
const OPTIONS = { timeoutMs: 1000, maxOutputBytes: 4096 };

for (const empty of [false, true]) {
  test(`controlled container measurement preserves a complete ${empty ? 'empty' : 'nested'} tree`, async () => {
    const docker = createVolumeSpawn();
    const files = new Map<string, Buffer>(
      empty
        ? []
        : [
            ['root.bin', Buffer.from([0, 255, 1])],
            ['src/pkg/a.py', Buffer.from('a')],
            ['src/pkg/b.py', Buffer.alloc(0)],
            ['src/other/c.py', Buffer.from('c')],
          ],
    );
    docker.volumes.set('fixture', files);
    const before = [...files].map(([path, bytes]) => [path, Buffer.from(bytes)]);
    const snapshot = await measureRepositoryVolume('fixture', PROFILE, docker.spawn, async (spec, options) => {
      const created = await docker.spawn('docker', ['container', 'create', '--mount=type=volume,source=fixture,target=/workspace/repo,readonly,volume-nocopy', ...spec.tail], OPTIONS);
      const id = created.stdout.trim();
      const result = await docker.spawn('docker', ['container', 'start', '--attach', id], options);
      assert.deepEqual(JSON.parse(result.stdout), {
        version: 1,
        complete: true,
        entries: empty
          ? []
          : [
              { path: 'root.bin', kind: 'regular', content: 'AP8B' },
              { path: 'src', kind: 'directory' },
              { path: 'src/pkg', kind: 'directory' },
              { path: 'src/pkg/a.py', kind: 'regular', content: 'YQ==' },
              { path: 'src/pkg/b.py', kind: 'regular', content: '' },
              { path: 'src/other', kind: 'directory' },
              { path: 'src/other/c.py', kind: 'regular', content: 'Yw==' },
            ],
      });
      assert.equal((await docker.spawn('docker', ['container', 'wait', id], OPTIONS)).stdout, '0\n');
      return result;
    });
    assert.deepEqual(
      snapshot.entries.map(entry => [entry.path, entry.content]),
      [...files].sort(([a], [b]) => a.localeCompare(b)),
    );
    assert.deepEqual([...files], before);
  });
}

test('controlled legacy run snapshot retains its file-only response shape', async () => {
  const docker = createVolumeSpawn();
  docker.volumes.set('fixture', new Map([['src/pkg/a.py', Buffer.from('a')]]));
  const result = await docker.spawn('docker', ['run', '--mount=type=volume,source=fixture,target=/workspace/repo', 'python3', '-c', 'legacy snapshot'], OPTIONS);
  assert.deepEqual(JSON.parse(result.stdout), { entries: [{ path: 'src/pkg/a.py', content: 'YQ==' }] });
});

test('controlled container snapshot reaches the legacy parser with file-only nested entries', async () => {
  const docker = createVolumeSpawn();
  const files = new Map([
    ['src/pkg/a.py', Buffer.from('a')],
    ['src/pkg/b.py', Buffer.alloc(0)],
  ]);
  docker.volumes.set('fixture', files);
  const before = [...files].map(([path, bytes]) => [path, Buffer.from(bytes)]);
  const created = await docker.spawn('docker', ['container', 'create', '--mount=type=volume,source=fixture,target=/workspace/repo,readonly', 'python3', '-c', SNAPSHOT_SCRIPT], OPTIONS);
  const id = created.stdout.trim();
  const result = await docker.spawn('docker', ['container', 'start', '--attach', id], OPTIONS);
  assert.deepEqual(
    parseSnapshotEntries(result.stdout).map(entry => [entry.path, entry.content]),
    [...files],
  );
  assert.deepEqual(JSON.parse(result.stdout), {
    entries: [
      { path: 'src/pkg/a.py', content: 'YQ==' },
      { path: 'src/pkg/b.py', content: '' },
    ],
  });
  assert.deepEqual([...files], before);
});
