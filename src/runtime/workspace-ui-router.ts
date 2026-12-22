/** Select one terminal workspace destination after request admission; never retry another owner. */
import { matchWorkspaceRoute } from './workspace-ui-routes.ts';

type WorkspaceDestination =
  | { readonly kind: 'page' | 'local' }
  | { readonly kind: 'conversation'; readonly workflow: 'questions' | 'repair' | 'triage' }
  | { readonly kind: 'proxy'; readonly path?: string; readonly operatorToken: boolean }
  | { readonly kind: 'error'; readonly status: number; readonly code: string; readonly message: string };

export function selectWorkspaceDestination(method: string, path: string, hasTarget: boolean): WorkspaceDestination {
  if ((method === 'GET' || method === 'HEAD') && path === '/conversation/triage') return { kind: 'conversation', workflow: 'triage' };
  if ((method === 'GET' || method === 'HEAD') && (path === '/workspace' || path === '/index.html')) return { kind: 'page' };
  if ((method === 'GET' || method === 'HEAD') && (path === '/' || path === '/conversation' || path === '/conversation/questions' || path === '/conversation/repair')) {
    return { kind: 'conversation', workflow: path === '/conversation/repair' ? 'repair' : 'questions' };
  }
  const route = matchWorkspaceRoute(method, path);
  if (route?.name === 'review' && hasTarget) return { kind: 'proxy', operatorToken: true };
  if (path.startsWith('/api/uc06/') || path.startsWith('/api/uc04/') || path.startsWith('/api/activity/') || path.startsWith('/api/conversations/')) return { kind: 'local' };
  if (path === '/classic') {
    if (method !== 'GET' && method !== 'HEAD') return { kind: 'error', status: 405, code: 'METHOD_NOT_ALLOWED', message: 'Classic document navigation accepts GET or HEAD.' };
    if (!hasTarget) return { kind: 'error', status: 404, code: 'CLASSIC_UNAVAILABLE', message: 'Classic console requires --target or --host.' };
    return { kind: 'proxy', path: '/', operatorToken: false };
  }
  if (path.startsWith('/api/')) {
    if (!hasTarget) return { kind: 'error', status: 503, code: 'UPSTREAM_UNCONFIGURED', message: 'UC-03 console target not configured; use UC-06 Review or UC-04 Recovery.' };
    return { kind: 'proxy', operatorToken: true };
  }
  return { kind: 'error', status: 404, code: 'NOT_FOUND', message: `Route not found: ${path}` };
}
