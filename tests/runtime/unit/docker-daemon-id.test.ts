import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readDaemonId } from '../../../src/foundation/docker-daemon-id.ts';

test('reads fresh Docker identity from the pinned local endpoint and refuses invalid or late replies', async () => {
  const name = randomUUID();
  const endpoint = process.platform === 'win32' ? 'npipe:////./pipe/' + name : 'unix://' + join(tmpdir(), name);
  const requests: string[] = [];
  let status = 200,
    id = 'first-daemon';
  const server = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    if (status) res.writeHead(status).end(JSON.stringify({ ID: id }));
  });
  server.listen(endpoint.slice(endpoint.indexOf('://') + 3));
  await once(server, 'listening');
  try {
    const read = () => readDaemonId(endpoint, '', performance.now() + 3000);
    assert.equal(await read(), id);
    id = 'second-daemon';
    assert.equal(await read(), id);
    status = 403;
    await assert.rejects(read);
    status = 200;
    id = 'bad id';
    await assert.rejects(read);
    id = 'a'.repeat(140000);
    await assert.rejects(read);
    status = 0;
    await assert.rejects(readDaemonId(endpoint, '', performance.now() + 200));
    await assert.rejects(readDaemonId(endpoint, '', performance.now() - 1));
    assert.deepEqual(requests, Array(6).fill('GET /info'));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
