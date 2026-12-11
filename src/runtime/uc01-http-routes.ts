import type { ConsoleUc01Port } from './console-server.ts';
import type { ServiceFailure, ServiceResult } from './evaluation-service-types.ts';

export async function dispatchConsoleUc01Route(
  segments: readonly string[],
  method: string,
  uc01: ConsoleUc01Port | undefined,
  deps: {
    safeId: (value: string | undefined) => string | undefined;
    readAllowed: () => boolean;
    mutationAllowed: () => boolean;
    readBody: () => Promise<Readonly<{ value: Record<string, unknown> }> | null>;
    respond: (run: () => ServiceResult<unknown> | Promise<ServiceResult<unknown>>) => Promise<void>;
    send: (status: number, body: { ok: false; error: string }) => void;
    serial: <T>(task: () => Promise<T>) => Promise<T>;
  },
): Promise<boolean> {
  const isCollectionRoute = segments.length === 3;
  const isItemRoute = segments.length === 4;
  const isAnswersRoute = segments.length === 5 && segments[4] === 'answers';
  if (segments[1] !== 'uc01' || segments[2] !== 'triage' || (!isCollectionRoute && !isItemRoute && !isAnswersRoute)) return false;
  if (!uc01) {
    deps.send(503, { ok: false, error: 'UC01_UNAVAILABLE' });
    return true;
  }
  if (isCollectionRoute) {
    if (!deps.mutationAllowed()) return true;
    const body = await deps.readBody();
    if (body === null) return true;
    await deps.respond(() => deps.serial(async () => uc01.startTriage(body.value)));
    return true;
  }
  const id = deps.safeId(segments[3]);
  if (!id) {
    deps.send(400, { ok: false, error: 'INVALID_ID' });
    return true;
  }
  if (isItemRoute) {
    if (method !== 'GET') {
      deps.send(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
      return true;
    }
    if (!deps.readAllowed()) return true;
    await deps.respond(() => uc01.getTriage(id));
    return true;
  }
  if (!deps.mutationAllowed()) return true;
  const body = await deps.readBody();
  if (body === null) return true;
  await deps.respond(() => deps.serial(async () => uc01.answerTriage({ ...body.value, id })));
  return true;
  void (undefined as ServiceFailure | undefined);
}
