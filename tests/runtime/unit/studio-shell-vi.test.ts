/** Unit tests for Vietnamese Studio static HTML shell, SVG nav, forms, and memory-only auth (Ticket 02). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Script } from 'node:vm';
import { renderConversationUiHtml } from '../../../src/runtime/workspace-ui-conversation-html.ts';

test('HTML shell sets lang="vi", preserves 6 nav items in order with aria-hidden 1.75-stroke SVGs, and keeps script valid', () => {
  const html = renderConversationUiHtml('questions', true, 'repo-1', 'Sample Repo', true, true, 'Demo Project', 'gemini');
  assert.match(html, /^<!DOCTYPE html>\s*<html lang="vi">/u);

  const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script), 'inline Studio script must parse cleanly');

  const navMatches = [...html.matchAll(/<button type="button" data-conv-wf="([^"]+)">([\s\S]*?)<\/button>/gu)];
  assert.deepEqual(
    navMatches.map(m => m[1]),
    ['questions', 'triage', 'repair', 'approval', 'recovery', 'review'],
  );
  const expectedLabels = ['Hỏi về mã nguồn', 'Phân tích vấn đề', 'Sửa lỗi', 'Phê duyệt', 'Khôi phục tác vụ', 'Đánh giá mã nguồn'];
  navMatches.forEach((m, i) => {
    const inner = m[2] ?? '';
    assert.match(inner, /<svg[^>]*aria-hidden="true"[^>]*stroke-width="1\.75"/u);
    const textOnly = inner.replace(/<[^>]+>/gu, '').trim();
    assert.equal(textOnly, expectedLabels[i]);
  });
});

test('static shell translates forms, warnings, /workspace link, and collapses operator & inspector details', () => {
  const html = renderConversationUiHtml('questions', true, 'repo-1', 'Sample Repo', true, true, 'Demo Project', 'gemini');

  // Collapsible operator access and technical details (collapsed by default, no `open` attribute).
  assert.match(html, /<details id="conv-operator">\s*<summary>Quyền truy cập<\/summary>/u);
  assert.match(html, /id="conv-token-input"[^>]*type="password"/u);
  assert.match(html, /chỉ lưu trong bộ nhớ/u);
  assert.match(html, /<details id="conv-inspector">\s*<summary>Chi tiết kỹ thuật/u);

  // Required form controls, machine IDs, patterns, and empty slice-fields preserved.
  assert.match(html, /id="conv-slice-fields"><\/div>/u);
  assert.match(html, /id="task"[^>]*required[^>]*maxlength="128"/u);
  assert.match(html, /id="version"[^>]*maxlength="256"/u);
  assert.match(html, /id="experiment"[^>]*required[^>]*pattern="\[A-Za-z0-9\]/u);
  assert.match(html, /id="python-target"[^>]*required[^>]*disabled/u);
  assert.match(html, /id="auto-mode"/u);
  assert.match(html, /dịch vụ ngoài|bên ngoài/u);
  assert.match(html, /href="\/workspace"/u);
  assert.match(html, /<button id="rag-new" class="rag-only" type="button">[\s\S]*Đoạn chat mới<\/button>/u);
  assert.match(html, /<button type="button" id="task-new" class="task-only"[^>]*>[\s\S]*Đoạn chat mới<\/button>/u);
  assert.match(html, /<button type="submit" class="primary" id="conv-submit-btn">Gửi<\/button>/u);
  assert.doesNotMatch(html, />Ask codebase<|>Triage issue<|>Fix bug<|>Inspect approval<|>Task recovery<|>Verified review<|>Previous workspace<|>Apply token</u);
});
