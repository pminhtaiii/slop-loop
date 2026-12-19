/**
 * Prototype A HTML5 shell renderer for Conversational Coding Agent Studio (`/conversation*`).
 * The previous workspace remains available at /workspace.
 */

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
): string {
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>slop-loop — Conversational Agent Studio</title>
  <style>${CONVERSATION_UI_STYLE}
${TASK_STYLE}</style>
</head>
<body class="studio-chat" data-repository="${/^[a-zA-Z0-9._:-]+$/u.test(repositoryId) ? repositoryId : ''}" data-initial-wf="${initialWorkflow}">
  <aside class="conv-sidebar">
    <div class="conv-brand">slop-loop</div>
    <button id="rag-new" class="rag-only" type="button">＋ Đoạn chat mới</button>
    ${repositoryName ? '<div class="muted">Triage repository: ' + repositoryName.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</div>' : ''}
    <button type="button" id="task-new" class="task-only" lang="vi">＋ Đoạn chat mới</button>
    <div class="conv-label">Workflows</div>
    <nav class="conv-nav" id="conv-wf-nav" aria-label="Workflow navigation">
      <button type="button" data-conv-wf="questions">Ask codebase</button>
      <button type="button" data-conv-wf="triage">Triage issue</button>
      <button type="button" data-conv-wf="repair">Fix bug</button>
      <button type="button" data-conv-wf="approval">Inspect approval</button>
      <button type="button" data-conv-wf="recovery">Task recovery</button>
      <button type="button" data-conv-wf="review">Verified review</button>
    </nav>
    <div id="rag-history" class="rag-only"></div>
    <div id="task-history" class="task-only" lang="vi"></div>
    <details id="conv-operator">
      <summary>Operator access</summary>
      <div class="conv-operator-fields">
        <label class="muted" for="conv-token-input">Operator token (memory only)</label>
        <input class="conv-input" id="conv-token-input" type="password" placeholder="Operator token" autocomplete="off" />
        <button type="button" id="conv-btn-token">Apply token</button>
      </div>
    </details>
  </aside>
  <aside hidden id="rag-panel" aria-label="Nguồn tham chiếu"></aside>
  <main class="conv-main">
    <header class="conv-topbar">
      <strong class="other-title">Conversational Studio</strong>
      <strong class="rag-only" id="rag-project">${escape(questionRepo || 'Hỏi đáp mã nguồn')}</strong><span id="rag-title" class="rag-only"></span><span class="rag-only muted question-only">Chỉ đọc</span>
      ${controlled ? '<span class="conv-badge">Controlled data</span>' : ''}
      <span class="conv-badge" id="conv-status-badge">Ready</span>
      <div class="task-only task-heading" lang="vi"><strong id="task-title"></strong><span id="task-scope"></span></div>
      <span class="grow"></span>
      <a class="conv-badge" href="/workspace">Previous workspace</a>
      <select id="conv-theme" aria-label="Giao diện" lang="vi">
        <option value="paper">Giao diện · Sáng</option>
        <option value="slate">Giao diện · Slate</option>
        <option value="obsidian">Giao diện · Tối</option>
      </select>
    </header>
    <section class="conv-thread" id="conv-thread" aria-live="polite"></section>
    <div class="conv-inspector">
      <details id="conv-inspector">
        <summary>Optional Inspector &amp; Capability Limits</summary>
        <div id="conv-inspector-body" class="muted"></div>
      </details>
    </div>
    <div class="conv-composer-wrap">
      <form id="task-form" class="conv-composer hidden" autocomplete="off">
        <div class="conv-fields">
          <label>Task ID<input class="conv-input" id="task" placeholder="Nhập mã tác vụ" required maxlength="128" /></label>
          <label hidden>Verified version<input class="conv-input" id="version" placeholder="Phiên bản đã xác minh" maxlength="256" /></label>
          <button id="task-submit" class="primary">Inspect task</button>
        </div>
        <div class="conv-actions" id="actions"></div>
        <div id="task-status" role="status"></div>
      </form>
      <form class="conv-composer hidden" id="approval-form" autocomplete="off">
        <label>Experiment ID<input class="conv-input" id="experiment" required pattern="[A-Za-z0-9][A-Za-z0-9._:&#45;]{0,127}" /></label>
        <button class="primary">Open approval</button>
      </form>
      <form class="conv-composer" id="conv-composer-form">
        ${prepared ? '<div id="target-controls" class="conv-fields"><label>Python target<select class="conv-input" id="python-target" required disabled></select></label><span id="target-workflows" role="status">Apply an operator token to load targets.</span></div>' : ''}
        ${auto ? '<div id="auto-controls" class="hidden"><label><input type="checkbox" id="auto-mode"> Auto</label> <span>Gemini classifies your message externally. Groq extracts repair details. Send may start a question or repair immediately.</span></div>' : ''}
        <div class="conv-fields hidden" id="conv-slice-fields"></div>
        <div class="conv-composer-row">
          <textarea id="conv-prompt-input" rows="2" aria-label="Conversation request" placeholder="Ask a repository question or describe the bug to repair..."></textarea>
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
