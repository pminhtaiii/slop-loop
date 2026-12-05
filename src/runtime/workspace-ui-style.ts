/**
 * Self-contained CSS for the 3-pane slop-loop Agent Workspace UI.
 * Supports three themes (aurora, cyber, pearl) with glassmorphic surfaces
 * and zero external font or stylesheet dependencies (CSP-compliant).
 */

export const WORKSPACE_UI_STYLE = `
:root, [data-theme="aurora"] {
  --bg: #070b14;
  --bg-glow-1: rgba(16, 185, 129, 0.14);
  --bg-glow-2: rgba(99, 102, 241, 0.16);
  --bg-glow-3: rgba(245, 158, 11, 0.08);
  --surface: rgba(16, 22, 38, 0.78);
  --surface-solid: #101626;
  --surface-2: rgba(25, 34, 58, 0.72);
  --border: rgba(148, 163, 184, 0.16);
  --border-strong: rgba(148, 163, 184, 0.30);
  --text: #eef2ff;
  --muted: #94a3b8;
  --accent: #34d399;
  --accent-2: #818cf8;
  --accent-glow: rgba(52, 211, 153, 0.22);
  --warn: #fbbf24;
  --danger: #f87171;
  --user-bubble: linear-gradient(135deg, rgba(99, 102, 241, 0.28), rgba(16, 185, 129, 0.22));
}
[data-theme="cyber"] {
  --bg: #060913;
  --bg-glow-1: rgba(6, 182, 212, 0.16);
  --bg-glow-2: rgba(168, 85, 247, 0.18);
  --bg-glow-3: rgba(236, 72, 153, 0.08);
  --surface: rgba(15, 19, 34, 0.80);
  --surface-solid: #0f1322;
  --surface-2: rgba(26, 32, 56, 0.76);
  --border: rgba(56, 189, 248, 0.18);
  --border-strong: rgba(168, 85, 247, 0.38);
  --text: #f0f9ff;
  --muted: #93c5fd;
  --accent: #22d3ee;
  --accent-2: #c084fc;
  --accent-glow: rgba(34, 211, 238, 0.25);
  --warn: #facc15;
  --danger: #fb7185;
  --user-bubble: linear-gradient(135deg, rgba(168, 85, 247, 0.30), rgba(6, 182, 212, 0.24));
}
[data-theme="pearl"] {
  --bg: #f1f5f9;
  --bg-glow-1: rgba(16, 185, 129, 0.10);
  --bg-glow-2: rgba(99, 102, 241, 0.12);
  --bg-glow-3: rgba(245, 158, 11, 0.06);
  --surface: rgba(255, 255, 255, 0.88);
  --surface-solid: #ffffff;
  --surface-2: rgba(241, 245, 249, 0.92);
  --border: rgba(15, 23, 42, 0.10);
  --border-strong: rgba(15, 23, 42, 0.20);
  --text: #0f172a;
  --muted: #475569;
  --accent: #059669;
  --accent-2: #4f46e5;
  --accent-glow: rgba(5, 150, 105, 0.14);
  --warn: #d97706;
  --danger: #dc2626;
  --user-bubble: linear-gradient(135deg, rgba(79, 70, 229, 0.12), rgba(5, 150, 105, 0.10));
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 13.5px;
  line-height: 1.5;
}
body {
  background-image:
    radial-gradient(circle at 15% 18%, var(--bg-glow-1), transparent 42%),
    radial-gradient(circle at 82% 14%, var(--bg-glow-2), transparent 40%),
    radial-gradient(circle at 52% 88%, var(--bg-glow-3), transparent 45%);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.topbar {
  height: 50px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  backdrop-filter: blur(16px);
  flex-shrink: 0;
  gap: 12px;
}
.brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: -0.01em; }
.brand-dot {
  width: 10px; height: 10px; border-radius: 999px;
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  box-shadow: 0 0 12px var(--accent-glow);
}
.crumb { color: var(--muted); font-weight: 500; font-size: 12.5px; }
.top-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface-2);
  font-size: 12px; color: var(--text);
}
.pill.ok { border-color: var(--accent); color: var(--accent); }
.pill.warn { border-color: var(--warn); color: var(--warn); }
.pill.err { border-color: var(--danger); color: var(--danger); }
.shell {
  flex: 1;
  display: grid;
  grid-template-columns: 260px 1fr 330px;
  min-height: 0;
}
@media (max-width: 1080px) {
  .shell { grid-template-columns: 220px 1fr; }
  .right-pane { display: none; }
}
.sidebar, .right-pane {
  background: var(--surface);
  backdrop-filter: blur(16px);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 12px;
  gap: 12px;
  overflow-y: auto;
}
.right-pane { border-right: none; border-left: 1px solid var(--border); }
.section-label {
  font-size: 11px; font-weight: 700; text-transform: uppercase;
  letter-spacing: 0.08em; color: var(--muted); margin: 4px 0;
}
.btn {
  appearance: none; cursor: pointer;
  border: 1px solid var(--border-strong);
  background: var(--surface-2); color: var(--text);
  border-radius: 10px; padding: 7px 12px;
  font-size: 12.5px; font-weight: 600;
  transition: transform 0.08s ease, border-color 0.15s ease, background 0.15s ease;
}
.btn:hover { border-color: var(--accent); }
.btn:active { transform: scale(0.98); }
.btn.primary {
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  color: #061018; border-color: transparent;
}
.btn.danger { border-color: var(--danger); color: var(--danger); }
.btn.sm { padding: 4px 9px; font-size: 11.5px; border-radius: 8px; }
.nav-item {
  width: 100%; text-align: left; cursor: pointer;
  padding: 8px 10px; border-radius: 10px;
  border: 1px solid transparent; background: transparent; color: var(--text);
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  font-size: 12.5px;
}
.nav-item:hover { background: var(--surface-2); border-color: var(--border); }
.nav-item.active { background: var(--surface-2); border-color: var(--accent); }
.center-pane {
  display: flex; flex-direction: column; min-height: 0; position: relative;
}
.stepper {
  display: flex; align-items: center; gap: 6px; padding: 10px 18px;
  border-bottom: 1px solid var(--border);
  background: var(--surface); backdrop-filter: blur(10px);
  overflow-x: auto; flex-shrink: 0;
}
.step-chip {
  padding: 4px 10px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
  border: 1px solid var(--border); color: var(--muted); white-space: nowrap;
}
.step-chip.done { border-color: var(--accent); color: var(--accent); background: var(--accent-glow); }
.step-chip.active { border-color: var(--warn); color: var(--warn); }
.feed {
  flex: 1; overflow-y: auto; padding: 20px 24px; display: flex; flex-direction: column; gap: 14px;
}
.msg {
  max-width: 820px; border-radius: 16px; padding: 13px 16px;
  border: 1px solid var(--border); background: var(--surface);
  backdrop-filter: blur(14px);
}
.msg.user {
  align-self: flex-end; background: var(--user-bubble); border-color: var(--border-strong);
}
.msg.agent { align-self: flex-start; width: 100%; }
.msg.approval { border-color: var(--warn); box-shadow: 0 0 24px rgba(251, 191, 36, 0.10); }
.msg-head {
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  margin-bottom: 6px; font-size: 11.5px; color: var(--muted);
}
.msg-title { font-weight: 700; color: var(--text); font-size: 13px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
pre.codebox {
  margin: 8px 0 0; padding: 10px 12px; border-radius: 10px;
  background: rgba(2, 6, 23, 0.55); border: 1px solid var(--border);
  overflow-x: auto; white-space: pre-wrap; word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.8px;
}
[data-theme="pearl"] pre.codebox { background: #e2e8f0; }
.composer-wrap {
  padding: 12px 24px 16px; border-top: 1px solid var(--border);
  background: var(--surface); backdrop-filter: blur(16px); flex-shrink: 0;
}
.composer {
  max-width: 860px; margin: 0 auto; border-radius: 16px;
  border: 1px solid var(--border-strong); background: var(--surface-solid);
  padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
}
.composer textarea, .composer input, .composer select, .field-input {
  width: 100%; background: var(--surface-2); color: var(--text);
  border: 1px solid var(--border); border-radius: 9px; padding: 8px 10px;
  font-family: inherit; font-size: 12.8px; outline: none;
}
.composer textarea:focus, .field-input:focus { border-color: var(--accent); }
.composer-bar { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.metric-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.metric-card {
  padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-2);
}
.metric-val { font-size: 18px; font-weight: 800; color: var(--accent); margin-top: 2px; }
.metric-lbl { font-size: 11px; color: var(--muted); }
.tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
.hidden { display: none !important; }
`;
