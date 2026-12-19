/** Match the UC02 conversation layout only while the shared task composer is visible. */
export const TASK_STYLE = `
.task-only {display:none}
body:has(#task-form:not(.hidden)) {
  --bg:#fffefc; --soft:#f5f4ef; --line:#e5e4dd; --active:#fbe5d8; --accent:#ac4119;
  font-size:16px;
  .task-only {display:block}
  .conv-sidebar {position:sticky;top:0;align-self:start;height:100dvh;overflow:auto;padding:20px 16px}
  .conv-brand {font-size:21px;margin-bottom:12px}
  .conv-brand:before,.task-author:before {content:"∞" / "";color:var(--accent);font:bold 29px/1 Arial}
  .conv-brand ~ div.muted,.conv-topbar > strong {display:none}
  #task-new {text-align:left;padding:11px;box-shadow:0 2px 3px #27231808}
  .conv-nav button:before {font:18px/1 "Segoe UI Symbol";width:20px;content:"◇" / "";text-align:center}
  button[data-conv-wf=questions]:before {content:"☵" / ""}
  button[data-conv-wf=triage]:before {content:"◎" / ""}
  button[data-conv-wf=repair]:before {content:"⚒" / ""}
  button[data-conv-wf=recovery]:before {content:"↺" / ""}
  button[data-conv-wf=review]:before {content:"✓" / ""}
  .conv-sidebar > .conv-label:has(+ #task-history),#task-history ~ * {order:1}
  #task-history {margin-bottom:auto;flex-shrink:0}
  #task-history button {display:block;width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;text-align:left;border:none;background:none;font-size:13px;padding:10px}
  #task-history button:hover,#task-history [aria-current] {background:#e8e7df;font-weight:600}
  .conv-topbar {min-height:64px;padding:12px 26px;font-size:15px}
  .task-heading {order:-1;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  #task-scope {color:var(--muted);font-size:13px}
  .conv-thread {width:min(854px,100%);padding:26px 22px;gap:26px;min-height:0;overflow:auto;flex:1 1 auto}
  .conv-main {height:100dvh}
  .conv-inspector {width:min(846px,100%);margin-bottom:0}
  .conv-inspector details {border:0;background:none;font-size:13px;color:var(--muted);padding:0}
  .conv-composer-wrap {border:none;padding-bottom:20px}
  #task-form {width:min(830px,100%);border-radius:22px;padding:14px 18px;box-shadow:0 4px 20px #35321f0c,0 1px 4px #35321f09;background:white}
  #task-form .conv-fields {grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:12px}
  #task-form:has(#version:required) .conv-fields {grid-template-columns:1fr 1fr auto}
  #task-form label {font-size:13px;color:var(--muted)}
  #task-form input {display:block;width:100%;margin-top:4px;background:white;color:var(--fg);font-size:15px}
  #task-form button {border-radius:24px}
  #task-form :is(#actions,#task-status):empty {display:none}
  #task-status {font-size:14px;overflow-wrap:anywhere}
  .task-intro {margin:auto;text-align:center}
  .task-intro h2 {font-size:24px;margin:0;letter-spacing:-.5px}
  .task-intro p {font-size:15px;color:var(--muted);margin:8px auto;max-width:480px}
  .task-intro:before {content:"∞" / "";display:block;font:bold 44px/1 Arial;color:var(--accent);margin-bottom:12px}
  .conv-thread article:not(.task-intro) {display:flex;flex-direction:column;gap:12px;padding-left:42px}
  .conv-bubble {margin:0 0 6px;background:#f8e9df;padding:13px 20px;max-width:88%;border:0;border-radius:21px 21px 4px 21px;font-weight:500}
  .task-author {display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-weight:650;margin-left:-42px}
  .task-author:before {background:#bd4c24;color:white;text-align:center;line-height:31px;width:31px;border-radius:10px}
  .task-result {font-size:13px;border-radius:18px;background:var(--soft);font-weight:500;padding:3px 10px;max-width:100%}
  .task-result.positive {background:#e4f5eb;color:#116246}
  .task-result.attention {background:#fff0d9;color:#844504}
  .task-result.unavailable {background:#fceae5;color:#923721}
  .task-activity {order:2;align-self:flex-end;color:var(--muted);font-size:13px}
  .task-activity p {margin:4px 0}
  .task-details summary {width:fit-content;font-size:14px;color:#565751}
  .task-details table {width:100%;table-layout:fixed;border:1px solid var(--line);border-spacing:0;border-radius:10px;overflow:hidden;text-align:left;margin-top:9px;font-size:14px}
  .task-details :is(th,td) {padding:9px 14px;vertical-align:top}
  .task-details th {width:26%;background:var(--soft);color:#565751;font-weight:600}
  .task-details tr+tr > * {border-top:1px solid var(--line)}
  @media(max-width:840px){
    & {display:flex;flex-direction:column}
    .conv-sidebar {display:grid;grid-template-columns:minmax(0,1fr) auto;align-self:stretch;height:auto;position:static;padding:10px 12px;gap:7px}
    .conv-sidebar > .conv-label,.conv-sidebar > .muted {display:none}
    .conv-nav,#task-history {grid-column:1/-1}
    .conv-nav {gap:3px}
    .conv-nav button {padding:5px 7px}
    #task-new {padding:6px 10px}
    #task-history:empty {display:none}
    #task-history:not(:empty) {display:flex;gap:6px;overflow:auto}
    #task-history .conv-label {display:none}
    #task-history button {width:auto;flex:none;max-width:80%;padding:6px 10px}
    #conv-token-input {width:100%;font-size:14px}
    .conv-brand {margin:0}
    .conv-main {height:auto;min-height:480px;flex:1 0 480px}
    .conv-thread {padding:20px 12px}
    .conv-topbar {padding:10px 12px}
    .conv-composer-wrap {position:static;padding:10px 12px}
    .conv-thread article:not(.task-intro) {padding-left:0}
    .task-author {margin:0}
    .task-details :is(th,td) {padding:8px}
    #task-form {padding:12px}
  }
  @media(max-width:560px){
    #task-form:has(#version:required) .conv-fields {grid-template-columns:1fr 1fr}
    #task-form:has(#version:required) .primary {grid-column:1/-1}
    .task-heading {gap:6px}
    .conv-bubble {font-size:14px;padding:10px 14px}
    .task-details th {width:32%}
  }
}
`;
