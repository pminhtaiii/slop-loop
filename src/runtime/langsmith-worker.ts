/** Worker-only owner of collector HTTP, deadlines, abort cleanup and private lookup. */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createTransportExporter } from './langsmith-export.ts';

/** Trusted offline fixtures may supply their own transport inside this worker. */
export function serveLangSmithWorker(transport: (request: Request) => Promise<Response>): void {
  const port = parentPort;
  const configuration: unknown = workerData;
  if (!port || !configuration || typeof configuration !== 'object' || !('key' in configuration) || typeof configuration.key !== 'string') return;
  const request = createTransportExporter(configuration.key, transport);
  const active = new Map<number, AbortController>();
  port.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    if ('cancel' in message && typeof message.cancel === 'number') {
      active.get(message.cancel)?.abort();
      return;
    }
    if (!('id' in message) || typeof message.id !== 'number' || !Number.isSafeInteger(message.id) || active.has(message.id) || !('expires' in message) || typeof message.expires !== 'number') return;
    const { id, expires } = message;
    const metadata = 'metadata' in message && message.metadata && typeof message.metadata === 'object' ? message.metadata : undefined;
    const linkId = 'linkId' in message && typeof message.linkId === 'string' && /^[0-9a-f-]{36}$/.test(message.linkId) ? message.linkId : undefined;
    if (!metadata && !linkId) return;
    const controller = new AbortController();
    active.set(id, controller);
    void request(metadata, linkId, expires, controller.signal).then(result => {
      active.delete(id);
      port.postMessage({ id, result });
    });
  });
}

// Fixture entries import the server and install a fake before starting it.
if (!isMainThread && workerData?.production === true) serveLangSmithWorker(fetch);
