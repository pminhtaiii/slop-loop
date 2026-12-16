import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { text } from 'node:stream/consumers';

/** Native HTTP exposes 103 hints and keeps the explicit deadline even when execution takes longer than fetch's header timeout. */
export function executeRepair(url: URL, headers: Record<string, string>, body: string, signal: AbortSignal, admitted: (id: unknown) => void): Promise<{ status: number; text: () => Promise<string> }> {
  return new Promise<{ status: number; text: () => Promise<string> }>((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(url, { method: 'POST', headers: { ...headers, 'x-studio-progress': '1' }, signal }, res => {
      resolve({ status: res.statusCode ?? 502, text: () => text(res) });
    });
    req.on('information', info => {
      const id = info.headers['x-experiment-id'];
      if (info.statusCode === 103 && id) admitted(id);
    });
    req.on('error', reject);
    req.end(body);
  });
}
