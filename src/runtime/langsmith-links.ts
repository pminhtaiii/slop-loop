const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const origin = 'https://smith.langchain.com';
export const privateTraceUrl = new RegExp(`^https://smith\\.langchain\\.com/o/${uuid}/projects/p/${uuid}/r/(${uuid})(?:\\?poll=true)?$`);

export function resolveTraceUrl(run: unknown, id: string): string | undefined {
  if (!run || typeof run !== 'object' || !('id' in run) || run.id !== id || !('app_path' in run) || typeof run.app_path !== 'string') return;
  if (('trace_id' in run && run.trace_id !== id) || ('parent_run_id' in run && run.parent_run_id !== null)) return;
  const url = run.app_path.startsWith('/') ? origin + run.app_path : run.app_path;
  return privateTraceUrl.exec(url)?.[1] === id ? url : undefined;
}
