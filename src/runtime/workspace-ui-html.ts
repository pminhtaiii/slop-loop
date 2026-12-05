/**
 * HTML5 document renderer for the 3-pane slop-loop Coding Agent Studio UI.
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
      <span class="crumb" id="active-crumb">Coding Agent Studio</span>
    </div>
    <div class="top-actions">
      <span class="pill" id="conn-pill">Connecting...</span>
      <button type="button" class="btn sm" id="btn-toggle-token">Token</button>
      <button type="button" class="btn sm primary" data-theme-btn="obsidian">Obsidian</button>
      <button type="button" class="btn sm" data-theme-btn="slate">Slate</button>
      <button type="button" class="btn sm" data-theme-btn="paper">Paper</button>
      <a class="btn sm" href="/classic" style="text-decoration:none;">Classic</a>
    </div>
  </header>

  <main class="shell">
    <aside class="sidebar">
      <button type="button" class="btn primary" id="btn-new-task">+ New Task</button>
      <div>
        <div class="section-label">Agent Workflows (6 UCs)</div>
        <div id="workflow-nav">
          <button type="button" class="nav-item active" data-wf="fix">
            <span>Fix Bug &amp; Patch</span>
            <span class="pill ok">Live</span>
          </button>
          <button type="button" class="nav-item" data-wf="triage">
            <span>Triage Issue</span>
            <span class="pill">UC-01</span>
          </button>
          <button type="button" class="nav-item" data-wf="rag">
            <span>Ask Codebase</span>
            <span class="pill">UC-02</span>
          </button>
          <button type="button" class="nav-item" data-wf="review">
            <span>Review Code</span>
            <span class="pill">UC-06</span>
          </button>
        </div>
      </div>
      <div>
        <div class="section-label">Sample Cases</div>
        <div id="catalog-list"></div>
      </div>
      <div>
        <div class="section-label">Recent Runs</div>
        <div id="history-list"></div>
      </div>
    </aside>

    <section class="center-pane">
      <div class="stepper hidden" id="pipeline-stepper"></div>
      <div class="feed" id="chat-feed"></div>
      <div class="composer-wrap">
        <div class="composer">
          <div id="fix-controls">
            <div class="composer-bar" style="margin-bottom:8px;">
              <div class="top-actions">
                <button type="button" class="btn sm primary" id="mode-catalog">Sample Case</button>
                <button type="button" class="btn sm" id="mode-bug">Describe Bug</button>
              </div>
              <span class="crumb">UC-03 Repair • UC-04 Harness • UC-05 Approval</span>
            </div>

            <div id="composer-catalog-row">
              <select id="composer-case" aria-label="Select sample case"></select>
            </div>

            <div id="composer-bug-row" class="hidden">
              <div class="grid-2" style="margin-bottom:8px;">
                <input id="bug-title" type="text" placeholder="Bug title (e.g., Fix off-by-one in parser)" />
                <input id="bug-cmd" type="text" placeholder="Failing command (e.g., pytest tests/test_parser.py)" />
              </div>
              <textarea id="bug-desc" rows="2" placeholder="Describe the Python bug, expected behavior, and constraints..."></textarea>
            </div>
          </div>

          <div id="other-wf-controls" class="hidden">
            <textarea id="wf-prompt" rows="2" placeholder="Enter your issue, codebase question, or diff/PR to inspect..."></textarea>
          </div>

          <div class="composer-bar">
            <span class="crumb" id="composer-hint">Select a sample case or describe a bug to start</span>
            <button type="button" class="btn primary" id="btn-send">Run Agent</button>
          </div>
        </div>
      </div>
    </section>

    <aside class="right-pane">
      <div class="tabs">
        <button type="button" class="btn sm primary" id="tab-btn-metrics">Telemetry</button>
        <button type="button" class="btn sm" id="tab-btn-compare">Compare Runs</button>
      </div>

      <div id="tab-metrics">
        <div class="section-label">Agent Telemetry</div>
        <div class="metric-grid">
          <div class="metric-card">
            <div class="metric-lbl">Runs &amp; Pass Rate</div>
            <div class="metric-val" id="m-runs">0 (—)</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Tokens Used</div>
            <div class="metric-val" id="m-tokens">—</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Latency p95</div>
            <div class="metric-val" id="m-latency">—</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Blocked / Gate</div>
            <div class="metric-val" id="m-stage">None</div>
          </div>
          <div class="metric-card" style="grid-column: span 2;">
            <div class="metric-lbl">Pending Human Approvals</div>
            <div class="metric-val" id="m-approvals">0</div>
          </div>
        </div>

        <div id="token-drawer" style="margin-top:14px;">
          <div class="section-label">Operator Session Token</div>
          <input id="token-input" class="field-input" type="password" placeholder="Paste operator token" />
          <button type="button" class="btn sm" id="btn-save-token" style="margin-top:8px;width:100%;">Connect with Token</button>
        </div>
      </div>

      <div id="tab-compare" class="hidden">
        <div class="section-label">Baseline vs Candidate</div>
        <select id="cmp-base" class="field-input" style="margin-bottom:8px;"></select>
        <select id="cmp-cand" class="field-input" style="margin-bottom:8px;"></select>
        <button type="button" class="btn primary sm" id="btn-run-compare" style="width:100%;">Compare Runs</button>
        <pre class="codebox" id="cmp-out">Select two runs to compare.</pre>
      </div>
    </aside>
  </main>

  <script>(function () {
${WORKSPACE_UI_SCRIPT}
${WORKSPACE_UI_VIEW_SCRIPT}
})();</script>
</body>
</html>`;
}
