/**
 * HTML5 document renderer for the slop-loop Coding Agent Studio UI.
 */

import { WORKSPACE_UI_STYLE } from './workspace-ui-style.ts';
import { WORKSPACE_UI_SCRIPT } from './workspace-ui-script.ts';
import { WORKSPACE_UI_VIEW_SCRIPT } from './workspace-ui-view.ts';

export const WORKSPACE_UI_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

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
  <header class="topbar">
    <div class="brand">
      <span class="brand-dot" aria-hidden="true"></span>
      <span>slop-loop</span>
      <span class="crumb" id="active-crumb">Coding Agent</span>
    </div>
    <div class="top-actions">
      <button type="button" class="pill" id="conn-pill" title="Manage session token">Connecting...</button>
      <button type="button" class="btn sm hidden" id="btn-toggle-telemetry">Telemetry</button>
      <button type="button" class="btn sm" id="btn-cycle-theme" data-theme-btn="obsidian">Theme: Obsidian</button>
      <a class="btn sm" href="/classic" style="text-decoration:none;">Classic</a>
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
        <div class="composer">
          <textarea id="main-prompt" rows="3" placeholder="Describe the Python bug to investigate and fix..."></textarea>
          <div id="bug-cmd-row">
            <input id="bug-cmd" type="text" placeholder="Optional failing test command (e.g., pytest tests/test_parser.py)" />
          </div>
          <div class="composer-bar">
            <div class="top-actions">
              <select id="composer-case" aria-label="Target repository or sample case" style="width:auto;max-width:260px;"></select>
            </div>
            <button type="button" class="btn primary" id="btn-send">Run Agent</button>
          </div>
        </div>
        <div class="chip-row" id="sample-chips"></div>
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
            <div class="metric-lbl">Tokens</div>
            <div class="metric-val" id="m-tokens">—</div>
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
      </div>

      <div id="tab-compare" class="hidden">
        <div class="section-label">Compare Runs</div>
        <select id="cmp-base" class="field-input" style="margin-bottom:8px;"></select>
        <select id="cmp-cand" class="field-input" style="margin-bottom:8px;"></select>
        <button type="button" class="btn primary sm" id="btn-run-compare" style="width:100%;">Compare</button>
        <pre class="codebox" id="cmp-out">Select two runs to compare.</pre>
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

  <script>(function () {
${WORKSPACE_UI_SCRIPT}
${WORKSPACE_UI_VIEW_SCRIPT}
})();</script>
</body>
</html>`;
}
