import { captureHandler } from './project-capture.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary } from './project-library.ts';
import { readBody, sendJson } from './workspace-ui-repair-request.ts';

export async function openProject(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary): Promise<void> {
  const input = await readBody(req);
  if (req.method !== 'POST' || req.url !== '/api/conversations/projects' || Array.isArray(input) || Object.keys(input).length) return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
  const result = await library.pick(req);
  sendJson(res, 200, { ok: true, result });
}
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import type { WorkspaceUiCliArgs } from '../cli/workspace-ui.ts';
import type { StudioExcerpts } from './studio-question-excerpts.ts';
import { projectLibrary } from './project-library.ts';
import { liveProjectQuestions } from './project-questions.ts';
import { createTargetRegistry, type TargetRegistry } from './studio-targets.ts';
import { renderConversationUiHtml, type InitialConversationWorkflow } from './workspace-ui-conversation-html.ts';
import { resolveLiveGeminiConfig } from './workspace-ui-live-gemini.ts';

interface ProjectRoutes {
  readonly targets: TargetRegistry | undefined;
  handle(req: IncomingMessage, res: ServerResponse, path: string): boolean;
  render(req: IncomingMessage, workflow: InitialConversationWorkflow, root: string, target?: { id: string; name: string }): string;
}
export function studioProjects(
  options: WorkspaceUiCliArgs,
  operatorToken: string,
  generated: boolean,
  env: Record<string, string | undefined>,
  questions: () => string | undefined,
  repairs: string | undefined,
  excerpts?: StudioExcerpts,
): ProjectRoutes {
  const live = options.live && !options.studio;
  const config = options.studio?.projects ?? (live ? { directory: join(homedir(), '.slop-loop', 'projects') } : undefined);
  const owners = live
    ? liveProjectQuestions({ operatorToken, env, ...(options.uc02Artifacts ? { artifactOverrides: options.uc02Artifacts } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) })
    : undefined;
  const projects = config && projectLibrary(config, generated ? 'local operating system operator' : operatorToken, owners);
  const capture = projects && config && captureHandler(projects, config);
  const prepared =
    options.studio?.targets ??
    (projects
      ? {
          current: () => [],
          fetchForRoot: () => {
            throw Error('NO_TARGET');
          },
        }
      : undefined);
  const targets = prepared && createTargetRegistry(prepared, operatorToken, questions, repairs, excerpts, projects);
  return {
    targets,
    handle(req: IncomingMessage, res: ServerResponse, path: string) {
      if (projects && path === '/api/conversations/projects') {
        void openProject(req, res, projects).catch(() => sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT' }));
        return true;
      }
      if (!capture || path !== '/api/conversations/projects/prepare') return false;
      void capture(req, res).catch(() => sendJson(res, 200, { ok: true, result: { status: 'held' } }));
      return true;
    },
    render(req: IncomingMessage, workflow: InitialConversationWorkflow, root: string, target?: { id: string; name: string }) {
      const library = !!projects && (!live || new URLSearchParams(req.url?.split('?')[1]).get('projects') === '1');
      const picker = !!options.studio?.targets || library;
      return renderConversationUiHtml(
        workflow,
        !!options.studio,
        target?.id,
        target?.name,
        picker,
        picker && options.studio?.auto?.allowed === true,
        options.live && !picker ? basename(root) : '',
        options.live && !picker ? resolveLiveGeminiConfig(env)?.modelId : '',
        library,
        !!live && !library,
      );
    },
  };
}
