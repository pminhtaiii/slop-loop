import { REPAIR_PROGRESS_TYPE } from './repair-progress.ts';
import { executeRepair, readProgress } from './workspace-ui-repair-request.ts';

/** Preserve the selected transport and deadline. Fetch hides early hints, so negotiate framed admission. */
export async function observeExecution(
  owner: typeof fetch | undefined,
  url: URL,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
  admitted: Parameters<typeof readProgress>[1],
): ReturnType<typeof executeRepair> {
  const turnHeaders = { ...headers, 'x-studio-turns': '1' };
  if (!owner || owner === globalThis.fetch) return executeRepair(url, turnHeaders, body, signal, admitted);
  const response = await owner(url.href, {
    method: 'POST',
    body,
    signal,
    redirect: 'error',
    headers: { ...turnHeaders, 'x-studio-progress': '1', 'x-studio-milestones': '1', 'x-studio-previews': '1', 'x-studio-framed-admission': '1' },
  });
  if (response.status !== 200 || response.headers.get('content-type') !== REPAIR_PROGRESS_TYPE || !response.body) return response;
  return readProgress(response.body.pipeThrough(new TextDecoderStream()), admitted);
}
