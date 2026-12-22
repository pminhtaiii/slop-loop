import { RAG_STYLE } from './studio-rag-style.ts';
/** Conversational Studio Prototype A stylesheet with responsive 390px layout and scrollable artifacts. */
export const CONVERSATION_UI_STYLE = `
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; max-width: 100%; overflow-x: clip; }
body {
  font: 15px/1.5 'Segoe UI', Arial, sans-serif;
  background: var(--bg); color: var(--fg);
  --bg: #fffefa; --fg: #222421; --muted: #686c66; --line: #dedfd9;
  --soft: #f3f3ee; --accent: #bf481d; --ok: #147652; --bad: #b54534;
  --add: #e4f5eb; --del: #fceae5; --active: #ffe8d9;
  --surface: #fff; --bubble: #f8e9df;
  min-height: 100dvh; display: grid; grid-template-columns: 248px minmax(0, 1fr);
}
body[data-studio-theme="slate"], body[data-studio-theme="obsidian"] {
  color-scheme: dark;
  --bg:#202937; --fg:#f1f4fa; --muted:#bac6d8; --line:#475469;
  --soft:#293547; --surface:#243041; --active:#624032; --accent:#ffab85;
  --bubble:#38465b; --ok:#88e0b9; --bad:#ffad9e; --add:#183d36; --del:#502d32;
}
body[data-studio-theme="obsidian"] {
  --bg:#141415; --fg:#f3f0ed; --muted:#bbb5b0; --line:#474343;
  --soft:#222123; --surface:#1c1b1d; --bubble:#352b28; --active:#50352c;
}
#conv-operator {margin-top:auto;min-width:0}
#conv-operator summary,#conv-theme {border:1px solid var(--line);border-radius:9px;background:var(--bg);padding:6px 10px;font-size:13px}
.conv-operator-fields {display:grid;gap:6px;padding-top:8px}
#conv-operator input {width:100%}
.conv-theme-picker {position:relative;max-width:100%}
#conv-theme {max-width:100%;appearance:none;padding-inline:12px 32px;cursor:pointer}
.conv-theme-picker::after {
  content:""; position:absolute; pointer-events:none; inset-inline-end:12px; top:50%;
  width:7px; height:7px; border:solid currentColor; border-width:0 1.5px 1.5px 0;
  transform:translateY(-70%) rotate(45deg);
}
@media(max-width:760px){#conv-operator {grid-column:1/-1;justify-self:start;width:min(100%,248px)}}
button, input, textarea, select { font: inherit; color: inherit; }
.repair-steps { overflow-wrap: anywhere; }
.repair-steps .repair-toggle { display:flex; align-items:center; gap:8px; text-align:left; color:var(--muted); background:transparent; border:0; padding:6px 0; font-size:14px; }
.repair-toggle::after { content:""; width:6px; height:6px; flex:none; border:solid currentColor; border-width:1.5px 1.5px 0 0; transform:rotate(45deg); }
.repair-toggle[aria-expanded=true]::after { transform:rotate(135deg); }
.repair-toggle[aria-expanded=false] ~ :is(.repair-routine,.tool-history,.tool-success,.conv-confirmed[data-transition="assignment_start"]) { display:none; }
.repair-wait { font-weight: 600; margin-bottom: 6px; }
.repair-step summary { padding: 6px 0; }
.repair-step p { margin: 0 0 8px; padding: 10px; border-radius: 8px; background: var(--soft); white-space: pre-wrap; }
.conv-commentary-feed { display: flex; flex-direction: column; gap: 8px; margin: 6px 0 10px; min-width: 0; }
.conv-commentary, .conv-confirmed { border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; background: var(--surface); min-width: 0; overflow-wrap: anywhere; }
.conv-commentary { border-style: dashed; }
.conv-confirmed { border-left: 3px solid var(--accent); background: var(--soft); }
.conv-commentary-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px; margin-bottom: 4px; }
.conv-commentary-text { margin: 0; white-space: pre-wrap; font-size: 14px; }
.conv-tag { font-size: 11px; padding: 1px 7px; border-radius: 99px; border: 1px solid var(--line); color: var(--muted); background: var(--bg); }
.conv-tag.confirmed { color: var(--fg); border-color: var(--accent); }
button, summary { cursor: pointer; }
button {
  border: 1px solid var(--line); background: var(--bg); border-radius: 9px;
  padding: 8px 14px; font-size: 14px; font-weight: 500;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
}
button:hover:not(:disabled), summary:hover { background: var(--soft); }
button:disabled { opacity: 0.48; cursor: not-allowed; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible, a:focus-visible {
  outline: 2px solid var(--accent); outline-offset: 2px;
}
.primary { background: #c2410c; color: #ffffff; border-color: transparent; font-weight: 600; }
.primary:hover:not(:disabled) { background: #9a3412; }
body:is([data-studio-theme="slate"],[data-studio-theme="obsidian"]) .primary { background: #c2410c; color: #ffffff; }
body:is([data-studio-theme="slate"],[data-studio-theme="obsidian"]) .primary:hover:not(:disabled) { background: #9a3412; }
.danger { border-color: var(--bad); color: var(--bad); }
.hidden, [hidden] { display: none !important; }
.conv-sidebar {
  background: var(--soft); border-right: 1px solid var(--line);
  padding: 18px 14px; display: flex; flex-direction: column; gap: 10px;
}
.conv-brand { display: flex; align-items: center; gap: 9px; font-weight: 700; font-size: 18px; letter-spacing: -0.4px; }
.conv-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); font-weight: 700; margin-top: 8px; }
.conv-nav { display: flex; flex-direction: column; gap: 4px; }
.conv-nav button { justify-content: flex-start; border-color: transparent; background: transparent; padding: 8px 10px; text-align: left; }
.conv-nav button.chosen { background: var(--active); color: var(--accent); font-weight: 600; }
.conv-main { display: flex; flex-direction: column; min-width: 0; min-height: 100dvh; }
.conv-topbar {
  min-height: 56px; border-bottom: 1px solid var(--line); padding: 8px 20px;
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  position: sticky; top: 0; background: var(--bg); z-index: 4;
}
.conv-topbar .grow { flex: 1 1 auto; }
.conv-badge { font-size: 12px; color: var(--muted); background: var(--soft); padding: 4px 8px; border-radius: 99px; border: 1px solid var(--line); }
.conv-thread {
  overflow-wrap: anywhere;
  width: min(880px, 100%); margin: 0 auto; padding: 24px 20px;
  display: flex; flex-direction: column; gap: 16px; flex: 1 0 auto;
}
.conv-bubble { align-self: flex-end; max-width: min(85%, 560px); background: var(--soft); padding: 11px 15px; border-radius: 15px 15px 4px 15px; border: 1px solid var(--line); }
.conv-card { border: 1px solid var(--line); border-radius: 12px; background: var(--bg); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.conv-card.error { border-color: var(--bad); background: var(--del); }
.conv-card.approval { border-left: 4px solid var(--accent); }
.inline-approval { border-inline-start: 3px solid var(--accent); padding: 4px 16px; overflow-wrap: anywhere; min-width: 0; }
.inline-approval > strong { display:block; font-size:17px; }
.inline-approval > code { display:inline-block; margin-top:8px; padding:3px 7px; border-radius:6px; background:var(--soft); max-width:100%; }
.inline-approval p { margin:8px 0; }
.approval-review > summary { display:list-item; width:fit-content; padding:8px 14px; border-radius:20px; background:var(--fg); color:var(--bg); font-weight:600; }
.approval-review > summary:hover { background:var(--fg); text-decoration:underline; }
.approval-meta { color:var(--muted); font-size:13px; }
.approval-review .conv-actions { margin-top:10px; }
.conv-activity summary { font-size: 13px; color: var(--muted); font-weight: 600; }
.conv-log { display: flex; align-items: baseline; gap: 8px; padding: 3px 0; font-size: 13px; color: var(--muted); }
.conv-log .ok { color: var(--ok); font-weight: 700; }
.conv-log .bad { color: var(--bad); font-weight: 700; }
.conv-artifact { border: 1px solid var(--line); border-radius: 10px; overflow: hidden; background: var(--surface); min-width: 0; }
.conv-artifact-head { padding: 8px 12px; background: var(--soft); border-bottom: 1px solid var(--line); font-size: 12.5px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.conv-artifact pre {
  margin: 0; padding: 10px 12px; overflow-x: auto; max-width: 100%;
  font: 12.5px/1.55 ui-monospace, Consolas, monospace; white-space: pre;
}
.conv-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-top: 4px; }
.conv-composer-wrap { position: sticky; bottom: 0; background: var(--bg); border-top: 1px solid var(--line); padding: 12px 20px; }
.conv-composer {
  width: min(880px, 100%); margin: 0 auto; display: flex; flex-direction: column; gap: 8px;
  border: 1px solid var(--line); border-radius: 12px; padding: 12px; background: var(--bg);
}
.conv-composer-row { display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap; }
.conv-composer textarea, .conv-input {
  flex: 1 1 200px; min-width: 0; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; background: var(--bg);
}
.conv-sidebar .conv-input { flex: none; }
.conv-input, .conv-fields > * { min-width: 0; max-width: 100%; }
.conv-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); gap: 8px; }
.conv-kv { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
.conv-kv-cell { background: var(--soft); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
.conv-kv-label { font-size: 11px; color: var(--muted); text-transform: uppercase; }
.conv-inspector { width: min(880px, 100%); margin: 0 auto 12px; padding: 0 20px; }
.conv-inspector details { border: 1px solid var(--line); border-radius: 12px; padding: 8px 12px; background: var(--soft); }
.mono { font-family: ui-monospace, Consolas, monospace; font-size: 12px; word-break: break-word; }
.muted { color: var(--muted); font-size: 13px; }
.ok-text { color: var(--ok); }
.bad-text { color: var(--bad); }
@media (max-width: 760px) {
  body { display: block; }
  .conv-sidebar { border-right: none; border-bottom: 1px solid var(--line); padding: 12px; }
  .conv-nav { flex-direction: row; flex-wrap: nowrap; overflow-x: auto; gap: 8px; padding-bottom: 4px; -webkit-overflow-scrolling: touch; }
  .conv-nav button { flex: 0 0 auto; white-space: nowrap; padding: 8px 12px; font-size: 14px; }
  .conv-topbar, .conv-thread, .conv-composer-wrap, .conv-inspector { padding-left: 12px; padding-right: 12px; }
  .conv-actions button { flex: 1 1 auto; }
  .conv-topbar { position: static; }
}
${RAG_STYLE}
.rag-chat:not(:has([data-conv-wf="questions"].chosen)) :is(.question-only,#rag-project) { display:none }
.repair-chat .conv-thread > * { overflow-wrap:anywhere; min-width:0 }
.repair-chat #approval-form { display:flex; align-items:end; flex-wrap:wrap; gap:12px }
.repair-chat #approval-form label { flex:1; min-width:0 }
.repair-chat .conv-thread button, .repair-chat summary { scroll-margin-block:90px 340px }
`;
