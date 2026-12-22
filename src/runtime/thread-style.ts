export const threadStyle = `
:root{color-scheme:dark;--bg:#202020;--soft:#292929;--line:#404040;--ink:#ececec;--dim:#b1b1b1;--green:#80dbad}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;height:100dvh;overflow:hidden;display:flex;background:var(--bg);color:var(--ink);font:14px/1.55 'Segoe UI',system-ui,sans-serif}
aside,main{display:flex;flex-direction:column;min-width:0}
aside{width:252px;flex:none;padding:14px 10px;background:var(--soft);border-right:1px solid var(--line);overflow:auto}
button,input,select,textarea{background:transparent;font:inherit;color:inherit;border:0;border-radius:9px;min-width:0;padding:8px 10px}
button,select,summary{cursor:pointer}
button,header,.brand,.actions,#auth{display:flex;align-items:center;gap:9px}
button:hover,select:hover,[aria-current]{background:#ffffff12}
button:disabled{opacity:.45;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--green)}
option,input,aside select{background:var(--bg)}
input,aside select{border:1px solid var(--line)}
svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex:none}
.brand{font-size:16px;font-weight:600;padding:2px 9px 18px}
.brand svg{width:23px;height:23px}
label,footer,.actions,small,summary,header button,header select,a{font-size:13px;color:var(--dim)}
label{margin:22px 9px 6px}
nav{flex:1;margin:10px 0 22px}
nav button{width:100%;text-align:left;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
a{padding:8px}
main{flex:1}
header{padding:10px 14px}
header strong{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:600}
#feed{min-height:0;flex:1;overflow:auto;scrollbar-gutter:stable both-edges}
#thread,.dock,#home{width:min(760px,92%);margin:auto;overflow-wrap:anywhere}
#home{padding:clamp(16px,21vh,240px) 0 26px;text-align:center}
h1{font-size:clamp(23px,3vw,32px);letter-spacing:-.04em;font-weight:550;margin:0 0 22px}
#auth{justify-content:center}
.primary{background:var(--ink);color:var(--bg);font-weight:550}
.primary:hover{background:white}
#thread{padding:24px 0 42px}
.msg{width:fit-content;max-width:82%;background:var(--soft);margin:22px 0 22px auto;padding:11px 16px;border-radius:19px;white-space:pre-wrap;font-size:15px}
.talk{font-size:15.5px;line-height:1.65;white-space:pre-wrap}
details{margin:10px 0;border-radius:10px;background:var(--soft);padding:10px 14px}
summary:hover{color:var(--ink)}
pre{overflow:auto}
#compose{border:1px solid #515151;border-radius:22px;padding:10px 12px;box-shadow:0 5px 20px #0002}
#compose:focus-within{border-color:var(--dim)}
textarea{width:100%;outline:none;resize:none;font-size:15px;padding:5px}
.actions{justify-content:space-between;padding-left:5px}
#send{border-radius:50%;padding:8px}
#notice{color:#ffc681;margin-bottom:7px}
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
}
`;
