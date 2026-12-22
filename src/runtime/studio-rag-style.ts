/** Shared Studio chat shell and Ask codebase content. Only the question view enables rag-only controls. */
export const RAG_STYLE = `
.rag-only, #rag-panel[hidden], .studio-chat .other-title { display:none }
.rag-chat .rag-only { display:block }
body.studio-chat { font-size:15px }
body.studio-chat:not([data-studio-theme="slate"]):not([data-studio-theme="obsidian"]) { --bg:#fffefc; --soft:#f5f4ef; --line:#e5e4dd; --active:#fbe5d8; --accent:#ac4119 }
.studio-chat .conv-sidebar { position:sticky; top:0; align-self:start; height:100dvh; overflow:auto; padding:20px 16px }
.studio-chat .conv-brand svg {color:var(--accent)}
.studio-chat .conv-brand {font-size:21px; margin-bottom:12px}
.studio-chat .conv-brand:before,.rag-name:before,.task-author:before {content:"∞" / "";color:var(--accent);font: bold 29px/1 Arial}
.rag-chat #rag-new,.studio-chat:has(#task-form:not(.hidden)) #task-new {display:flex;align-items:center;justify-content:flex-start;gap:8px}
#rag-new,#task-new {padding:12px;box-shadow:0 2px 3px #27231808;border-radius:12px}
.studio-chat .conv-nav button:before {font:18px/1 "Segoe UI Symbol";width:20px;content:"◇";text-align:center}
.studio-chat [data-conv-wf=questions]:before {content:"☵" !important}
.studio-chat [data-conv-wf=triage]:before {content:"◎" !important}
.studio-chat [data-conv-wf=repair]:before {content:"⚒" !important}
.studio-chat [data-conv-wf=recovery]:before {content:"↺" !important}
.studio-chat [data-conv-wf=review]:before {content:"✓" !important}
.studio-chat .conv-nav button:has(svg):before,.studio-chat .conv-brand:has(svg):before {content:none !important;display:none}
.studio-chat .conv-nav button svg,.studio-chat .conv-brand svg {flex:0 0 auto}
.studio-chat .conv-sidebar > .conv-brand + button + .muted {display:none}
.rag-chat .rag-welcome {margin:auto;border:0;text-align:center;font-size:24px}
.rag-chat .rag-welcome p {font-size:15px}
#rag-history,#task-history {margin-bottom:auto; flex-shrink:0}
.rag-recent,#task-history button {display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:left;width:100%;padding:10px;background:none;border:0;font-size:13px}
.rag-recent[aria-current=true],#task-history [aria-current=true] {background:var(--active);opacity:1;font-weight:600}
.studio-chat .conv-topbar {padding:8px 24px;min-height:56px;font-size:15px}
#rag-project,#rag-title,#rag-repo {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:32%}
#rag-title {font-weight:500;color:var(--muted)}
.studio-chat .conv-thread {width:min(880px,100%);padding:24px 20px;gap:16px}
.studio-chat .conv-bubble {background:var(--bubble);padding:13px 20px;max-width:88%;border:0;border-radius:21px 21px 4px 21px;font-weight:500;white-space:pre-wrap}
.rag-answer {border:0;padding:0 0 9px 42px;gap:10px;line-height:1.65;scroll-margin:92px 0 188px}
.rag-name,.task-author {display:flex;align-items:center;gap:10px;font-weight:650;margin-left:-42px}
.rag-name:before,.task-author:before {background:#bd4c24;color:white;text-align:center;line-height:31px;width:31px;border-radius:10px}
.rag-answer .conv-activity {order:5}
.rag-answer .conv-activity summary {width:fit-content;font-size:12px;font-weight:400}
.rag-files summary,.rag-original summary {font-size:13px;color:var(--muted)}
.rag-files .rag-location {margin-top:7px}
.rag-answer .rag-progress {margin-left:auto}
.rag-answer .rag-progress[open] {width:100%}
.rag-answer .rag-progress[open] summary {margin-left:auto}
.rag-answer .rag-files {align-self:flex-start;max-width:100%}
.rag-claim {margin:0;white-space:pre-wrap}
.rag-answer code {font:14px Consolas,monospace;color:#89401f;background:#f6f1eb;padding:2px 5px;border-radius:5px}
.rag-answer table {border-spacing:0;border:1px solid var(--line);border-radius:10px;overflow:hidden;table-layout:fixed;width:100%;text-align:left}
.rag-answer td,.rag-answer th {padding:7px 14px;font-size:14px;border-bottom:1px solid var(--line)}
.rag-answer th {background:var(--soft);font-weight:600;color:var(--fg)}
.rag-answer td code {background:#edf3f1;color:#314e4b}
.rag-ref {padding:2px 6px;font-size:12px;border-radius:5px;vertical-align:2px;margin-left:4px;background:var(--active);color:var(--accent);border:none}
.rag-tools,.rag-tabs,.rag-bar,.rag-chat .rag-meta {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rag-tools button {padding:4px 8px;color:var(--muted);border-color:transparent}
.rag-tools .rag-sources,.rag-tabs button {border-color:var(--line);border-radius:20px;font-size:13px;padding:5px 10px}
.rag-tools [aria-pressed=true],.rag-tabs [aria-pressed=true] {background:var(--active);color:var(--accent)}
.rag-location {border:0;background:none}
.rag-location summary {padding:0;background:none;color:var(--muted);border:0;text-decoration:underline;text-underline-offset:3px}
.studio-chat .conv-inspector {width:min(880px,100%);margin-bottom:0}
.studio-chat .conv-inspector details {border:0;background:none;font-size:13px;color:var(--muted);padding:0}
.studio-chat .conv-composer-wrap {border:0;padding-bottom:20px}
.studio-chat .conv-composer {width:min(880px,100%);border-radius:12px;padding:12px 16px;box-shadow:0 4px 20px #35321f0c,0 1px 4px #35321f09;background:var(--surface)}
.rag-chat textarea {border:0;background:var(--surface);min-width:0;padding:3px;resize:vertical}
.rag-chat .rag-meta {font-size:13px;color:var(--muted);justify-content:space-between;overflow-wrap:anywhere}
.rag-chat #conv-submit-btn {border-radius:24px}
#rag-panel {position:fixed;right:0;top:0;width:min(430px,100%);height:100dvh;background:var(--surface);z-index:8;padding:0 20px 24px;overflow:auto;overflow-wrap:anywhere;border-left:1px solid var(--line);box-shadow:-6px 0 16px #24201309}
.rag-bar {justify-content:space-between;font-weight:600;padding:16px 0}
.rag-bar:first-child {position:sticky;top:0;background:var(--surface);border-bottom:1px solid var(--line);margin-bottom:18px}
#rag-panel pre {background:#1a282d;color:#edf4f3;padding:14px 0;border-radius:12px;overflow:auto;font:13px/1.85 Consolas,monospace}
.rag-line {display:block;min-width:max-content;border-left:3px solid #7bdebd;padding:0 12px;background:#203438}
.rag-line:has(mark){background:#294444}
.rag-line mark {background:none;color:#fac597}
.rag-line i {display:inline-block;min-width:36px;color:#a2bdbd;font-style:normal;user-select:none}
#rag-panel p {font-size:14px;color:var(--muted)}
.rag-answer pre,[data-provisional]{max-width:100%;overflow-x:auto}
@media(min-width:1200px){.rag-reading .conv-main {margin-right:430px}}
@media(max-width:760px){
body.studio-chat {display:flex;flex-direction:column}
.studio-chat .conv-sidebar {display:grid;grid-template-columns:minmax(0,1fr) 150px;align-self:stretch;height:auto;position:static;padding:12px;gap:8px}
.studio-chat .conv-sidebar > .conv-label,.studio-chat .conv-sidebar > .muted {display:none}
.studio-chat .conv-nav,.studio-chat :is(#rag-history,#task-history) {grid-column:1/-1}
.studio-chat .conv-nav {flex-direction:row;flex-wrap:nowrap;overflow-x:auto;gap:8px;padding-bottom:4px;-webkit-overflow-scrolling:touch}
.studio-chat .conv-nav button {flex:0 0 auto;white-space:nowrap;padding:8px 12px}
.studio-chat :is(#rag-new,#task-new) {padding:8px 12px}
.studio-chat :is(#rag-history,#task-history):empty {display:none}
.rag-chat #rag-history:not(:empty),.studio-chat:has(#task-form:not(.hidden)) #task-history:not(:empty) {display:flex;gap:6px;overflow:auto}
.studio-chat :is(#rag-history,#task-history) .conv-label {display:none}
.studio-chat :is(#rag-history,#task-history) button {width:auto;flex:none;max-width:80%;padding:6px 10px}
.studio-chat #conv-token-input {width:100%;font-size:14px}
.studio-chat .conv-brand {margin:0}
.studio-chat .conv-thread {padding:18px 14px}
.rag-answer {padding-left:0}
.rag-answer .rag-progress {margin:0}
.rag-answer td,.rag-answer th {padding:6px}
.rag-name,.task-author {margin-left:0}
.studio-chat .conv-composer-wrap {padding:8px}
.studio-chat .conv-composer-row {flex-wrap:nowrap}
.studio-chat .conv-topbar {padding:10px 14px}
.studio-chat .conv-bubble {max-width:96%}
.studio-chat .conv-composer {padding:10px 12px}
}
`;
