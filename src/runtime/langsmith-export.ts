/** Bounded export handoff. Production HTTP and response cleanup run only in the dedicated worker. */
import { Worker } from 'node:worker_threads';
import { resolveTraceUrl } from './langsmith-links.ts';

export type ExportResult = boolean | string | undefined;
export type ExportRequest = (metadata?: object, linkId?: string, expires?: number, signal?: AbortSignal) => Promise<ExportResult>;
export interface WorkerExportOptions {
  /** Trusted offline fixture entry; closures are never serialized into a worker. */
  readonly workerUrl?: URL;
  readonly onAccepted?: (run: { readonly id: string; readonly name: string }) => void;
}

/** Controlled transport seam. Production callers use createWorkerExporter instead. */
export function createTransportExporter(key: string, transport: (request: Request) => Promise<Response>): ExportRequest {
  let outstanding = 0;
  return (metadata, linkId, expires, signal) => {
    if (outstanding >= 64 || (expires !== undefined && expires <= Date.now()) || signal?.aborted) return Promise.resolve(false);
    outstanding++;
    return new Promise<ExportResult>(resolve => {
      const controller = new AbortController();
      let settled = false;
      const finish = (value: ExportResult) => {
        if (settled) return;
        settled = true;
        outstanding--;
        clearTimeout(deadline);
        signal?.removeEventListener('abort', abort);
        resolve(value);
      };
      const abort = () => {
        finish(false);
        controller.abort();
      };
      const deadline = setTimeout(abort, expires === undefined ? 2000 : Math.max(0, expires - Date.now()));
      deadline.unref();
      signal?.addEventListener('abort', abort, { once: true });
      void (async () => {
        try {
          const runs = 'https://api.smith.langchain.com/runs';
          const response = await transport(
            new Request(linkId ? `${runs}/${linkId}` : runs, {
              ...(linkId ? { method: 'GET' } : { method: 'POST', body: JSON.stringify(metadata) }),
              signal: controller.signal,
              redirect: 'error',
              headers: linkId ? { 'x-api-key': key } : { 'content-type': 'application/json', 'x-api-key': key },
            }),
          );
          if (linkId && response.ok && response.body && !settled) {
            const chunks: Uint8Array[] = [];
            let bytes = 0;
            for await (const chunk of response.body) {
              bytes += chunk.length;
              if (settled || bytes > 65536) {
                abort();
                return;
              }
              chunks.push(chunk);
            }
            if (!settled) finish(resolveTraceUrl(JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))), linkId));
          } else {
            await response.body?.cancel();
            finish(response.ok && !controller.signal.aborted);
          }
        } catch {
          // Collector failure drops this export and never escapes into the workflow.
          finish(false);
        }
      })();
    });
  };
}

/** At most 64 queued or running requests. Worker startup and queue time count toward the two-second deadline. */
export function createWorkerExporter(key: string, options: WorkerExportOptions = {}): ExportRequest {
  let worker: Worker | undefined;
  let sequence = 0;
  const pending = new Map<number, { finish: (result: ExportResult) => void }>();
  const fail = (failed: Worker) => {
    if (worker !== failed) return;
    worker = undefined;
    for (const item of pending.values()) item.finish(false);
    void failed.terminate();
  };
  return (metadata, linkId) => {
    if (pending.size >= 64) return Promise.resolve(false);
    const expires = Date.now() + 2000;
    if (!worker) {
      try {
        worker = new Worker(options.workerUrl ?? new URL(import.meta.url.endsWith('.ts') ? './langsmith-worker.ts' : './langsmith-worker.js', import.meta.url), {
          workerData: { key, production: !options.workerUrl },
          env: {},
          execArgv: [],
          stdout: true,
          stderr: true,
        });
        const current = worker;
        current.on('error', () => fail(current));
        current.on('exit', () => fail(current));
        current.on('message', (message: unknown) => {
          if (worker !== current || !message || typeof message !== 'object' || !('id' in message) || typeof message.id !== 'number' || !('result' in message)) return;
          const result = message.result;
          if (typeof result === 'boolean' || typeof result === 'string' || result === undefined) pending.get(message.id)?.finish(result);
        });
        current.unref();
      } catch {
        // Worker startup is optional infrastructure; a later export may try again.
        return Promise.resolve(false);
      }
    }
    const current = worker;
    const id = ++sequence;
    return new Promise<ExportResult>(resolve => {
      const deadline = setTimeout(
        () => {
          pending.get(id)?.finish(false);
          try {
            current.postMessage({ cancel: id });
          } catch {
            fail(current);
          }
        },
        Math.max(0, expires - Date.now()),
      );
      deadline.unref();
      pending.set(id, {
        finish: result => {
          clearTimeout(deadline);
          pending.delete(id);
          resolve(Date.now() < expires ? result : false);
        },
      });
      try {
        current.postMessage({ id, metadata, linkId, expires });
      } catch {
        fail(current);
      }
    });
  };
}
