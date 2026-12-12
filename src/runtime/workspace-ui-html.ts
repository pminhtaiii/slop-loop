/**
 * HTML5 document renderer for the slop-loop Coding Agent Studio UI.
 */

import { WORKSPACE_UI_STYLE } from './workspace-ui-style.ts';
import { WORKSPACE_UI_SCRIPT } from './workspace-ui-script.ts';
import { WORKSPACE_UI_UC_VIEW_SCRIPT } from './workspace-ui-uc-view.ts';
import { WORKSPACE_UI_WIDGETS_SCRIPT } from './workspace-ui-widgets.ts';
import { WORKSPACE_UI_VIEW_SCRIPT } from './workspace-ui-view.ts';

export const WORKSPACE_UI_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

export function renderWorkspaceUiHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" data-theme="obsidian">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>slop-loop — Coding Agent Studio</title>
  <style>${WORKSPACE_UI_STYLE}</style>
</head>
<body>
  <div class="bg-layer" id="bg-layer" aria-hidden="true"></div>
  <div class="bg-dim" id="bg-dim" aria-hidden="true"></div>

  <header class="topbar">
    <div class="brand">
      <button type="button" class="btn sm" id="btn-toggle-sidebar" title="Toggle sidebar" aria-label="Toggle sidebar">☰</button>
      <span class="brand-dot" aria-hidden="true"></span>
      <span>slop-loop</span>
      <span class="crumb" id="active-crumb">Coding Agent</span>
    </div>
    <div class="top-actions">
      <span class="pill hidden" id="conn-pill"></span>
      <button type="button" class="btn sm hidden" id="btn-toggle-telemetry">Telemetry</button>
      <button type="button" class="btn sm" id="btn-open-theme">Theme</button>
    </div>
  </header>

  <main class="shell" id="app-shell">
    <aside class="sidebar">
      <button type="button" class="btn primary btn-new" id="btn-new-task">+ New Task</button>
      <div>
        <div class="section-label">Workspace</div>
        <div id="workflow-nav">
          <button type="button" class="nav-item active" data-wf="fix"><span>Fix Bug</span></button>
          <button type="button" class="nav-item" data-wf="triage"><span>Triage Issue</span></button>
          <button type="button" class="nav-item" data-wf="rag"><span>Ask Codebase</span></button>
          <button type="button" class="nav-item" data-wf="review"><span>Review Code</span></button>
          <button type="button" class="nav-item" data-wf="recovery"><span>Saved Sessions</span></button>
        </div>
      </div>
      <div>
        <div class="section-label">Recent Runs</div>
        <div id="history-list"></div>
      </div>
    </aside>

    <section class="center-pane is-empty" id="center-pane">
      <div class="stepper hidden" id="pipeline-stepper"></div>
      <div class="feed" id="chat-feed"></div>
      <div class="composer-wrap">
        <div class="composer composer-box">
          <div class="at-menu hidden" id="at-menu"></div>
          <textarea id="main-prompt" rows="3" placeholder="Describe the Python bug to investigate and fix... (type @ to mention a file)"></textarea>
          <div id="bug-cmd-row" class="grid-2 hidden">
            <input id="bug-repo" type="text" placeholder="Repo path or GitHub issue URL (optional)" />
            <input id="bug-cmd" type="text" placeholder="Failing test command (e.g., pytest)" />
          </div>
          <div id="review-range-row" class="hidden">
            <input id="review-range" type="text" placeholder="Optional git range (e.g., HEAD~1..HEAD) — blank = current git diff / HEAD" />
          </div>
          <div class="composer-bar">
            <div class="repo-wrap">
              <button type="button" class="repo-btn mono" id="btn-repo-picker">python-workspace ▾</button>
              <button type="button" class="repo-btn mono" id="btn-branch-picker">branch: workspace ▾</button>
              <button type="button" class="repo-btn" id="btn-bug-options">⚙ Options ▾</button>
              <div class="repo-menu hidden" id="repo-menu">
                <input id="repo-search" class="field-input" type="text" placeholder="Search Projects..." />
                <div class="repo-list" id="repo-list"></div>
                <button type="button" class="nav-item" id="btn-add-repo">+ New / Custom Repo</button>
              </div>
              <div class="repo-menu hidden" id="branch-menu" style="left:140px;width:200px;">
                <div class="section-label" style="margin:2px 4px;">Switch Branch</div>
                <div class="repo-list" id="branch-list"></div>
              </div>
            </div>
            <button type="button" class="btn primary" id="btn-send">Run Agent</button>
          </div>
        </div>
        <div class="chip-row" id="quick-prompts"></div>
      </div>
    </section>

    <aside class="right-pane hidden" id="right-pane">
      <div class="tabs">
        <button type="button" class="btn sm primary" id="tab-btn-metrics">Telemetry</button>
        <button type="button" class="btn sm" id="tab-btn-compare">Compare</button>
      </div>

      <div id="tab-metrics">
        <div class="section-label">Execution Telemetry</div>
        <div class="metric-grid">
          <div class="metric-card">
            <div class="metric-lbl">Runs &amp; Pass</div>
            <div class="metric-val" id="m-runs">0 (—)</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Model</div>
            <div class="metric-val" id="m-model">Controlled</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Latency p95</div>
            <div class="metric-val" id="m-latency">—</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Pending Approvals</div>
            <div class="metric-val" id="m-approvals">0</div>
          </div>
        </div>
        <details class="usage-details">
          <summary>Usage &amp; Cost Details</summary>
          <div class="usage-row"><span class="crumb">Tokens Used</span><span class="mono" id="m-tokens">0</span></div>
          <div class="usage-row"><span class="crumb">Estimated Cost</span><span class="mono" id="m-cost">$0.00000</span></div>
        </details>
        <details class="usage-details">
          <summary>Built-in Test Cases</summary>
          <div class="chip-row" id="sample-chips" style="justify-content:flex-start;margin-top:8px;"></div>
        </details>
      </div>

      <div id="tab-compare" class="hidden">
        <div class="section-label">Compare Runs</div>
        <select id="cmp-base" class="field-input" style="margin-bottom:8px;"></select>
        <select id="cmp-cand" class="field-input" style="margin-bottom:8px;"></select>
        <button type="button" class="btn primary sm" id="btn-run-compare" style="width:100%;">Compare</button>
        <div id="cmp-out" class="crumb" style="margin-top:8px;">Select two runs to compare.</div>
      </div>
    </aside>
  </main>

  <div class="modal-backdrop hidden" id="token-modal">
    <div class="modal-card">
      <div class="msg-head">
        <span class="msg-title">Operator Session Token</span>
        <button type="button" class="btn sm" id="btn-close-token">Close</button>
      </div>
      <div class="crumb">Enter the console operator token to connect this workspace to the backend.</div>
      <input id="token-input" class="field-input" type="password" placeholder="Paste operator token" />
      <button type="button" class="btn primary" id="btn-save-token" style="width:100%;">Connect</button>
    </div>
  </div>

  <div class="modal-backdrop hidden" id="theme-modal">
    <div class="modal-card">
      <div class="msg-head">
        <span class="msg-title">Appearance &amp; Wallpaper</span>
        <button type="button" class="btn sm" id="btn-close-theme">Close</button>
      </div>
      <div class="section-label" style="margin:0;">Theme Preset</div>
      <div class="top-actions">
        <button type="button" class="btn sm primary" data-theme-btn="obsidian">Obsidian</button>
        <button type="button" class="btn sm" data-theme-btn="slate">Slate</button>
        <button type="button" class="btn sm" data-theme-btn="paper">Paper</button>
      </div>
      <div class="section-label" style="margin:4px 0 0;">Background Image (Local)</div>
      <input id="bg-file" class="field-input" type="file" accept="image/*" />
      <label class="crumb" for="bg-dim-range">Overlay Dim: <span id="bg-dim-val">72%</span></label>
      <input id="bg-dim-range" type="range" min="20" max="95" value="72" />
      <label class="crumb" for="bg-blur-range">Glass Blur: <span id="bg-blur-val">12px</span></label>
      <input id="bg-blur-range" type="range" min="0" max="24" value="12" />
      <button type="button" class="btn sm danger" id="btn-clear-bg">Clear Background Image</button>
    </div>
  </div>

  <script>(function () {
${WORKSPACE_UI_SCRIPT}
${WORKSPACE_UI_UC_VIEW_SCRIPT}
${WORKSPACE_UI_WIDGETS_SCRIPT}
${WORKSPACE_UI_VIEW_SCRIPT}
})();</script>
</body>
</html>`;
}
