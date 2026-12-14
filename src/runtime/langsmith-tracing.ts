import { randomUUID } from 'node:crypto';

type Trace = <Result>(operation: () => Promise<Result>) => Promise<Result>;

export function createLangSmithTracer(
  settings: Readonly<Record<string, string | undefined>>,
  transport: (request: Request) => Promise<Response> = fetch,
): Trace {
  const key = settings.EVALUATION_LANGSMITH_API_KEY?.trim();
  const project = settings.EVALUATION_LANGSMITH_PROJECT;
  if (settings.EVALUATION_LANGSMITH_TRACING !== 'true' || !key || !/^[!-~]+$/.test(key) ||
      !project || !/^[A-Za-z0-9_-]{1,64}$/.test(project)) {
    return operation => operation();
  }
  const send = async (start: number, outcome: 'success' | 'failure') => {
    const request = new Request('https://api.smith.langchain.com/runs', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({
        id: randomUUID(),
        name: 'evaluation',
        run_type: 'chain',
        session_name: project,
        start_time: new Date(start).toISOString(),
        end_time: new Date(Math.max(start, Date.now())).toISOString(),
        inputs: {},
        outputs: { outcome },
      }),
    });
    const response = await transport(request);
    await response.body?.cancel();
  };

  return async operation => {
    const start = Date.now();
    let succeeded = false;
    try {
      const result = await operation();
      succeeded = true;
      return result;
    } finally {
      void send(start, succeeded ? 'success' : 'failure').catch(() => undefined);
    }
  };
}
