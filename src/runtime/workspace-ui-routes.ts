import { CONVERSATION_TRIAGE_ROUTES } from './workspace-ui-activity-triage.ts';
/** Wire routes shared by the build-free browser client and workspace dispatch. */
export const WORKSPACE_UI_ROUTES = {
  ...CONVERSATION_TRIAGE_ROUTES,
  catalog: { method: 'GET', path: '/api/catalog' },
  experiments: { method: 'POST', path: '/api/experiments' },
  experiment: { method: 'GET', path: '/api/experiments/:id' },
  approval: { method: 'GET', path: '/api/experiments/:id/approval' },
  directions: { method: 'POST', path: '/api/experiments/:id/directions' },
  continue: { method: 'POST', path: '/api/experiments/:id/continue' },
  decision: { method: 'POST', path: '/api/experiments/:id/decision' },
  answers: { method: 'POST', path: '/api/experiments/:id/answers' },
  comparisons: { method: 'POST', path: '/api/comparisons' },
  review: { method: 'POST', path: '/api/uc06/review' },
  status: { method: 'GET', path: '/api/uc04/status' },
  files: { method: 'GET', path: '/api/uc04/files' },
  artifact: { method: 'GET', path: '/api/artifacts/:id' },
  recover: { method: 'POST', path: '/api/uc04/recover' },
  taskAction: { method: 'POST', path: '/api/uc04/tasks/:taskId/:action' },
  questionOperation: { method: 'GET', path: '/api/uc02/operations/:operationId' },
  questionSessions: { method: 'POST', path: '/api/uc02/sessions' },
  questionSession: { method: 'GET', path: '/api/uc02/sessions/:sessionId' },
  questionTask: { method: 'POST', path: '/api/uc02/sessions/:sessionId/tasks' },
  questionTurn: { method: 'POST', path: '/api/uc02/sessions/:sessionId/tasks/:taskId/turns' },
  triageSession: { method: 'GET', path: '/api/uc01/triage/:id' },
  triageAnswers: { method: 'POST', path: '/api/uc01/triage/:id/answers' },
  triage: { method: 'POST', path: '/api/uc01/triage' },
  activityStream: { method: 'GET', path: '/api/activity/:id' },
  questionAskAsync: { method: 'POST', path: '/api/conversations/questions' },
  questionTurnAsync: { method: 'POST', path: '/api/conversations/questions/:sessionId/tasks/:taskId/turns' },
  questionSessionRefresh: { method: 'GET', path: '/api/conversations/questions/:sessionId' },
  repairStartAsync: { method: 'POST', path: '/api/conversations/repairs' },
  repairStateRefresh: { method: 'GET', path: '/api/conversations/repairs/:id' },
  repairApprovalRead: { method: 'GET', path: '/api/conversations/repairs/:id/approval' },
  repairDecisionAsync: { method: 'POST', path: '/api/conversations/repairs/:id/decision' },
  repairContinueAsync: { method: 'POST', path: '/api/conversations/repairs/:id/continue' },
  repairAnswerAsync: { method: 'POST', path: '/api/conversations/repairs/:id/answers' },
} as const;

export type WorkspaceRouteName = keyof typeof WORKSPACE_UI_ROUTES;

/** Match without decoding: endpoint owners retain validation and malformed-ID refusals. */
export function matchWorkspaceRoute(method: string, path: string): { readonly name: WorkspaceRouteName; readonly params: Readonly<Record<string, string>> } | undefined {
  const segments = path.split('/');
  for (const [name, route] of Object.entries(WORKSPACE_UI_ROUTES)) {
    if (route.method !== method) continue;
    const pattern = route.path.split('/');
    if (pattern.length !== segments.length) continue;
    const params: Record<string, string> = {};
    if (
      !pattern.every((segment, index) => {
        const value = segments[index] ?? '';
        if (!segment.startsWith(':')) return segment === value;
        if (!value) return false;
        params[segment.slice(1)] = value;
        return true;
      })
    )
      continue;
    if (name === 'taskAction' && !['pause', 'resume', 'compact'].includes(params['action'] ?? '')) continue;
    // Object.entries keeps the keys of this module-owned constant.
    return { name: name as WorkspaceRouteName, params };
  }
  return undefined;
}
