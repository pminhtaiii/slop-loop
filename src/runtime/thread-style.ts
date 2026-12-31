export const threadStyle = `
:root{color-scheme:dark;--bg:#1b1c1e;--soft:#242629;--line:#36383c;--ink:#ececec;--dim:#a6a9af;--green:#93dfbf}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;height:100dvh;overflow:hidden;display:flex;background:var(--bg);color:var(--ink);font:14px/1.55 'Segoe UI',system-ui,sans-serif}
aside,main{display:flex;flex-direction:column;min-width:0}
aside{width:min(282px,90vw);flex:none;padding:16px 12px;background:#161719;border-right:1px solid #ffffff12;overflow:auto}
button,input,select,textarea{background:transparent;font:inherit;color:inherit;border:0;border-radius:9px;min-width:0;padding:8px 10px}
button,select,summary{cursor:pointer}
button,header,.brand,.actions,#auth{display:flex;align-items:center;gap:9px}
button:hover,select:hover,[aria-current]{background:#ffffff12}
button:disabled{opacity:.45;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible,summary:focus-visible,.plan textarea:focus-visible{outline:2px solid var(--green)}
option,input,aside select{background:var(--bg)}
input,aside select{border:1px solid var(--line)}
svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex:none}
.brand{font-size:17px;font-weight:600;letter-spacing:-.45px;padding:0 10px 20px;gap:10px}
.brand svg{width:21px;height:21px}
#new,#recover{font-weight:500;padding:9px 10px}
#new svg,#recover svg{width:16px}
label,footer,.actions,small,summary,header button,header select,a{font-size:13px;color:var(--dim)}
aside label{margin:24px 10px 6px;font-size:12px;font-weight:500}
#find,#project{font-size:13px;padding:7px 9px;background:#ffffff04;border-color:#ffffff18}
#find::placeholder{color:var(--dim)}
nav{flex:1;margin:10px 0 22px}
nav button{width:100%;text-align:left;padding:9px 10px;line-height:1.42;letter-spacing:-.12px;color:#c9cbd0}
nav [aria-current]{font-weight:500;color:var(--ink);background:#ffffff0d}
.thread-title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.thread-icon{flex:none;width:16px;height:16px;display:grid;place-items:center;color:var(--dim)}
.thread-icon::before{content:"";width:12px;height:9px;border:1.4px solid currentColor;border-radius:4px 4px 4px 1px}
.thread-icon[role=img]{width:13px;height:13px;margin:0 1.5px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;color:var(--ink);animation:thread-spin 1s linear infinite}
.thread-icon[role=img]::before{content:none}
@keyframes thread-spin{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){.thread-icon[role=img]{animation:none}}
a{padding:8px}
main{flex:1;font-family:Arial,"Helvetica Neue",system-ui,sans-serif}
header{padding:10px 16px;border-bottom:1px solid #ffffff12}
header strong{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:15px;letter-spacing:-.3px;font-weight:600}
#feed{min-height:0;flex:1;overflow:auto;scrollbar-gutter:stable both-edges}
#thread,.dock,#home{width:min(760px,92%);margin:auto;overflow-wrap:anywhere}
#home{padding:clamp(16px,21vh,240px) 0 26px;text-align:center}
h1{font-size:clamp(23px,3vw,32px);letter-spacing:-.04em;font-weight:550;margin:0 0 22px}
#auth{justify-content:center}
.primary{background:var(--ink);color:var(--bg);font-weight:550}
.primary:hover{background:white}
#thread{padding:12px 0 28px;font-size:16px;line-height:1.62}
.msg,.talk{white-space:pre-wrap;letter-spacing:-.18px}
.msg{width:fit-content;max-width:82%;background:var(--soft);margin:22px 0 26px auto;padding:12px 17px;border-radius:14px;box-shadow:inset 0 0 0 1px #ffffff0a}
.talk{margin:12px 0 16px}
details{margin:10px 0;border-radius:10px;background:var(--soft);padding:10px 14px}
summary:hover{color:var(--ink)}
pre{overflow:auto;font:13px/1.75 Consolas,monospace}
#thread small,.subtle{color:var(--dim);font-size:13px}
#thread summary{font-size:14px;letter-spacing:-.1px}
#thread .trace{background:none;margin:9px 0;padding:0}
.trace summary,.trace ol,.trace p{font-size:14px;line-height:1.8;color:var(--dim)}
.trace ol{padding:5px 14px;border-left:1px solid var(--line);margin-left:5px;list-style:none}
.live{display:block;margin:12px 0;width:fit-content;max-width:100%;font-size:14px;color:var(--dim)}
.trace summary{list-style:none}
.trace summary::-webkit-details-marker{display:none}
@media (prefers-reduced-motion:no-preference) and (forced-colors:none){
  .live{
    background:linear-gradient(90deg,var(--dim) 35%,var(--ink) 50%,var(--dim) 65%) 100% 50%/300% 100%;
    background-clip:text;color:transparent;animation:thread-sweep 2.1s linear infinite
  }
}
@keyframes thread-sweep{from{background-position:100% 50%}to{background-position:0% 50%}}
.line,.choices{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.line .subtle{margin-left:auto}.choices{margin-top:14px}.choices button{font-size:13px;padding:5px 10px}
.review{background:var(--bg);border:1px solid var(--line);border-radius:14px;margin:16px 0;padding:14px 16px;overflow-wrap:anywhere}
.review ol{padding-left:20px}.review li,.plan-facts div{white-space:pre-wrap}
.plan-facts{margin-top:12px;display:grid;grid-template-columns:minmax(112px,23%) 1fr;gap:5px 10px}
.plan textarea{border:1px solid var(--line);padding:10px;resize:vertical}
@media(max-width:560px){.plan-facts{grid-template-columns:1fr}}
.review pre,.trace pre{font:12.5px/1.75 Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.add,.remove{display:block;padding:2px 6px}.add{color:#aff1c1;background:#24402d}.remove{color:#ffb5b5;background:#4d2b2b}
.done{display:flex;align-items:center;gap:12px;color:var(--dim);font-size:12px;margin:22px 0 12px}
.done:after{content:'';height:1px;background:var(--line);flex:1}
#halt{background:var(--ink);color:var(--bg);border-radius:50%;width:34px;height:34px;justify-content:center;font-size:15px}
#jump{margin:auto;font-size:12px}
.dock{flex:none;padding-bottom:8px}
#compose{border:1px solid #42454a;background:var(--soft);border-radius:14px;padding:13px 15px 11px;box-shadow:0 4px 14px #0002}
#scope{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#compose:focus-within{border-color:var(--dim)}
textarea{width:100%;outline:none;resize:none;font-size:15px;padding:5px}
.actions{justify-content:space-between;padding-left:5px}
#send{border-radius:50%;padding:8px}
#send,#halt{flex:none}
#notice{color:#ffc681;margin-bottom:7px}
#local-project:not(:empty){max-height:28dvh;overflow:auto;padding:0 4px 10px;overflow-wrap:anywhere}
#local-project .choices{margin:0 0 5px}
#local-project .task-activity{padding:0;background:none;font-size:13px;line-height:1.55}
.task-activity summary{display:flex;align-items:center;gap:8px;list-style:none;padding:4px 2px;color:var(--ink)}
.task-activity summary::-webkit-details-marker{display:none}
.task-activity summary:before{content:'';display:block;width:7px;height:7px;border-radius:50%;background:var(--green);flex:none}
.task-activity summary:after{content:'›';font-size:18px;line-height:1;margin-left:auto;color:var(--dim)}
.task-activity[open] summary:after{transform:rotate(90deg)}
.task-activity ol{margin:3px 0 6px 5px;list-style:none;padding:0 0 0 11px;border-left:1px solid var(--dim)}
.task-activity li{padding:4px 0}
.task-activity small{display:block}
#local-project select{max-width:100%;background:var(--soft)}
#local-project [role=status]{color:var(--green)}
footer{font-size:12px;text-align:center;padding:9px 0 12px}
#close{display:none;margin-left:auto}
#live-repairs:not(:empty){margin:15px 0}
#live-repairs section{background:var(--bg);border-radius:12px;padding:16px;margin-bottom:12px}
#live-repairs strong{color:var(--green)}
#live-repairs p{margin:6px 0}
#live-repairs button{margin-top:8px;padding:9px 14px}
#recovery{color:var(--ink);background:var(--soft);border:1px solid #525252;border-radius:18px;width:min(510px,94vw);padding:24px;box-shadow:0 22px 80px #0007;overflow-wrap:anywhere}
#recovery::backdrop{background:#0008}
.recovery-heading,#recovery-controls,#recovery-form{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.recovery-heading h2{font-size:20px;margin:0 auto 0 0;font-weight:600}
#recovery-close{font-size:22px;line-height:1}
#recovery-scope{color:var(--dim);margin:2px 0 20px}
#recovery-id-label{width:100%;margin:0}
#recovery-id{flex:1 1 155px}
#inspect-task,#recovery-controls .secondary{border:1px solid #636363}
#recovery-status:empty{display:none}
#recovery-status{color:#ffc681}
#recovery-facts:not(:empty){margin-top:20px;padding:17px 18px;border-radius:12px;background:var(--bg)}
#recovery-facts p{margin:6px 0 0;font-variant-numeric:tabular-nums}
#recovery-facts progress{width:100%;height:8px;accent-color:var(--green)}
.recovery-state{font-size:16px;color:var(--green)}
#recovery-controls:not(:empty){margin-top:18px}
#recovery-controls button{padding:9px 14px}
@media(max-width:720px){
aside{position:fixed;inset:0 auto 0 0;z-index:5;box-shadow:0 0 0 100vw #0007}
#close{display:flex;font-size:19px}
header{padding:7px 5px;gap:3px}
header button,header select{font-size:12px;padding:9px 6px}
#home{padding-top:12vh}
#feed{scrollbar-gutter:auto}
#thread,.dock{width:calc(100% - 28px)}
.msg{max-width:96%;padding:10px 14px;margin-bottom:20px}
}
`;
