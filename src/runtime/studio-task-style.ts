/** Match the UC02 conversation layout only while the shared task composer is visible. */
export const TASK_STYLE = `
.task-only {display:none}
body:where(:has(#task-form:not(.hidden))) {
  .task-only {display:block}
  .task-heading {order:-1;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  #task-scope {color:var(--muted);font-size:13px}
  .conv-thread {min-height:0;overflow:auto;flex:1 1 auto}
  .conv-main {height:100dvh}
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
  .conv-bubble {margin:0 0 6px}
  .task-author {flex-wrap:wrap}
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
    .conv-main {height:auto;min-height:480px;flex:1 0 480px}
    .conv-composer-wrap {position:static}
    .conv-thread article:not(.task-intro) {padding-left:0}
    .task-details :is(th,td) {padding:8px}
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
