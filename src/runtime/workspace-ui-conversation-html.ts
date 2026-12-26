/**
 * Prototype A HTML5 shell renderer for Conversational Coding Agent Studio (`/conversation*`).
 * The previous workspace remains available at /workspace.
 */

import { TRIAGE_STYLE } from './studio-triage-style.ts';
import { TASK_STYLE } from './studio-task-style.ts';
import { CONVERSATION_UI_SCRIPT } from './workspace-ui-conversation-script.ts';
import { CONVERSATION_UI_STYLE } from './workspace-ui-conversation-style.ts';

export type InitialConversationWorkflow = 'questions' | 'repair' | 'triage';

export function renderConversationUiHtml(
  initialWorkflow: InitialConversationWorkflow = 'questions',
  controlled = false,
  repositoryId = '',
  repositoryName = '',
  prepared = false,
  auto = false,
  questionRepo = '',
  questionModel = '',
  projects = false,
  projectsLink = false,
): string {
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const svgIcon = (body: string) =>
    `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const plusIcon = svgIcon('<path d="M12 5v14M5 12h14"/>');
  const navIcons = {
    questions: svgIcon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
    triage: svgIcon('<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>'),
    repair: svgIcon('<path d="m14.7 6.3 3 3-8.4 8.4H6.3v-3z"/>'),
    approval: svgIcon('<path d="M12 3 5 6v6c0 5 3.5 8 7 9 3.5-1 7-4 7-9V6z"/><path d="m9.5 12 2 2 3.5-4"/>'),
    recovery: svgIcon('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>'),
    review: svgIcon('<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>slop-loop — Conversational Agent Studio</title>
  <style>${CONVERSATION_UI_STYLE}
${TASK_STYLE}
${TRIAGE_STYLE}</style>
</head>
<body class="studio-chat" data-repository="${/^[a-zA-Z0-9._:-]+$/u.test(repositoryId) ? repositoryId : ''}" data-initial-wf="${initialWorkflow}">
  <aside class="conv-sidebar">
    <div class="conv-brand">${svgIcon('<path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z"/>')}<span>slop-loop</span></div>
    <button id="rag-new" class="rag-only" type="button">${plusIcon}New chat</button>
    ${repositoryName ? '<div class="muted">Repository: ' + escape(repositoryName) + '</div>' : ''}
    <button type="button" id="task-new" class="task-only" lang="en">${plusIcon}New chat</button>
    <div class="conv-label">Workflows</div>
    <nav class="conv-nav" id="conv-wf-nav" aria-label="Workflow navigation">
      <button type="button" data-conv-wf="questions">${navIcons.questions}Ask codebase</button>
      <button type="button" data-conv-wf="triage">${navIcons.triage}Triage issue</button>
      <button type="button" data-conv-wf="repair">${navIcons.repair}Fix bug</button>
      <button type="button" data-conv-wf="approval">${navIcons.approval}Inspect approval</button>
      <button type="button" data-conv-wf="recovery">${navIcons.recovery}Task recovery</button>
      <button type="button" data-conv-wf="review">${navIcons.review}Verified review</button>
    </nav>
    <div id="rag-history" class="rag-only"></div>
    <div id="task-history" class="task-only" lang="en"></div>
    <details id="conv-operator">
      <summary>Operator access</summary>
      <div class="conv-operator-fields">
        <label class="muted" for="conv-token-input">Operator token (memory only)</label>
        <input class="conv-input" id="conv-token-input" type="password" placeholder="Enter operator token" autocomplete="off" />
        <button type="button" id="conv-btn-token">Apply token</button>
      </div>
    </details>
  </aside>
  <aside hidden id="rag-panel" aria-label="Source references"></aside>
  <main class="conv-main">
    <header class="conv-topbar">
      <strong class="other-title">Conversational Studio</strong>
      <strong class="rag-only" id="rag-project">${escape(questionRepo || 'Ask codebase')}</strong><span id="rag-title" class="rag-only"></span><span class="rag-only muted question-only">Read-only</span>
      ${controlled ? '<span class="conv-badge">Controlled data</span>' : ''}
      <span class="conv-badge" id="conv-status-badge">Ready</span>
      <div class="task-only task-heading" lang="en"><strong id="task-title"></strong><span id="task-scope"></span></div>
      <span class="grow"></span>
      ${projectsLink ? '<a class="conv-badge" href="/conversation?projects=1">Local projects</a>' : ''}
      <a class="conv-badge" href="/workspace">Previous workspace</a>
      <span class="conv-theme-picker">
        <select id="conv-theme" aria-label="Theme" lang="en">
          <option value="paper">Theme · Light</option>
          <option value="slate">Theme · Slate</option>
          <option value="obsidian">Theme · Dark</option>
        </select>
      </span>
    </header>
    <section class="conv-thread" id="conv-thread" aria-live="polite"></section>
    <div class="conv-inspector">
      <details id="conv-inspector">
        <summary>Technical details &amp; limits</summary>
        <div id="conv-inspector-body" class="muted"></div>
      </details>
    </div>
    <div class="conv-composer-wrap">
      <form id="task-form" class="conv-composer hidden" autocomplete="off">
        <div class="conv-fields">
          <label>Task ID<input class="conv-input" id="task" placeholder="Enter task ID" required maxlength="128" /></label>
          <label hidden>Verified version<input class="conv-input" id="version" placeholder="Verified version" maxlength="256" /></label>
          <button id="task-submit" class="primary">Inspect task</button>
        </div>
        <div class="conv-actions" id="actions"></div>
        <div id="task-status" role="status"></div>
      </form>
      <form class="conv-composer hidden" id="approval-form" autocomplete="off">
        <label>Experiment ID<input class="conv-input" id="experiment" placeholder="Enter experiment ID" required pattern="[A-Za-z0-9][A-Za-z0-9._:&#45;]{0,127}" /></label>
        <button class="primary">Open approval</button>
      </form>
      <form class="conv-composer" id="conv-composer-form">
        ${prepared ? '<div id="target-controls" class="conv-fields"><label>Python project<select class="conv-input" id="python-target" required disabled></select></label>' + (projects ? '<button id="discover-checks" type="button" hidden>Discover checks</button><div role="status" id="project-checks-report"></div><button id="add-project" type="button" class="primary" disabled>Add local project</button>' : '') + '<span id="target-workflows" role="status">Apply an operator token to load projects.</span></div>' : ''}
        ${auto ? '<div id="auto-controls" class="hidden"><label><input type="checkbox" id="auto-mode"> Auto</label> <span>Gemini classifies requests through an external service. Groq extracts repair details. Send can start a question or repair immediately.</span></div>' : ''}
        <div class="conv-fields hidden" id="conv-slice-fields"></div>
        <div class="conv-composer-row">
          <textarea id="conv-prompt-input" rows="2" aria-label="Conversation request" placeholder="Ask a repository question or describe the bug..."></textarea>
          <button type="submit" class="primary" id="conv-submit-btn">Send</button>
        </div>
        <div class="rag-only rag-meta question-only"><span id="rag-repo"></span><span>${escape(questionModel)}</span></div>
      </form>
    </div>
  </main>
  <script>${CONVERSATION_UI_SCRIPT}</script>
</body>
</html>`;
}
