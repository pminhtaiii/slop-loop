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
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>slop-loop — Studio Tác nhân Lập trình</title>
  <style>${CONVERSATION_UI_STYLE}
${TASK_STYLE}</style>
</head>
<body class="studio-chat" data-repository="${/^[a-zA-Z0-9._:-]+$/u.test(repositoryId) ? repositoryId : ''}" data-initial-wf="${initialWorkflow}">
  <aside class="conv-sidebar">
    <div class="conv-brand">${svgIcon('<path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z"/>')}<span>slop-loop</span></div>
    <button id="rag-new" class="rag-only" type="button">${plusIcon}Đoạn chat mới</button>
    ${repositoryName ? '<div class="muted">Kho mã phân tích: ' + escape(repositoryName) + '</div>' : ''}
    <button type="button" id="task-new" class="task-only" lang="vi">${plusIcon}Đoạn chat mới</button>
    <div class="conv-label">Chức năng</div>
    <nav class="conv-nav" id="conv-wf-nav" aria-label="Điều hướng chức năng">
      <button type="button" data-conv-wf="questions">${navIcons.questions}Hỏi về mã nguồn</button>
      <button type="button" data-conv-wf="triage">${navIcons.triage}Phân tích vấn đề</button>
      <button type="button" data-conv-wf="repair">${navIcons.repair}Sửa lỗi</button>
      <button type="button" data-conv-wf="approval">${navIcons.approval}Phê duyệt</button>
      <button type="button" data-conv-wf="recovery">${navIcons.recovery}Khôi phục tác vụ</button>
      <button type="button" data-conv-wf="review">${navIcons.review}Đánh giá mã nguồn</button>
    </nav>
    <div id="rag-history" class="rag-only"></div>
    <div id="task-history" class="task-only" lang="vi"></div>
    <details id="conv-operator">
      <summary>Quyền truy cập</summary>
      <div class="conv-operator-fields">
        <label class="muted" for="conv-token-input">Mã truy cập (chỉ lưu trong bộ nhớ)</label>
        <input class="conv-input" id="conv-token-input" type="password" placeholder="Nhập mã truy cập" autocomplete="off" />
        <button type="button" id="conv-btn-token">Áp dụng</button>
      </div>
    </details>
  </aside>
  <aside hidden id="rag-panel" aria-label="Nguồn tham chiếu"></aside>
  <main class="conv-main">
    <header class="conv-topbar">
      <strong class="other-title">Studio hội thoại</strong>
      <strong class="rag-only" id="rag-project">${escape(questionRepo || 'Hỏi về mã nguồn')}</strong><span id="rag-title" class="rag-only"></span><span class="rag-only muted question-only">Chỉ đọc</span>
      ${controlled ? '<span class="conv-badge">Dữ liệu kiểm soát</span>' : ''}
      <span class="conv-badge" id="conv-status-badge">Sẵn sàng</span>
      <div class="task-only task-heading" lang="vi"><strong id="task-title"></strong><span id="task-scope"></span></div>
      <span class="grow"></span>
      <a class="conv-badge" href="/workspace">Không gian cũ (/workspace)</a>
      <select id="conv-theme" aria-label="Giao diện" lang="vi">
        <option value="paper">Giao diện · Sáng</option>
        <option value="slate">Giao diện · Slate</option>
        <option value="obsidian">Giao diện · Tối</option>
      </select>
    </header>
    <section class="conv-thread" id="conv-thread" aria-live="polite"></section>
    <div class="conv-inspector">
      <details id="conv-inspector">
        <summary>Chi tiết kỹ thuật &amp; giới hạn</summary>
        <div id="conv-inspector-body" class="muted"></div>
      </details>
    </div>
    <div class="conv-composer-wrap">
      <form id="task-form" class="conv-composer hidden" autocomplete="off">
        <div class="conv-fields">
          <label>Mã tác vụ<input class="conv-input" id="task" placeholder="Nhập mã tác vụ" required maxlength="128" /></label>
          <label hidden>Phiên bản đã xác minh<input class="conv-input" id="version" placeholder="Phiên bản đã xác minh" maxlength="256" /></label>
          <button id="task-submit" class="primary">Kiểm tra tác vụ</button>
        </div>
        <div class="conv-actions" id="actions"></div>
        <div id="task-status" role="status"></div>
      </form>
      <form class="conv-composer hidden" id="approval-form" autocomplete="off">
        <label>Mã phiên sửa lỗi<input class="conv-input" id="experiment" placeholder="Nhập mã phiên" required pattern="[A-Za-z0-9][A-Za-z0-9._:&#45;]{0,127}" /></label>
        <button class="primary">Mở phê duyệt</button>
      </form>
      <form class="conv-composer" id="conv-composer-form">
        ${prepared ? '<div id="target-controls" class="conv-fields"><label>Dự án Python<select class="conv-input" id="python-target" required disabled></select></label><span id="target-workflows" role="status">Nhập mã truy cập để tải danh sách dự án.</span></div>' : ''}
        ${auto ? '<div id="auto-controls" class="hidden"><label><input type="checkbox" id="auto-mode"> Tự động</label> <span>Gemini phân loại yêu cầu ở dịch vụ bên ngoài. Groq trích xuất thông tin sửa lỗi. Nhấn Gửi có thể bắt đầu hỏi đáp hoặc sửa lỗi ngay.</span></div>' : ''}
        <div class="conv-fields hidden" id="conv-slice-fields"></div>
        <div class="conv-composer-row">
          <textarea id="conv-prompt-input" rows="2" aria-label="Yêu cầu hội thoại" placeholder="Đặt câu hỏi về mã nguồn hoặc mô tả lỗi cần sửa..."></textarea>
          <button type="submit" class="primary" id="conv-submit-btn">Gửi</button>
        </div>
        <div class="rag-only rag-meta question-only"><span id="rag-repo"></span><span>${escape(questionModel)}</span></div>
      </form>
    </div>
  </main>
  <script>${CONVERSATION_UI_SCRIPT}</script>
</body>
</html>`;
}
