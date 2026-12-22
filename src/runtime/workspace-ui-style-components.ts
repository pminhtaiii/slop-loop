/**
 * Component styles (cards, code viewer, timeline, diff viewer, modals, popovers)
 * for the slop-loop Coding Agent Studio UI.
 */

export const WORKSPACE_UI_COMPONENTS_STYLE = `
.composer textarea, .composer input, .composer select, .field-input {
  width: 100%; background: var(--surface-2); color: var(--text);
  border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px;
  font-family: inherit; font-size: 13px; outline: none;
}
.composer > textarea { background: transparent; border: none; padding: 2px 0; resize: vertical; min-height: 60px; }
.composer > textarea:focus, .field-input:focus { border-color: var(--info); }
.composer-bar { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.chip-row { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 12px; }
.chip-btn {
  cursor: pointer; padding: 5px 12px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface);
  color: var(--muted); font-family: inherit; font-size: 12px;
  transition: border-color 0.12s, color 0.12s, background 0.12s;
}
.chip-btn:hover { border-color: var(--border-strong); color: var(--text); background: var(--surface-2); }
.msg {
  max-width: 760px; width: 100%; margin: 0 auto;
  border-radius: 10px; padding: 12px 14px;
  border: 1px solid var(--border); background: var(--surface);
  text-align: left;
}
.msg.user { background: var(--user-bubble); border-color: var(--border-strong); }
.msg.approval { border-color: var(--border-strong); border-left: 3px solid var(--warn); }
.msg.error { border-color: var(--danger); border-left: 3px solid var(--danger); background: var(--danger-bg); }
.msg.notice-info { border-color: var(--border-strong); border-left: 3px solid var(--info); }
.msg-head {
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  margin-bottom: 6px; font-size: 11.5px; color: var(--muted); flex-wrap: wrap;
}
.msg-title { font-weight: 600; color: var(--text); font-size: 13.5px; margin-bottom: 4px; }
.mono { font-family: "JetBrains Mono", "Cascadia Code", Consolas, "Segoe UI", ui-monospace, monospace; font-size: 11.5px; }
.crumb-meta { opacity: 0.7; font-size: 11px; }
.inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px;
  padding: 1px 5px; border-radius: 4px; background: var(--surface-2); border: 1px solid var(--border);
}
.rich-text { display: flex; flex-direction: column; gap: 8px; font-size: 13px; line-height: 1.55; }
.rich-text p { margin: 0; }
.rich-text h3, .rich-text h4 { margin: 4px 0 0; font-size: 13.5px; font-weight: 650; }
.rich-text ul, .rich-text ol { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.code-wrap { margin-top: 6px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--code-bg); }
.code-bar {
  display: flex; justify-content: space-between; align-items: center;
  padding: 4px 10px; border-bottom: 1px solid var(--border);
  background: var(--surface-2); font-size: 11px; color: var(--muted);
}
.code-wrap pre.codebox { margin: 0; border: none; border-radius: 0; }
pre.codebox {
  margin: 8px 0 0; padding: 10px 12px; border-radius: 8px;
  background: var(--code-bg); border: 1px solid var(--border);
  overflow-x: auto; white-space: pre-wrap; word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px;
}
.kv-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px; margin-top: 8px;
}
.kv-item {
  padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--surface-2);
}
.kv-label { font-size: 10.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.kv-value { font-size: 12.5px; font-weight: 600; margin-top: 2px; word-break: break-word; }
.tag-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.citation-card {
  margin-top: 6px; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--surface-2);
  display: flex; flex-direction: column; gap: 4px;
}
.metric-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.metric-card { padding: 9px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface-2); }
.metric-val { font-size: 15px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
.metric-lbl { font-size: 10.5px; color: var(--muted); }
.tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
.modal-backdrop {
  position: fixed; inset: 0; background: rgba(0, 0, 0, 0.58);
  display: flex; align-items: center; justify-content: center; z-index: 50; padding: 16px;
}
.modal-card {
  width: 100%; max-width: 400px; background: var(--surface); color: var(--text);
  border: 1px solid var(--border-strong); border-radius: 12px;
  padding: 16px; display: flex; flex-direction: column; gap: 10px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
}
.file-pick-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.file-input-hidden { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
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
  background: rgba(255, 255, 255, 0.84);
}
body.has-bg .center-pane { background: transparent; }
.repo-wrap { position: relative; display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.picker-anchor { position: relative; display: inline-flex; }
.repo-btn {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface-2);
  color: var(--text); font-family: inherit; font-size: 12px; cursor: pointer;
  max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.repo-btn:hover { border-color: var(--border-strong); background: var(--surface-3); }
.repo-btn.ok { border-color: var(--info); color: var(--info); background: var(--info-bg); }
.repo-menu {
  position: absolute; bottom: calc(100% + 8px); left: 0; width: 260px; max-width: 82vw;
  background: var(--surface); border: 1px solid var(--border-strong);
  border-radius: 10px; padding: 8px; z-index: 40;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  display: flex; flex-direction: column; gap: 6px;
}
.repo-list { max-height: 200px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.repo-list .nav-item > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.custom-repo-row { display: flex; gap: 6px; align-items: center; }
.composer-box { position: relative; }
.at-menu {
  position: absolute; bottom: calc(100% + 6px); left: 12px; width: min(320px, calc(100% - 24px));
  max-height: 210px; overflow-y: auto;
  background: var(--surface); border: 1px solid var(--border-strong);
  border-radius: 10px; padding: 6px; z-index: 45;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  display: flex; flex-direction: column; gap: 2px;
}
.at-menu.open-down { bottom: auto; top: calc(100% + 6px); }
.kbd-hint { font-size: 11px; opacity: 0.72; font-weight: 500; margin-left: 2px; }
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
.diff-stats {
  display: flex; align-items: center; gap: 10px; font-size: 11px;
  padding-bottom: 6px; margin-bottom: 6px; border-bottom: 1px solid var(--border);
}
.diff-stat-add { color: var(--ok); font-weight: 600; }
.diff-stat-del { color: var(--danger); font-weight: 600; }
.progress-wrap { margin-top: 10px; display: flex; flex-direction: column; gap: 5px; }
.progress-track { height: 6px; border-radius: 999px; background: var(--surface-3); overflow: hidden; }
.progress-fill { height: 100%; background: var(--ok); border-radius: 999px; transition: width 0.25s ease; }
.file-list { max-height: 180px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; border: 1px solid var(--border); border-radius: 8px; padding: 4px; background: var(--surface-2); }
.file-preview { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.code-viewer {
  max-height: 360px; overflow: auto; border: 1px solid var(--border); border-radius: 8px;
  background: var(--code-bg); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px;
}
.code-line { display: flex; gap: 8px; padding: 1px 8px; white-space: pre; }
.code-line.hl { background: var(--warn-bg); border-left: 2px solid var(--warn); }
.code-ln { color: var(--muted); user-select: none; min-width: 28px; text-align: right; opacity: 0.65; }
.timeline { display: flex; flex-direction: column; gap: 10px; position: relative; padding-left: 16px; }
.timeline::before { content: ""; position: absolute; left: 5px; top: 8px; bottom: 8px; width: 2px; background: var(--border-strong); }
.timeline-step { position: relative; }
.timeline-dot {
  position: absolute; left: -16px; top: 14px; width: 12px; height: 12px;
  border-radius: 999px; background: var(--ok); border: 2px solid var(--bg);
}
.timeline-dot.warn { background: var(--warn); }
.timeline-dot.err { background: var(--danger); }
.citation-card.clickable { cursor: pointer; transition: border-color 0.12s ease; }
.citation-card.clickable:hover { border-color: var(--info); }
.hist-sub { font-size: 10px; padding: 1px 5px; border-radius: 4px; background: var(--surface-3); color: var(--muted); text-transform: uppercase; flex-shrink: 0; }
.cmp-table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 11.5px; }
.cmp-table th, .cmp-table td { border: 1px solid var(--border); padding: 6px 8px; text-align: left; }
.cmp-table th { background: var(--surface-2); color: var(--muted); font-weight: 600; }
.usage-details {
  margin-top: 8px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface-2); padding: 8px 10px; font-size: 12px;
}
.usage-details summary { cursor: pointer; color: var(--muted); font-weight: 500; user-select: none; }
.usage-row { display: flex; justify-content: space-between; margin-top: 6px; font-size: 12px; gap: 8px; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.hidden { display: none !important; }
`;
