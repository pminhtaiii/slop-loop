/**
 * HTML5 document renderer for the slop-loop Coding Agent Studio UI.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { WORKSPACE_UI_STYLE } from './workspace-ui-style.ts';
import { WORKSPACE_UI_SCRIPT } from './workspace-ui-script.ts';
import { WORKSPACE_UI_UC_VIEW_SCRIPT } from './workspace-ui-uc-view.ts';
import { WORKSPACE_UI_WIDGETS_SCRIPT } from './workspace-ui-widgets.ts';
import { WORKSPACE_UI_VIEW_SCRIPT } from './workspace-ui-view.ts';

export const WORKSPACE_UI_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

function svgIcon(pathD: string): string {
  return `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pathD}</svg>`;
}

export function renderWorkspaceUiHtml(target?: { readonly id: string; readonly name: string }): string {
  const iconMenu = svgIcon('<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/>');
  const iconBug = svgIcon('<path d="M5.5 5.5h5v4a2.5 2.5 0 0 1-5 0v-4Z"/><path d="M6.5 5.5V4a1.5 1.5 0 0 1 3 0v1.5M3 7h2.5M10.5 7H13M3.5 11l2-1.2M12.5 11l-2-1.2"/>');
  const iconTriage = svgIcon('<circle cx="8" cy="8" r="5.5"/><path d="M8 5.2v3M8 10.6h.01"/>');
  const iconSearch = svgIcon('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>');
  const iconCheck = svgIcon('<path d="M3 8.2 6.2 11.4 13 4.6"/>');
  const iconArchive = svgIcon('<rect x="2.5" y="3" width="11" height="3" rx="0.8"/><path d="M3.5 6v6.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6M6.5 9h3"/>');
  const iconChart = svgIcon('<path d="M3 13V8M8 13V4M13 13V6"/>');
  const iconTheme = svgIcon('<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"/>');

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
      <button type="button" class="btn sm" id="btn-toggle-sidebar" title="Toggle sidebar" aria-label="Toggle sidebar">${iconMenu}</button>
      <span class="brand-dot" aria-hidden="true"></span>
      <span class="brand-name">slop-loop</span>
      <span class="crumb hidden" id="active-crumb"></span>
    </div>
    <div class="top-actions">
      <button type="button" class="btn sm" id="conn-pill" title="Workspace connection &amp; token">Local</button>
      <button type="button" class="btn sm" id="btn-toggle-telemetry" title="Toggle inspector drawer">${iconChart}<span>Inspector</span></button>
      <button type="button" class="btn sm" id="btn-open-theme" title="Theme &amp; wallpaper">${iconTheme}<span>Theme</span></button>
    </div>
  </header>

  <main class="shell" id="app-shell">
    <div class="drawer-backdrop" id="drawer-backdrop"></div>
    <aside class="sidebar">
      <button type="button" class="btn primary btn-new" id="btn-new-task">+ New Task</button>
      <div>
        <div class="section-label">Workflows</div>
        <div id="workflow-nav">
          <button type="button" class="nav-item active" data-wf="fix"><span class="nav-item-main">${iconBug}<span>Fix Bug</span></span></button>
          <button type="button" class="nav-item" data-wf="rag"><span class="nav-item-main">${iconSearch}<span>Ask Codebase</span></span></button>
          <button type="button" class="nav-item" data-wf="triage"><span class="nav-item-main">${iconTriage}<span>Triage Issue</span></span></button>
          <button type="button" class="nav-item" data-wf="review"><span class="nav-item-main">${iconCheck}<span>Review Code</span></span></button>
        </div>
      </div>
      <div class="sidebar-history">
        <div class="section-label">Recent Runs</div>
        <div id="history-list"></div>
      </div>
      <div class="sidebar-footer">
        <button type="button" class="nav-item" data-wf="recovery"><span class="nav-item-main">${iconArchive}<span>Saved Sessions</span></span></button>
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
            <input id="bug-repo" type="text" aria-label="Reference context" placeholder="Reference URL or path (context only, optional)" />
            <input id="bug-cmd" type="text" placeholder="Failing test command (e.g., pytest)" />
            <textarea id="bug-observed" aria-label="Observed behavior" placeholder="Observed behavior"></textarea>
            <textarea id="bug-expected" aria-label="Expected behavior" placeholder="Expected behavior"></textarea>
            <textarea id="bug-acceptance" aria-label="Acceptance criteria" placeholder="Acceptance criteria, one per line"></textarea>
            <textarea id="bug-constraints" aria-label="Repair constraints" placeholder="Constraints, one per line (optional)"></textarea>
          </div>
          <div id="review-range-row" class="hidden">
            <input id="review-range" type="text" placeholder="Optional git range (e.g., HEAD~1..HEAD) — blank = current git diff / HEAD" />
          </div>
          <div class="composer-bar">
            <div class="repo-wrap">
              <div class="picker-anchor">
                <button type="button" class="repo-btn mono" id="btn-repo-picker">python-workspace ▾</button>
                <div class="repo-menu hidden" id="repo-menu">
                  <input id="repo-search" class="field-input" type="text" placeholder="Search projects..." />
                  <div class="repo-list" id="repo-list"></div>
                  <div class="custom-repo-row">
                    <input id="custom-repo-input" class="field-input" type="text" placeholder="Custom repo id..." />
                    <button type="button" class="btn sm primary" id="btn-add-repo">Add</button>
                  </div>
                </div>
              </div>
              <div class="picker-anchor">
                <button type="button" class="repo-btn mono" id="btn-branch-picker">branch: workspace ▾</button>
                <div class="repo-menu hidden" id="branch-menu">
                  <div class="section-label" style="margin:2px 4px;">Switch Branch</div>
                  <div class="repo-list" id="branch-list"></div>
                </div>
              </div>
              <button type="button" class="repo-btn" id="btn-bug-options">⚙ Options ▾</button>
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
        <button type="button" class="btn sm" id="tab-btn-files">Files</button>
        <button type="button" class="btn sm" id="tab-btn-compare">Compare</button>
        <button type="button" class="btn sm" id="btn-close-telemetry" style="margin-left:auto;" title="Close drawer">✕</button>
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
        <div class="progress-wrap">
          <div class="usage-row" style="margin-top:0;"><span class="crumb">Pass Rate</span><span class="mono" id="m-pass-pct">—</span></div>
          <div class="progress-track"><div class="progress-fill" id="m-pass-bar" style="width:0%;"></div></div>
          <div class="usage-row" style="margin-top:8px;"><span class="crumb">Top Failing Tool</span><span class="mono" id="m-failing-tool">None (0)</span></div>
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

      <div id="tab-files" class="hidden">
        <div class="section-label">Workspace Files</div>
        <input id="file-search" class="field-input" type="text" placeholder="Filter tracked files..." style="margin-bottom:8px;" />
        <div class="file-list" id="file-list"></div>
        <div id="file-preview" class="file-preview hidden"></div>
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
        <span class="msg-title">Workspace Connection</span>
        <button type="button" class="btn sm" id="btn-close-token">Close</button>
      </div>
      <div class="crumb">Enter the console operator token to connect this workspace to the backend.</div>
      <input id="token-input" class="field-input" type="password" placeholder="Paste operator token" />
      <button type="button" class="btn primary" id="btn-save-token" style="width:100%;">Connect</button>
      <div id="standalone-help" class="hidden">
        <div class="crumb" style="margin-top:4px;">Running in <strong style="color:var(--text);">Standalone</strong> mode (local store only). For live agent runs, start with <span class="inline-code">--host</span> or <span class="inline-code">--target</span>:</div>
        <pre class="codebox" style="margin-top:6px;">node --experimental-strip-types src/cli/workspace-ui.ts --host &lt;host-config.json&gt; --token &lt;token&gt;</pre>
      </div>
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
      <div class="file-pick-row">
        <input id="bg-file" class="file-input-hidden" type="file" accept="image/*" />
        <label for="bg-file" class="btn sm">Choose Image...</label>
        <span class="crumb" id="bg-file-name">No image selected</span>
      </div>
      <label class="crumb" for="bg-dim-range">Overlay Dim: <span id="bg-dim-val">72%</span></label>
      <input id="bg-dim-range" type="range" min="20" max="95" value="72" />
      <label class="crumb" for="bg-blur-range">Glass Blur: <span id="bg-blur-val">12px</span></label>
      <input id="bg-blur-range" type="range" min="0" max="24" value="12" />
      <button type="button" class="btn sm danger" id="btn-clear-bg">Clear Background Image</button>
    </div>
  </div>

  <script>(function () {
var triageTarget = ${JSON.stringify(target ? { id: target.id, name: target.name } : null).replaceAll('<', '\\u003c')};
${WORKSPACE_UI_SCRIPT}
${WORKSPACE_UI_UC_VIEW_SCRIPT}
${WORKSPACE_UI_WIDGETS_SCRIPT}
${WORKSPACE_UI_VIEW_SCRIPT}
})();</script>
</body>
</html>`;
}

export function sendWorkspacePage(req: IncomingMessage, res: ServerResponse, html: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': WORKSPACE_UI_CSP,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(html);
}
