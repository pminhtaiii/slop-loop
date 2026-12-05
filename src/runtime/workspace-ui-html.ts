/**
 * HTML5 document renderer for the 3-pane slop-loop Agent Workspace UI.
 */

import { WORKSPACE_UI_STYLE } from './workspace-ui-style.ts';
import { WORKSPACE_UI_SCRIPT } from './workspace-ui-script.ts';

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
      <span class="crumb" id="active-crumb">New Workspace Session</span>
    </div>
    <div class="top-actions">
      <span class="pill" id="conn-pill">Connecting...</span>
      <button type="button" class="btn sm primary" data-theme-btn="obsidian">Obsidian</button>
      <button type="button" class="btn sm" data-theme-btn="slate">Slate</button>
      <button type="button" class="btn sm" data-theme-btn="paper">Paper</button>
      <a class="btn sm" href="/classic" style="text-decoration:none;">Classic Console</a>
    </div>
  </header>

  <main class="shell">
    <aside class="sidebar">
      <button type="button" class="btn primary" id="btn-new-task">+ New Bug Task</button>
      <div>
        <div class="section-label">Catalog Quick-Launch</div>
        <div id="catalog-list"></div>
      </div>
      <div>
        <div class="section-label">Experiment Runs</div>
        <div id="history-list"></div>
      </div>
    </aside>

    <section class="center-pane">
      <div class="stepper" id="pipeline-stepper"></div>
      <div class="feed" id="chat-feed"></div>
      <div class="composer-wrap">
        <div class="composer">
          <div class="composer-bar">
            <div class="top-actions">
              <button type="button" class="btn sm primary" id="mode-catalog">Catalog Case</button>
              <button type="button" class="btn sm" id="mode-bug">Typed Python Bug</button>
            </div>
            <span class="crumb">UC-04 Runtime • UC-05 Bound HITL</span>
          </div>

          <div id="composer-catalog-row">
            <select id="composer-case" aria-label="Select catalog case"></select>
          </div>

          <div id="composer-bug-row" class="hidden">
            <div class="grid-2" style="margin-bottom:8px;">
              <input id="bug-title" type="text" placeholder="Bug title (e.g., Fix off-by-one in parser)" />
              <input id="bug-cmd" type="text" placeholder="Failing command (e.g., pytest tests/test_parser.py)" />
            </div>
            <textarea id="bug-desc" rows="2" placeholder="Describe the bug, expected behavior, and constraints..."></textarea>
          </div>

          <div class="composer-bar">
            <span class="crumb">Results stream live from /api/experiments</span>
            <button type="button" class="btn primary" id="btn-send">Run Agent</button>
          </div>
        </div>
      </div>
    </section>

    <aside class="right-pane">
      <div class="tabs">
        <button type="button" class="btn sm" id="tab-btn-metrics">Observability</button>
        <button type="button" class="btn sm" id="tab-btn-compare">Compare Runs</button>
      </div>

      <div id="tab-metrics">
        <div class="section-label">SE373 Agent Observability</div>
        <div class="metric-grid">
          <div class="metric-card">
            <div class="metric-lbl">Runs &amp; Pass Rate</div>
            <div class="metric-val" id="m-runs">0 (—)</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Tokens / Run</div>
            <div class="metric-val" id="m-tokens">—</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Latency p95</div>
            <div class="metric-val" id="m-latency">—</div>
          </div>
          <div class="metric-card">
            <div class="metric-lbl">Top Failing Stage</div>
            <div class="metric-val" id="m-stage">None</div>
          </div>
          <div class="metric-card" style="grid-column: span 2;">
            <div class="metric-lbl">Pending Approvals / Blocked</div>
            <div class="metric-val" id="m-approvals">0</div>
          </div>
        </div>

        <div style="margin-top:14px;">
          <div class="section-label">Operator Session Token</div>
          <input id="token-input" class="field-input" type="password" placeholder="Paste console Bearer token" />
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

  <script>${WORKSPACE_UI_SCRIPT}</script>
</body>
</html>`;
}
