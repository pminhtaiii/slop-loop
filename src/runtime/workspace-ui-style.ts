/**
 * Self-contained CSS for the slop-loop Coding Agent Studio UI.
 * Clean 2-column layout (240px sidebar + centered main canvas) with
 * contextual telemetry drawer, token modal, and 3 themes (obsidian, slate, paper).
 */

export const WORKSPACE_UI_STYLE = `
:root, [data-theme="obsidian"] {
  --bg: #0b0d12;
  --surface: #11141c;
  --surface-2: #171b25;
  --surface-3: #1f2432;
  --border: #222836;
  --border-strong: #31394c;
  --text: #e7ebf3;
  --muted: #8b95a7;
  --accent: #f1f5f9;
  --accent-fg: #0b0d12;
  --ok: #22c55e;
  --ok-bg: rgba(34, 197, 94, 0.10);
  --warn: #eab308;
  --warn-bg: rgba(234, 179, 8, 0.10);
  --danger: #ef4444;
  --info: #38bdf8;
  --user-bubble: #181d28;
  --code-bg: #080a0e;
}
[data-theme="slate"] {
  --bg: #131720;
  --surface: #181d28;
  --surface-2: #1f2634;
  --surface-3: #283144;
  --border: #2a3344;
  --border-strong: #3b465c;
  --text: #eef2f7;
  --muted: #94a3b8;
  --accent: #f8fafc;
  --accent-fg: #0f172a;
  --ok: #34d399;
  --ok-bg: rgba(52, 211, 153, 0.10);
  --warn: #fbbf24;
  --warn-bg: rgba(251, 191, 36, 0.10);
  --danger: #f87171;
  --info: #60a5fa;
  --user-bubble: #202838;
  --code-bg: #0f131b;
}
[data-theme="paper"] {
  --bg: #f7f7f5;
  --surface: #ffffff;
  --surface-2: #f1f2ef;
  --surface-3: #e6e8e3;
  --border: #e2e4df;
  --border-strong: #c8ccc4;
  --text: #141619;
  --muted: #5c6470;
  --accent: #141619;
  --accent-fg: #ffffff;
  --ok: #15803d;
  --ok-bg: rgba(21, 128, 61, 0.08);
  --warn: #b45309;
  --warn-bg: rgba(180, 83, 9, 0.08);
  --danger: #b91c1c;
  --info: #0369a1;
  --user-bubble: #f1f2ef;
  --code-bg: #f4f5f2;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 13.5px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
body { display: flex; flex-direction: column; overflow: hidden; }
.bg-layer, .bg-dim {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 0;
}
.bg-layer { background-size: cover; background-position: center; background-repeat: no-repeat; }
.bg-dim { background: var(--bg); opacity: 0.72; }
.topbar, .shell { position: relative; z-index: 1; }
.topbar {
  height: 46px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  flex-shrink: 0;
  gap: 12px;
}
.brand { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13.5px; }
.brand-dot { width: 8px; height: 8px; border-radius: 2px; background: var(--ok); }
.crumb { color: var(--muted); font-weight: 400; font-size: 12px; }
.top-actions { display: flex; align-items: center; gap: 8px; }
.pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 3px 9px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface-2);
  font-size: 11.5px; font-weight: 500; color: var(--muted); cursor: pointer;
}
.pill.ok { border-color: var(--ok); color: var(--ok); background: var(--ok-bg); }
.pill.warn { border-color: var(--warn); color: var(--warn); background: var(--warn-bg); }
.pill.err { border-color: var(--danger); color: var(--danger); }
.shell {
  flex: 1;
  display: grid;
  grid-template-columns: 240px 1fr;
  min-height: 0;
}
.shell.with-inspector { grid-template-columns: 240px 1fr 296px; }
.shell.sidebar-collapsed { grid-template-columns: 0 1fr; }
.shell.sidebar-collapsed.with-inspector { grid-template-columns: 0 1fr 296px; }
.shell.sidebar-collapsed .sidebar { padding: 0; border-right: none; overflow: hidden; opacity: 0; pointer-events: none; }
@media (max-width: 1080px) {
  .shell, .shell.with-inspector { grid-template-columns: 200px 1fr; }
  .right-pane { display: none; }
}
.sidebar, .right-pane {
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: flex; flex-direction: column; min-height: 0;
  padding: 12px; gap: 14px; overflow-y: auto;
}
.right-pane { border-right: none; border-left: 1px solid var(--border); }
.section-label {
  font-size: 11px; font-weight: 600;
  letter-spacing: 0.04em; color: var(--muted); margin: 2px 4px 6px;
}
.btn {
  appearance: none; cursor: pointer;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  border-radius: 8px; padding: 6px 12px;
  font-size: 12.5px; font-weight: 500;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.btn:hover { background: var(--surface-3); border-color: var(--border-strong); }
.btn.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); font-weight: 600; }
.btn.primary:hover { opacity: 0.92; }
.btn.danger { border-color: var(--danger); color: var(--danger); background: transparent; }
.btn.sm { padding: 4px 10px; font-size: 12px; border-radius: 6px; }
.btn-new { align-self: flex-start; border-radius: 9px; padding: 6px 13px; }
.nav-item {
  width: 100%; text-align: left; cursor: pointer;
  padding: 7px 9px; border-radius: 7px;
  border: 1px solid transparent; background: transparent; color: var(--text);
  display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12.5px;
}
.nav-item:hover { background: var(--surface-2); }
.nav-item.active { background: var(--surface-2); border-color: var(--border-strong); font-weight: 500; }
.hist-row { display: flex; align-items: center; gap: 4px; }
.hist-row .nav-item { flex: 1; min-width: 0; }
.hist-actions { display: none; gap: 2px; flex-shrink: 0; }
.hist-row:hover .hist-actions { display: flex; }
.hist-act {
  border: 1px solid var(--border); background: var(--surface-2); color: var(--muted);
  border-radius: 5px; padding: 2px 5px; font-size: 10.5px; cursor: pointer;
}
.hist-act:hover { color: var(--text); border-color: var(--border-strong); }
.hist-act.pinned { color: var(--ok); border-color: var(--ok); display: inline-block; }
.center-pane { display: flex; flex-direction: column; min-height: 0; background: var(--bg); }
.center-pane.is-empty { justify-content: center; align-items: center; padding: 24px; overflow-y: auto; }
.stepper {
  display: flex; align-items: center; gap: 6px; padding: 8px 18px;
  border-bottom: 1px solid var(--border); background: var(--surface);
  overflow-x: auto; flex-shrink: 0;
}
.step-chip {
  padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 500;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); white-space: nowrap;
}
.step-chip.done { border-color: var(--ok); color: var(--ok); background: var(--ok-bg); }
.step-chip.active { border-color: var(--warn); color: var(--warn); background: var(--warn-bg); }
.feed {
  flex: 1; overflow-y: auto; padding: 18px 24px;
  display: flex; flex-direction: column; gap: 12px; width: 100%;
}
.center-pane.is-empty .feed { flex: 0 0 auto; padding: 0; max-width: 700px; }
.hero { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; margin-bottom: 18px; }
.repo-pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 3px 10px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface);
  font-size: 11.5px; color: var(--muted);
}
.hero-title { font-size: 24px; font-weight: 700; letter-spacing: -0.025em; margin: 0; }
.hero-sub { font-size: 13.5px; color: var(--muted); margin: 0; max-width: 560px; }
.composer-wrap {
  padding: 12px 24px 16px; border-top: 1px solid var(--border);
  background: var(--surface); flex-shrink: 0; width: 100%;
}
.center-pane.is-empty .composer-wrap {
  border-top: none; background: transparent; padding: 0; max-width: 700px;
}
.composer {
  max-width: 760px; margin: 0 auto; border-radius: 12px;
  border: 1px solid var(--border-strong); background: var(--surface);
  padding: 12px 14px; display: flex; flex-direction: column; gap: 10px;
}
.composer textarea, .composer input, .composer select, .field-input {
  width: 100%; background: var(--surface-2); color: var(--text);
  border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px;
  font-family: inherit; font-size: 13px; outline: none;
}
.composer textarea { background: transparent; border: none; padding: 2px 0; resize: vertical; }
.composer textarea:focus, .field-input:focus { border-color: var(--info); }
.composer-bar { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.chip-row { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 12px; }
.chip-btn {
  cursor: pointer; padding: 5px 12px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface);
  color: var(--muted); font-size: 12px; transition: border-color 0.12s, color 0.12s;
}
.chip-btn:hover { border-color: var(--border-strong); color: var(--text); }
.msg {
  max-width: 760px; width: 100%; margin: 0 auto;
  border-radius: 10px; padding: 12px 14px;
  border: 1px solid var(--border); background: var(--surface);
}
.msg.user { background: var(--user-bubble); border-color: var(--border-strong); }
.msg.approval { border-color: var(--border-strong); border-left: 3px solid var(--warn); }
.msg-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 4px; font-size: 11px; color: var(--muted); }
.msg-title { font-weight: 600; color: var(--text); font-size: 13px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
pre.codebox {
  margin: 8px 0 0; padding: 10px 12px; border-radius: 8px;
  background: var(--code-bg); border: 1px solid var(--border);
  overflow-x: auto; white-space: pre-wrap; word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px;
}
.metric-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.metric-card { padding: 9px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface-2); }
.metric-val { font-size: 15px; font-weight: 700; margin-top: 2px; }
.metric-lbl { font-size: 10.5px; color: var(--muted); }
.tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
.modal-backdrop {
  position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55);
  display: flex; align-items: center; justify-content: center; z-index: 50; padding: 16px;
}
.modal-card {
  width: 100%; max-width: 380px; background: var(--surface);
  border: 1px solid var(--border-strong); border-radius: 12px;
  padding: 16px; display: flex; flex-direction: column; gap: 10px;
}
body.has-bg .sidebar,
body.has-bg .topbar,
body.has-bg .right-pane,
body.has-bg .msg {
  background: rgba(11, 13, 18, 0.78);
  backdrop-filter: blur(var(--glass-blur, 12px));
}
body.has-bg .hero {
  background: rgba(11, 13, 18, 0.75);
  backdrop-filter: blur(var(--glass-blur, 12px));
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 18px 22px;
}
body.has-bg .composer {
  background: rgba(11, 13, 18, 0.80);
  backdrop-filter: blur(var(--glass-blur, 12px));
}
[data-theme="paper"] body.has-bg .hero,
[data-theme="paper"] body.has-bg .composer,
[data-theme="paper"] body.has-bg .sidebar,
[data-theme="paper"] body.has-bg .right-pane,
[data-theme="paper"] body.has-bg .topbar,
[data-theme="paper"] body.has-bg .msg {
  background: rgba(255, 255, 255, 0.82);
}
body.has-bg .center-pane {
  background: transparent;
}
.repo-wrap { position: relative; display: inline-flex; align-items: center; gap: 6px; }
.repo-btn {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface-2);
  color: var(--text); font-size: 12px; cursor: pointer;
}
.repo-btn:hover { border-color: var(--border-strong); background: var(--surface-3); }
.repo-menu {
  position: absolute; bottom: calc(100% + 8px); left: 0; width: 260px;
  background: var(--surface); border: 1px solid var(--border-strong);
  border-radius: 10px; padding: 8px; z-index: 40;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  display: flex; flex-direction: column; gap: 6px;
}
.repo-list { max-height: 180px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.status-dot { display: inline-block; width: 7px; height: 7px; border-radius: 999px; background: var(--ok); }
.composer-box { position: relative; }
.at-menu {
  position: absolute; bottom: calc(100% + 6px); left: 12px; width: 250px;
  background: var(--surface); border: 1px solid var(--border-strong);
  border-radius: 10px; padding: 6px; z-index: 45;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  display: flex; flex-direction: column; gap: 2px;
}
.kbd-hint { font-size: 11px; opacity: 0.72; font-weight: 500; margin-left: 6px; }
.diff-box {
  margin: 8px 0 0; padding: 8px 10px; border-radius: 8px;
  background: var(--code-bg); border: 1px solid var(--border);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px; overflow-x: auto;
}
.diff-line { white-space: pre-wrap; word-break: break-word; padding: 1px 4px; border-radius: 3px; }
.diff-add { background: rgba(34, 197, 94, 0.14); color: var(--ok); }
.diff-del { background: rgba(239, 68, 68, 0.14); color: var(--danger); }
.diff-hunk { color: var(--info); font-weight: 600; }
.cmp-table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 11.5px; }
.cmp-table th, .cmp-table td { border: 1px solid var(--border); padding: 6px 8px; text-align: left; }
.cmp-table th { background: var(--surface-2); color: var(--muted); font-weight: 600; }
.usage-details {
  margin-top: 12px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface-2); padding: 8px 10px; font-size: 12px;
}
.usage-details summary { cursor: pointer; color: var(--muted); font-weight: 500; user-select: none; }
.usage-row { display: flex; justify-content: space-between; margin-top: 6px; font-size: 12px; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.hidden { display: none !important; }
`;
