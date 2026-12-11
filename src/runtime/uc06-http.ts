import type { ServiceResult } from './evaluation-service-types.ts';

/** Bounded UC-06 review port exposed at `POST /api/uc06/review` through an admitted UC-03 host. */
export interface ConsoleUc06Port {
  runReview(input: unknown): Promise<ServiceResult<unknown>> | ServiceResult<unknown>;
}

export interface ConsoleUc06RouteDeps {
  readonly mutationAllowed: () => boolean;
  readonly readBody: () => Promise<Readonly<{ value: Record<string, unknown> }> | null>;
  readonly respond: (run: () => ServiceResult<unknown> | Promise<ServiceResult<unknown>>) => Promise<void>;
  readonly send: (status: number, body: { ok: false; error: string }) => void;
  readonly serial: <T>(task: () => Promise<T>) => Promise<T>;
}

export async function dispatchConsoleUc06Route(segments: readonly string[], method: string, uc06: ConsoleUc06Port | undefined, deps: ConsoleUc06RouteDeps): Promise<boolean> {
  if (segments.length !== 3 || segments[1] !== 'uc06' || segments[2] !== 'review') return false;
  if (method !== 'POST') {
    deps.send(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
    return true;
  }
  if (!deps.mutationAllowed()) return true;
  if (!uc06) {
    deps.send(503, { ok: false, error: 'REVIEW_ROUTE_UNCONFIGURED' });
    return true;
  }
  const body = await deps.readBody();
  if (body === null) return true;
  await deps.respond(() => deps.serial(async () => uc06.runReview(body.value)));
  return true;
}
