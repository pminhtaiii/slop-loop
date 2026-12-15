/**
 * Prototype A HTML5 shell renderer for Conversational Coding Agent Studio (`/conversation*`).
 * Mounted separately so existing `/` remains default until Ticket 06.
 */

import { CONVERSATION_UI_SCRIPT } from './workspace-ui-conversation-script.ts';
import { CONVERSATION_UI_STYLE } from './workspace-ui-conversation-style.ts';

export type InitialConversationWorkflow = 'questions' | 'repair';

export function renderConversationUiHtml(initialWorkflow: InitialConversationWorkflow = 'questions'): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>slop-loop — Conversational Agent Studio</title>
  <style>${CONVERSATION_UI_STYLE}</style>
</head>
<body data-initial-wf="${initialWorkflow}">
  <aside class="conv-sidebar" aria-label="Workflow navigation">
    <div class="conv-brand">slop-loop</div>
    <div class="conv-label">Workflows</div>
    <div class="conv-nav" id="conv-wf-nav">
      <button type="button" data-conv-wf="questions">Ask codebase</button>
      <button type="button" data-conv-wf="repair">Fix bug &amp; Approval</button>
      <button type="button" data-conv-wf="triage" disabled>Triage issue (pending)</button>
      <button type="button" data-conv-wf="recovery" disabled>Recover task (pending)</button>
      <button type="button" data-conv-wf="review" disabled>Review work (pending)</button>
      <button type="button" data-conv-wf="default" disabled>All workflows (pending)</button>
    </div>
    <div class="conv-label">Operator Access</div>
    <label class="muted" for="conv-token-input">Operator token (memory only)</label>
    <input class="conv-input" id="conv-token-input" type="password" placeholder="Operator token" autocomplete="off" />
    <button type="button" id="conv-btn-token">Apply token</button>
  </aside>
  <main class="conv-main">
    <header class="conv-topbar">
      <strong>Conversational Studio</strong>
      <span class="conv-badge" id="conv-status-badge">Ready</span>
      <span class="grow"></span>
      <a class="conv-badge" href="/">Classic Studio</a>
    </header>
    <section class="conv-thread" id="conv-thread" aria-live="polite"></section>
    <div class="conv-inspector">
      <details id="conv-inspector">
        <summary>Optional Inspector &amp; Capability Limits</summary>
        <div id="conv-inspector-body" class="muted"></div>
      </details>
    </div>
    <div class="conv-composer-wrap">
      <form class="conv-composer" id="conv-composer-form">
        <div class="conv-fields hidden" id="conv-slice-fields"></div>
        <div class="conv-composer-row">
          <textarea id="conv-prompt-input" rows="2" aria-label="Conversation request" placeholder="Ask a repository question or describe the bug to repair..."></textarea>
          <button type="submit" class="primary" id="conv-submit-btn">Send</button>
        </div>
      </form>
    </div>
  </main>
  <script>${CONVERSATION_UI_SCRIPT}</script>
</body>
</html>`;
}
