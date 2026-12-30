import { publicationRoute } from './task-publication-route.ts';
import { deliveryRoute } from './task-delivery-route.ts';
import { retireRoute } from './task-retire-route.ts';
import { continueRoute } from './task-continue-route.ts';
import { composeProjects } from './task-pipeline.ts';
import { liveOwners } from './task-live.ts';
import { CheckHold } from './task-runner.ts';
import { progressRoute } from './task-actions.ts';
import { verifyRoute } from './task-verify-route.ts';
import { taskRoute } from './task-routes.ts';
import { captureHandler } from './project-capture.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readBody, sendJson } from './workspace-ui-repair-request.ts';

import { recoveryRoute } from './task-recovery-route.ts';
import { projectChecks } from './project-checks.ts';
const checksPath = '/api/conversations/projects/checks';
async function checks(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary) {
  const input = await readBody(req);
  if (req.method !== 'POST' || req.url !== checksPath || Array.isArray(input) || Object.keys(input).length !== 1) throw Error('INVALID_INPUT');
  const project = await library.resolve(req, input['selection']);
  if (!project) throw Error('INVALID_PROJECT');
  const result = await projectChecks(project.root, library.checks);
  if ((await library.resolve(req, input['selection']))?.head !== project.head) throw Error('STALE');
  sendJson(res, 200, { ok: true, result });
}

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
/** Validate live grants before the launcher opens any embedded server. */
export function prepareProjects(options: WorkspaceUiCliArgs, env: Record<string, string | undefined>): ProjectOptions | undefined {
  const live = options.live && !options.studio;
  const projectsConfig = options.studio?.projects ?? (live ? { directory: join(homedir(), '.slop-loop', 'projects') } : undefined);
  const delivery =
    projectsConfig && !projectsConfig.localDelivery && env.STUDIO_LOCAL_DELIVERY === '1'
      ? { ...projectsConfig, localDelivery: { automatic: true, permitted: () => env.STUDIO_LOCAL_DELIVERY === '1', cleanup: () => env.STUDIO_LOCAL_CLEANUP === '1' } }
      : projectsConfig;
  const automatic = options.live && projectsConfig && !projectsConfig.taskHost && !projectsConfig.taskPipeline && !projectsConfig.repairOwners;
  if (automatic && env.STUDIO_LIVE_REVIEW && !env.GROQ_API_KEY?.trim()) throw Error('STUDIO_LIVE_REVIEW requires GROQ_API_KEY');
  const repairOwners = automatic ? liveOwners(projectsConfig.directory, env, options.fetch ? { fetch: options.fetch } : {}) : undefined;
  return composeProjects(repairOwners && delivery ? { ...delivery, repairOwners } : delivery);
}
export function studioProjects(
  options: WorkspaceUiCliArgs,
  config: ProjectOptions | undefined,
  operatorToken: string,
  generated: boolean,
  env: Record<string, string | undefined>,
  questions: () => string | undefined,
  repairs: string | undefined,
  excerpts?: StudioExcerpts,
): ProjectRoutes {
  const live = options.live && !options.studio;
  // A trusted host can supply studio.projects.baseline in live mode while
  // keeping the default question service. Never derive a runner from user input.
  const owners =
    options.live && config && !options.studio?.projects?.refresh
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
      if (projects && path === '/api/conversations/targets') res.setHeader('X-Studio-Local-Projects', '1');
      if (projects && config && path === '/api/conversations/projects/continue') {
        void continueRoute(req, res, projects, config).catch(() => sendJson(res, 200, { ok: true, result: { status: 'held', reason: 'continuation' } }));
        return true;
      }
      if (projects && config && path === '/api/conversations/projects/retire') {
        void retireRoute(req, res, projects, config).catch(() => sendJson(res, 200, { ok: true, result: { status: 'held' } }));
        return true;
      }
      if (projects && config && (path === '/api/conversations/projects/progress' || path === '/api/conversations/projects/activity')) {
        void progressRoute(req, res, projects, config).catch(error =>
          sendJson(res, 200, {
            ok: true,
            result: { status: 'held', reason: error instanceof CheckHold ? error.reason : error instanceof Error && error.message === 'PREREQUISITE_SCOPE' ? 'prerequisite' : 'uncertain' },
          }),
        );
        return true;
      }
      if (projects && config && path === '/api/conversations/projects/task') {
        void taskRoute(req, res, projects, config).catch(() => sendJson(res, 200, { ok: true, result: { status: 'held' } }));
        return true;
      }
      if (projects && config && (path === '/api/conversations/projects/recover' || path === '/api/conversations/projects/resume')) {
        void recoveryRoute(req, res, projects, config).catch(error => sendJson(res, 200, { ok: true, result: { status: 'held', reason: error instanceof CheckHold ? error.reason : 'uncertain' } }));
        return true;
      }
      if (projects && path === checksPath) {
        void checks(req, res, projects).catch(() => sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT' }));
        return true;
      }
      if (projects && config && path === '/api/conversations/projects/publication') {
        void publicationRoute(req, res, projects, config).catch(() => sendJson(res, 200, { ok: true, result: { status: 'held', reason: 'publication' } }));
        return true;
      }
      if (projects && config && path === '/api/conversations/projects/deliver') {
        void deliveryRoute(req, res, projects, config).catch(() => sendJson(res, 200, { ok: true, result: { status: 'held', reason: 'delivery' } }));
        return true;
      }
      if (projects && config && path === '/api/conversations/projects/verify') {
        void verifyRoute(req, res, projects, config).catch(() => sendJson(res, 200, { ok: true, result: { status: 'held' } }));
        return true;
      }
      if (projects && path === '/api/conversations/projects') {
        void openProject(req, res, projects).catch(() => sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT' }));
        return true;
      }
      if (!capture || (path !== '/api/conversations/projects/prepare' && path !== '/api/conversations/projects/readiness')) return false;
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
