/**
 * Self-contained CSS for the slop-loop Coding Agent Studio UI.
 * Clean responsive 2/3-column layout with slide-over drawers on narrow viewports,
 * rich structured cards, high-contrast theme tokens (obsidian, slate, paper),
 * and glassmorphism wallpaper support.
 */

import { TRIAGE_STYLE } from './workspace-ui-triage-style.ts';
import { WORKSPACE_UI_COMPONENTS_STYLE } from './workspace-ui-style-components.ts';

export const WORKSPACE_UI_BASE_STYLE = `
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
  --accent-hover: #ffffff;
  --ok: #22c55e;
  --ok-bg: rgba(34, 197, 94, 0.12);
  --warn: #eab308;
  --warn-bg: rgba(234, 179, 8, 0.12);
  --danger: #ef4444;
  --danger-bg: rgba(239, 68, 68, 0.12);
  --info: #38bdf8;
  --info-bg: rgba(56, 189, 248, 0.12);
  --user-bubble: #181d28;
  --code-bg: #080a0e;
  color-scheme: dark;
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
  --accent: #38bdf8;
  --accent-fg: #082032;
  --accent-hover: #7dd3fc;
  --ok: #34d399;
  --ok-bg: rgba(52, 211, 153, 0.12);
  --warn: #fbbf24;
  --warn-bg: rgba(251, 191, 36, 0.12);
  --danger: #f87171;
  --danger-bg: rgba(248, 113, 113, 0.12);
  --info: #60a5fa;
  --info-bg: rgba(96, 165, 250, 0.12);
  --user-bubble: #202838;
  --code-bg: #0f131b;
  color-scheme: dark;
}
[data-theme="paper"] {
  --bg: #f6f7f4;
  --surface: #ffffff;
  --surface-2: #eff1ec;
  --surface-3: #e3e6de;
  --border: #cdd3c7;
  --border-strong: #adb5a5;
  --text: #141619;
  --muted: #5b636e;
  --accent: #141619;
  --accent-fg: #ffffff;
  --accent-hover: #2c3138;
  --ok: #15803d;
  --ok-bg: rgba(21, 128, 61, 0.10);
  --warn: #b45309;
  --warn-bg: rgba(180, 83, 9, 0.10);
  --danger: #b91c1c;
  --danger-bg: rgba(185, 28, 28, 0.08);
  --info: #0369a1;
  --info-bg: rgba(3, 105, 161, 0.10);
  --user-bubble: #eff1ec;
  --code-bg: #f4f5f2;
  color-scheme: light;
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
::-webkit-scrollbar { width: 7px; height: 7px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 999px; }
::-webkit-scrollbar-thumb:hover { background: var(--muted); }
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
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  flex-shrink: 0;
  gap: 10px;
}
.brand { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13.5px; min-width: 0; }
.brand-name { white-space: nowrap; }
.brand-dot { width: 8px; height: 8px; border-radius: 2px; background: var(--ok); flex-shrink: 0; }
.crumb { color: var(--muted); font-weight: 400; font-size: 12px; }
.brand .crumb { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.top-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }
.icon { width: 14px; height: 14px; flex-shrink: 0; display: inline-block; vertical-align: middle; }
.pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 3px 9px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface-2);
  font-size: 11.5px; font-weight: 500; color: var(--muted);
  white-space: nowrap;
}
button.pill { cursor: pointer; font-family: inherit; }
button.pill:hover { border-color: var(--border-strong); color: var(--text); }
.pill.ok { border-color: var(--ok); color: var(--ok); background: var(--ok-bg); }
.pill.warn { border-color: var(--warn); color: var(--warn); background: var(--warn-bg); }
.pill.err { border-color: var(--danger); color: var(--danger); background: var(--danger-bg); }
.pill.info { border-color: var(--info); color: var(--info); background: var(--info-bg); }
.shell {
  flex: 1;
  display: grid;
  grid-template-columns: 248px 1fr;
  min-height: 0;
  position: relative;
}
.shell.with-inspector { grid-template-columns: 248px 1fr 356px; }
.shell.sidebar-collapsed { grid-template-columns: 0 1fr; }
.shell.sidebar-collapsed.with-inspector { grid-template-columns: 0 1fr 356px; }
.shell.sidebar-collapsed .sidebar { padding: 0; border-right: none; overflow: hidden; opacity: 0; pointer-events: none; }
.sidebar, .right-pane {
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: flex; flex-direction: column; min-height: 0;
  padding: 12px; gap: 14px; overflow-y: auto;
  transition: opacity 0.15s ease;
}
.right-pane { border-right: none; border-left: 1px solid var(--border); }
.sidebar-history { flex: 1; min-height: 0; overflow-y: auto; }
.sidebar-footer { border-top: 1px solid var(--border); padding-top: 8px; margin-top: auto; }
.drawer-backdrop { display: none; }
@media (max-width: 960px) {
  .shell, .shell.with-inspector, .shell.sidebar-collapsed, .shell.sidebar-collapsed.with-inspector {
    grid-template-columns: 1fr;
  }
  .sidebar {
    position: fixed; top: 48px; bottom: 0; left: 0; width: 264px; z-index: 35;
    box-shadow: 12px 0 32px rgba(0, 0, 0, 0.45);
    transform: translateX(0); transition: transform 0.18s ease, opacity 0.18s ease;
  }
  .shell.sidebar-collapsed .sidebar {
    transform: translateX(-100%);
    padding: 12px;
  }
  .right-pane {
    position: fixed; top: 48px; bottom: 0; right: 0; width: min(360px, 92vw); z-index: 35;
    box-shadow: -12px 0 32px rgba(0, 0, 0, 0.45);
  }
  .drawer-backdrop.open {
    display: block; position: fixed; inset: 48px 0 0 0;
    background: rgba(0, 0, 0, 0.45); z-index: 30;
  }
  .grid-2 { grid-template-columns: 1fr !important; }
  .feed { padding: 14px 14px; }
  .composer-wrap { padding: 10px 12px 14px; }
  .brand .crumb { display: none; }
}
@media (max-width: 600px) {
  .topbar { padding: 0 10px; gap: 6px; }
  .top-actions { gap: 4px; }
  .top-actions .btn.sm { padding: 4px 7px; }
  .top-actions .btn.sm > span { display: none; }
  .pill { padding: 2px 7px; font-size: 11px; }
  .center-pane.is-empty { padding: 14px 12px; }
}
.section-label {
  font-size: 11px; font-weight: 600; text-transform: uppercase;
  letter-spacing: 0.05em; color: var(--muted); margin: 2px 4px 6px;
}
.btn {
  appearance: none; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  border-radius: 8px; padding: 6px 12px;
  font-family: inherit; font-size: 12.5px; font-weight: 500;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  white-space: nowrap;
}
.btn:hover:not(:disabled) { background: var(--surface-3); border-color: var(--border-strong); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn.primary {
  background: var(--accent); color: var(--accent-fg);
  border-color: var(--accent); font-weight: 600;
}
.btn.primary:hover:not(:disabled) {
  background: var(--accent-hover); border-color: var(--accent-hover); color: var(--accent-fg);
}
.btn.danger { border-color: var(--danger); color: var(--danger); background: transparent; }
.btn.danger:hover:not(:disabled) { background: var(--danger-bg); border-color: var(--danger); }
.btn.sm { padding: 4px 9px; font-size: 12px; border-radius: 6px; }
.btn.ok { border-color: var(--ok); color: var(--ok); background: var(--ok-bg); }
.btn.warn { border-color: var(--warn); color: var(--warn); background: var(--warn-bg); }
.btn.err { border-color: var(--danger); color: var(--danger); background: var(--danger-bg); }
.btn-new { align-self: stretch; border-radius: 9px; padding: 8px 13px; }
.nav-item {
  width: 100%; text-align: left; cursor: pointer;
  padding: 7px 9px; border-radius: 7px;
  border: 1px solid transparent; background: transparent; color: var(--text);
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  font-family: inherit; font-size: 12.5px;
}
.nav-item-main { display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.nav-item-main > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-item:hover { background: var(--surface-2); }
.nav-item.active { background: var(--surface-2); border-color: var(--border-strong); font-weight: 600; }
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
.center-pane.is-empty { justify-content: center; align-items: center; padding: 20px 24px; overflow-y: auto; }
.stepper {
  width: 100%; max-width: 100%; align-self: stretch;
  display: flex; align-items: center; gap: 6px; padding: 8px 14px;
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
.center-pane.is-empty .feed { flex: 0 0 auto; padding: 0; max-width: 740px; }
.hero {
  display: flex; flex-direction: column; align-items: center; text-align: center;
  gap: 10px; margin-bottom: 16px; width: 100%;
}
.hero-badge {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 3px 10px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface);
  font-size: 11px; color: var(--muted); font-weight: 500;
}
.hero-title { font-size: 24px; font-weight: 700; letter-spacing: -0.025em; margin: 0; line-height: 1.25; }
.hero-sub { font-size: 13.5px; color: var(--muted); margin: 0; max-width: 580px; text-wrap: balance; }
.composer-wrap {
  padding: 12px 24px 16px; border-top: 1px solid var(--border);
  background: var(--surface); flex-shrink: 0; width: 100%;
}
.center-pane.is-empty .composer-wrap {
  border-top: none; background: transparent; padding: 0; max-width: 740px;
}
.composer {
  max-width: 760px; margin: 0 auto; border-radius: 12px;
  border: 1px solid var(--border-strong); background: var(--surface);
  padding: 12px 14px; display: flex; flex-direction: column; gap: 10px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.14);
}
`;

export const WORKSPACE_UI_STYLE = `${WORKSPACE_UI_BASE_STYLE}\n${WORKSPACE_UI_COMPONENTS_STYLE}\n${TRIAGE_STYLE}`;
