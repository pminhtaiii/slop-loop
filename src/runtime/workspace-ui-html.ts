/**
 * HTML5 document renderer for the slop-loop Coding Agent Studio UI.
 */

import { WORKSPACE_UI_STYLE } from './workspace-ui-style.ts';
import { WORKSPACE_UI_SCRIPT } from './workspace-ui-script.ts';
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
      <span class="brand-dot" aria-hidden="true"></span>
      <span>slop-loop</span>
      <span class="crumb" id="active-crumb">Coding Agent</span>
    </div>
    <div class="top-actions">
      <div class="seg" role="group" aria-label="Workspace mode">
        <button type="button" class="btn sm primary" id="btn-mode-chat">Chat</button>
        <button type="button" class="btn sm" id="btn-mode-ide">IDE</button>
      </div>
      <button type="button" class="pill" id="conn-pill" title="Manage session token">Connecting...</button>
      <button type="button" class="btn sm hidden" id="btn-toggle-telemetry">Telemetry</button>
      <button type="button" class="btn sm" id="btn-open-theme">Theme</button>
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
      <div id="ide-explorer-wrap" class="hidden">
        <div class="section-label">Explorer &amp; Artifacts</div>
        <div id="ide-explorer-list"></div>
      </div>
      <div>
        <div class="section-label">Recent Runs</div>
        <div id="history-list"></div>
      </div>
    </aside>

    <section class="ide-pane hidden" id="ide-pane">
      <div class="ide-tabs">
        <div class="top-actions">
          <button type="button" class="btn sm primary" id="ide-tab-code">Code / Diff</button>
          <button type="button" class="btn sm" id="ide-tab-log">Execution Log</button>
          <button type="button" class="btn sm" id="ide-tab-report">Report</button>
        </div>
        <span class="crumb mono" id="ide-file-crumb">workspace/README.md</span>
      </div>
      <div class="ide-body">
        <pre class="ide-pre" id="ide-viewer">Select a file or run an agent task to inspect code, diffs, and artifacts.</pre>
      </div>
    </section>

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
${WORKSPACE_UI_VIEW_SCRIPT}
})();</script>
</body>
</html>`;
}
