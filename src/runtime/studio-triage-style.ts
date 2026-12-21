export const TRIAGE_STYLE = `
.studio-chat:has([data-conv-wf=triage][aria-pressed=true]) {
  & .conv-main:has(.tri-intro) .conv-thread {flex:0 0 auto;margin-top:auto;text-align:center}
  & .conv-inspector {order:3;margin-bottom:20px}
  & .conv-main:has(.tri-intro) .conv-inspector {margin-bottom:auto;padding-bottom:32px}
  & .conv-composer-wrap {position:static}
  & .conv-main:has(.tri-locked) .conv-composer-wrap,.tri-locked {display:none}
  & .conv-thread:has(.tri-report) {width:min(1160px,100%)}
  & .conv-thread > * {min-width:0}
  & .conv-composer {position:relative;padding:18px;gap:12px}
  & #conv-slice-fields {grid-template-columns:1fr;gap:12px}
  & #conv-slice-fields label {display:grid;gap:5px;font-size:13px}
  & #conv-slice-fields .conv-input {width:100%;font-size:16px}
  & #triage-title {background:none;font-weight:600;border-width:0 0 1px;border-radius:0;padding:8px 2px 14px}
  & #conv-prompt-input {width:100%;flex-basis:100%;min-height:100px;background:none;padding:4px 2px}
  & .conv-composer-row {justify-content:flex-end}
  & .tri-example {position:absolute;bottom:18px;left:16px;border-color:transparent;background:none;font-size:13px;padding:8px}
  & #conv-submit-btn {border-radius:10px}
  & .tri-project {font-size:13px;overflow-wrap:anywhere;color:var(--muted)}
  & .tri-project summary {cursor:pointer}
  & .conv-activity {font-size:13px;color:var(--muted)}
}
.tri-intro h1 {font-size:clamp(23px,3vw,32px);margin:0 0 10px}
.tri-intro h1:before {content:"◎" / "";display:block;width:50px;margin:0 auto 18px;font:30px/50px system-ui;background:var(--active);color:var(--accent);border-radius:16px}
.tri-intro p {font-size:15px;margin:0 auto;max-width:56ch;line-height:1.6}
.tri-progress,.tri-actions.conv-card,.tri-badges {display:flex;flex-flow:row wrap;align-items:center;gap:10px}
.tri-progress:before {content:"";height:10px;width:10px;background:var(--accent);border-radius:50%}
.tri-progress span {font-size:14px;color:var(--muted)}
.tri-actions.conv-card {padding:12px 0;border:0;border-top:1px solid var(--line);justify-content:space-between;font-size:13px;color:var(--muted)}
.tri-actions strong {font-weight:400}
.tri-report {display:grid;gap:24px;line-height:1.6}
.tri-report p,.tri-report h3 {margin:0;white-space:pre-wrap}
.tri-findings,.tri-sources {min-width:0;display:flex;flex-direction:column;gap:16px}
.tri-badges > * {border-radius:6px;font-size:13px;background:var(--soft);padding:4px 9px}
.tri-badges span:last-child {background:var(--active);color:var(--accent);font-weight:650}
.tri-finding strong,.tri-impact > :not(summary) {margin-top:12px}
.tri-copy {margin-top:12px;font-size:13px}
.tri-next strong {display:block;margin-bottom:5px}
.tri-next {border-top:1px solid var(--line);padding-top:16px}
.tri-next strong {color:var(--accent)}
.tri-report summary {cursor:pointer;font-weight:600;font-size:14px}
.tri-report .muted {font-size:13px}
.tri-impact,.tri-sources .conv-artifact {padding:12px 14px;border-radius:10px;background:var(--surface);border:1px solid var(--line)}
.tri-sources .conv-artifact-head {display:list-item;color:var(--accent);font-family:Consolas,monospace}
.tri-sources summary span {display:block;font:13px/1.6 system-ui;margin-top:4px}
.tri-sources .conv-artifact pre {white-space:pre;overflow:auto;max-height:52vh;background:var(--bg);border-radius:8px;padding:10px;font:13px/1.7 Consolas,monospace}
.tri-sources code:before {content:attr(data-line);display:inline-block;min-width:4ch;color:var(--muted);margin-right:2ch;text-align:right}
@media(min-width:1060px){
  .tri-report:has(.tri-sources) {grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)}
  .tri-sources {border-left:1px solid var(--line);padding-left:24px}
}
@media(max-width:480px){
  .studio-chat .conv-composer .tri-example {position:static;justify-self:start;order:3}
}
`;
