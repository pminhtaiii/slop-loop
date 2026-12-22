export const TRIAGE_STYLE = `
.studio-chat:has([data-conv-wf=triage][aria-pressed=true]) {
  & .conv-main:has(.tri-intro) .conv-thread {flex:0 0 auto;margin-top:auto;text-align:center}
  & .conv-inspector {order:3;margin-bottom:20px}
  & .conv-main:has(.tri-intro) .conv-inspector {margin-bottom:auto;padding-bottom:32px}
  & .conv-composer-wrap {position:static}
  & .conv-main:has(.tri-intro) .conv-composer-wrap {padding-top:0}
  & .tri-project {grid-row:1}
  & .conv-activity summary {cursor:pointer}
  @media(max-width:480px){ & .tri-example {position:static;justify-self:start;order:3} }
  & .conv-main:has(.tri-locked) .conv-composer-wrap,.tri-locked {display:none}
  & .conv-thread {gap:22px}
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
  & .conv-activity {order:4;font-size:13px;color:var(--muted)}
}
.tri-intro h1 {font-size:clamp(23px,3vw,32px);margin:0 0 10px}
.tri-intro h1:before {content:"◎" / "";display:block;width:50px;margin:0 auto 18px;font:30px/50px system-ui;background:var(--active);color:var(--accent);border-radius:16px}
.tri-intro p {font-size:15px;margin:0 auto;max-width:68ch;text-wrap:balance;line-height:1.6}
.tri-reply.rag-answer code {background:var(--active);color:var(--accent)}
.tri-jump {display:flex;align-items:center;gap:8px}
.tri-jump .conv-input {width:8em;flex:0 1 auto}
.tri-jump button {font-size:13px}
#rag-panel .tri-code {position:relative;max-height:48dvh;overscroll-behavior:contain}
#rag-panel .tri-code.tri-wrap {white-space:pre-wrap;overflow-wrap:anywhere;padding:14px}
#rag-panel .tri-current {background:#54341f;border-color:#ffa56b;color:white}
.tri-progress,.tri-actions.conv-card,.tri-badges {display:flex;flex-flow:row wrap;align-items:center;gap:10px}
.tri-progress:before {flex-shrink:0;content:"";height:10px;width:10px;background:var(--accent);border-radius:50%}
.tri-progress span {font-size:14px;color:var(--muted)}
.tri-actions.conv-card {padding:12px 0;border:0;border-top:1px solid var(--line);justify-content:space-between;font-size:13px;color:var(--muted)}
.tri-actions strong {font-weight:400}
.tri-reply {display:flex;flex-direction:column;gap:12px;min-width:0}
.tri-reply .rag-name:before {color:var(--accent);background:var(--active)}
.tri-findings {display:flex;flex-direction:column;gap:12px;line-height:1.6}
.tri-reply .tri-basis {font-weight:600}
.tri-report p,.tri-report h3 {margin:0;white-space:pre-wrap}
.tri-report section > strong {display:block;margin-bottom:3px}
.tri-badges > * {border-radius:7px;font-size:13px;background:var(--soft);padding:3px 9px}
.tri-badges > span:last-child {background:var(--active);color:var(--accent);font-weight:650}
.tri-basis {color:var(--muted);font-size:14px}
.tri-impact,.tri-report .muted {font-size:13px;color:var(--muted)}
.tri-impact > :not(summary) {margin-top:10px}
.tri-impact summary {cursor:pointer;width:fit-content}
.tri-class {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tri-class strong {border-left:1px solid var(--line);padding-left:8px}
.tri-finding p {text-wrap:pretty}
.tri-line > strong {margin-right:4px}
.tri-line > strong::after {content:'·';margin-left:6px;color:var(--muted)}
.tri-title {display:block;margin-bottom:6px}
.studio-chat .conv-thread:has(.tri-reply) .conv-bubble {font-weight:400}
.tri-actions.hidden {display:none}
.tri-failure {margin:0;max-width:60ch}
.tri-impact .tri-finding {color:var(--fg);font-size:14px}
.tri-reply .rag-tools {order:1}
.tri-reply .tri-impact {order:2}
.tri-reply .rag-ref {margin-left:5px}
.tri-reply .rag-tools button[aria-label="Copy recommendation"] {font-size:16px;min-width:32px}
.tri-fresh {align-self:center;padding:10px 18px;border-radius:20px}
@media(prefers-reduced-motion:no-preference){
  .tri-progress:before {animation:tri-pulse 1.4s ease-in-out infinite alternate}
  @keyframes tri-pulse {to{opacity:.3}}
}
`;
