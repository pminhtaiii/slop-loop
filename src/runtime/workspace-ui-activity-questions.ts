/** Initial stub for Ticket 01 conversational UC-02 questions route handler; implemented by Ticket 01. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';

export interface ConversationQuestionsContext {
  readonly activity: WorkspaceActivityRegistry;
  readonly getUc02TargetUrl: () => string | undefined;
  readonly operatorToken: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export function handleConversationQuestionsRoute(req: IncomingMessage, res: ServerResponse, urlPath: string, callerScope: string, ctx: ConversationQuestionsContext): Promise<boolean> {
  void req;
  void res;
  void urlPath;
  void callerScope;
  void ctx;
  return Promise.resolve(false);
}
