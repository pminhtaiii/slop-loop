/**
 * Self-contained CSS for the 3-pane slop-loop Coding Agent Workspace UI.
 * Flat Studio / IDE aesthetic with three themes (obsidian, slate, paper),
 * crisp 1px hairline borders, zero neon gradients, and zero external assets.
 */

export const WORKSPACE_UI_STYLE = `
:root, [data-theme="obsidian"] {
  --bg: #0c0e13;
  --surface: #11141b;
  --surface-2: #171b24;
  --surface-3: #1e2330;
  --border: #232936;
  --border-strong: #323a4b;
  --text: #e6eaf2;
  --muted: #8b95a7;
  --accent: #e6eaf2;
  --accent-fg: #0c0e13;
  --ok: #22c55e;
  --ok-bg: rgba(34, 197, 94, 0.10);
  --warn: #eab308;
  --warn-bg: rgba(234, 179, 8, 0.10);
  --danger: #ef4444;
  --info: #38bdf8;
  --user-bubble: #181d28;
  --code-bg: #090b0f;
}
[data-theme="slate"] {
  --bg: #131720;
  --surface: #181d28;
  --surface-2: #1f2634;
  --surface-3: #273042;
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
  --bg: #f6f6f4;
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
  font-size: 13px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.topbar {
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  flex-shrink: 0;
  gap: 12px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 13px;
  letter-spacing: -0.01em;
}
.brand-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--ok);
}
.crumb {
  color: var(--muted);
  font-weight: 400;
  font-size: 12px;
}
.top-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  font-size: 11px;
  font-weight: 500;
  color: var(--muted);
}
.pill.ok { border-color: var(--ok); color: var(--ok); background: var(--ok-bg); }
.pill.warn { border-color: var(--warn); color: var(--warn); background: var(--warn-bg); }
.pill.err { border-color: var(--danger); color: var(--danger); }
.shell {
  flex: 1;
  display: grid;
  grid-template-columns: 248px 1fr 312px;
  min-height: 0;
}
@media (max-width: 1080px) {
  .shell { grid-template-columns: 210px 1fr; }
  .right-pane { display: none; }
}
.sidebar, .right-pane {
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px;
  gap: 12px;
  overflow-y: auto;
}
.right-pane {
  border-right: none;
  border-left: 1px solid var(--border);
}
.section-label {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
  margin: 4px 2px 6px;
}
.btn {
  appearance: none;
  cursor: pointer;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  border-radius: 6px;
  padding: 6px 11px;
  font-size: 12px;
  font-weight: 500;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.btn:hover { background: var(--surface-3); border-color: var(--border-strong); }
.btn:active { opacity: 0.88; }
.btn.primary {
  background: var(--accent);
  color: var(--accent-fg);
  border-color: var(--accent);
  font-weight: 600;
}
.btn.primary:hover { opacity: 0.92; }
.btn.danger { border-color: var(--danger); color: var(--danger); background: transparent; }
.btn.sm { padding: 3px 8px; font-size: 11.5px; border-radius: 5px; }
.nav-item {
  width: 100%;
  text-align: left;
  cursor: pointer;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.nav-item:hover { background: var(--surface-2); }
.nav-item.active {
  background: var(--surface-2);
  border-color: var(--border-strong);
}
.center-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg);
}
.stepper {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  overflow-x: auto;
  flex-shrink: 0;
}
.step-chip {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--muted);
  white-space: nowrap;
}
.step-chip.done { border-color: var(--ok); color: var(--ok); background: var(--ok-bg); }
.step-chip.active { border-color: var(--warn); color: var(--warn); background: var(--warn-bg); }
.feed {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.msg {
  max-width: 820px;
  border-radius: 8px;
  padding: 11px 14px;
  border: 1px solid var(--border);
  background: var(--surface);
}
.msg.user {
  align-self: flex-end;
  background: var(--user-bubble);
  border-color: var(--border-strong);
}
.msg.agent { align-self: flex-start; width: 100%; }
.msg.approval {
  border-color: var(--border-strong);
  border-left: 3px solid var(--warn);
}
.msg-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--muted);
}
.msg-title { font-weight: 600; color: var(--text); font-size: 12.8px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
pre.codebox {
  margin: 8px 0 0;
  padding: 9px 11px;
  border-radius: 6px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.45;
}
.composer-wrap {
  padding: 10px 20px 14px;
  border-top: 1px solid var(--border);
  background: var(--surface);
  flex-shrink: 0;
}
.composer {
  max-width: 820px;
  margin: 0 auto;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--bg);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.composer textarea, .composer input, .composer select, .field-input {
  width: 100%;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 7px 9px;
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
}
.composer textarea:focus, .field-input:focus { border-color: var(--info); }
.composer-bar { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.metric-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.metric-card {
  padding: 9px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-2);
}
.metric-val { font-size: 16px; font-weight: 700; color: var(--text); margin-top: 2px; }
.metric-lbl { font-size: 10.5px; color: var(--muted); }
.tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
.hero {
  max-width: 760px;
  width: 100%;
  margin: auto;
  padding: 24px 8px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.hero-title { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; margin: 0; }
.hero-sub { font-size: 13px; color: var(--muted); margin: 4px 0 0; }
.card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.starter-card {
  text-align: left;
  cursor: pointer;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.starter-card:hover { border-color: var(--border-strong); background: var(--surface-2); }
.starter-title { font-weight: 600; font-size: 12.5px; display: flex; justify-content: space-between; align-items: center; }
.starter-desc { font-size: 11.5px; color: var(--muted); line-height: 1.4; }
.hidden { display: none !important; }
`;
