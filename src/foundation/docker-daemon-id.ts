import { get as localGet, type IncomingMessage } from 'node:http';
import { get as tlsGet } from 'node:https';
import { join } from 'node:path';
import { privateBytes } from './docker-workspace-provisioning-records.ts';
import type { WorkspaceProvisionerConfig } from './docker-workspace-provisioning.ts';

export function prefix(config: WorkspaceProvisionerConfig): readonly string[] {
  const root = config.authorityRoot;
  return [`--host=${config.endpoint}`, '--tlsverify', `--tlscacert=${join(root, 'ca.pem')}`, `--tlscert=${join(root, 'client.pem')}`, `--tlskey=${join(root, 'client-key.pem')}`];
}

export function checkedDaemonId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9:-]{8,128}$/u.test(value)) throw Error('original-provisioning-unverified');
  return value;
}

// Each custody observation opens a fresh connection. Never use the default Docker context or follow a redirect.
export async function readDaemonId(endpoint: string, root: string, deadline = performance.now() + 30000): Promise<string> {
  const remaining = Math.ceil(Math.min(30000, deadline - performance.now()));
  if (remaining <= 0) throw Error('docker-info-expired');
  const signal = AbortSignal.timeout(remaining);
  const options = { path: '/info', agent: false as const, signal };
  const port = Number(/^tcp:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(endpoint)?.[1]);
  const socketPath = /^(?:npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9._-]{1,128}|unix:\/\/\/[A-Za-z0-9._/-]{1,512})$/u.test(endpoint) ? endpoint.slice(endpoint.indexOf('://') + 3) : undefined;
  if (!socketPath && (!port || port > 65535)) throw Error('docker-info-endpoint');
  const [ca, cert, key] = socketPath ? [] : await Promise.all(['ca.pem', 'client.pem', 'client-key.pem'].map(name => privateBytes(root, name)));
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = socketPath ? localGet({ ...options, socketPath }, resolve) : tlsGet({ ...options, host: '127.0.0.1', port, ca, cert, key, rejectUnauthorized: true, minVersion: 'TLSv1.2' }, resolve);
    req.once('error', reject);
  });
  try {
    if (response.statusCode !== 200) throw Error('docker-info-unavailable');
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response) {
      if (!Buffer.isBuffer(chunk) || (bytes += chunk.length) > 128 * 1024) throw Error('docker-info-invalid');
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return checkedDaemonId(body && typeof body === 'object' && 'ID' in body && body.ID);
  } finally {
    response.destroy();
  }
}
