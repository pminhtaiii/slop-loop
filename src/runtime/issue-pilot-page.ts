/** Static shell. Untrusted issue content is always written as text. */
export const issuePage = String.raw`<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>GitHub issues · Studio</title>
<style>
:root{color-scheme:light;--quiet:#52615e;--ink:#162d2a;--accent:#08624f;--line:#d9e2dd}
*{box-sizing:border-box}
body{font:16px/1.5 system-ui,sans-serif;background:#f5f7f4;color:var(--ink);margin:0}
header{background:white;border-bottom:1px solid var(--line)}
nav,main{width:min(880px,92%);margin:auto}
nav{display:flex;align-items:center;gap:12px;padding:16px 0}
mark{font-weight:750;letter-spacing:-1px;font-size:19px;display:grid;place-items:center;background:var(--ink);color:white;border-radius:10px;width:34px;height:34px}
a{margin-left:auto;color:var(--accent);font-weight:600;font-size:14px}
main{padding:40px 0 64px}
h1,h2,p{margin:0}
h1{font-size:clamp(28px,5vw,38px);line-height:1.2;letter-spacing:-.04em;margin-bottom:8px}
h2{font-size:21px;line-height:1.3;letter-spacing:-.02em}
p{color:var(--quiet)}
form,section{margin-top:20px;background:white;border:1px solid var(--line);border-radius:16px;padding:clamp(16px,3vw,26px);box-shadow:0 2px 4px #20392a07}
form{display:grid;grid-template-columns:minmax(0,1fr) minmax(155px,24%) auto;gap:14px;align-items:end}
label{font-size:14px;font-weight:600}
input,button{font:500 16px/1.4 system-ui;border-radius:9px;min-height:46px;padding:10px 14px}
input{display:block;width:100%;margin-top:6px;border:1px solid #a6b6ae;color:var(--ink)}
button{border:0;background:var(--accent);color:white;cursor:pointer}
button:hover{background:#074438}button:disabled{opacity:.6;cursor:wait}
:focus-visible{outline:3px solid #13826d;outline-offset:3px}
#refresh{font-size:14px;min-height:36px;padding:7px 11px;white-space:nowrap;background:#e3ede7;color:var(--accent)}
#state{display:flex;align-items:center;gap:12px;margin-top:14px;justify-content:space-between}
output{font-weight:600;color:var(--accent);font-size:14px}
output.blocked{color:#913f12}
section{overflow-wrap:anywhere}
article,pre{margin:10px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
pre{font:14px/1.6 ui-monospace,monospace}
small{display:block;color:var(--quiet);font-weight:600;margin-bottom:8px}
details{margin-top:18px;padding-top:16px;border-top:1px solid var(--line);font-size:14px;color:var(--quiet)}
summary{cursor:pointer;font-weight:600}
#comments p{margin-top:18px;padding:12px 16px;background:#f6f8f6;border-radius:10px;color:var(--ink);white-space:pre-wrap}
#journey{border-left:4px solid var(--accent)}
#journey label{display:block;margin-top:20px}
#journey button{margin:16px 10px 0 0}
@media(max-width:680px){form{grid-template-columns:minmax(0,1fr)}main{padding-top:24px}nav{gap:8px}}
</style>
<header><nav><mark aria-hidden="true">S</mark><strong>Studio</strong><a href="/conversation">Manual intake</a></nav></header>
<main>
<h1>Open a GitHub issue</h1>
<p>Read the discussion against a pinned checkout. Issue text cannot authorize changes.</p>
<form id="open">
<label>GitHub issue URL<input id="issue-url" type="text" inputmode="url" autocomplete="off" required placeholder="https://github.com/owner/repo/issues/42"></label>
<label>Operator token<input id="token" type="password" autocomplete="off" required></label>
<button id="import">Open issue</button>
</form>
<div id="state"><output id="status" aria-live="polite">Waiting for a link</output><button type="button" id="cancel" hidden>Cancel</button><button type="button" id="refresh" hidden>Refresh issue</button></div>
<section id="report" hidden>
<small id="source"></small><h2 id="title"></h2><article id="body"></article>
<div id="comments"></div>
<details><summary>Source and revision</summary><pre id="revision"></pre></details>
</section>
<section id="journey" aria-live="polite" hidden></section>
</main>
<script>
const el=id=>document.getElementById(id), form=el('open'), token=el('token'), link=el('issue-url'), report=el('report'), journey=el('journey'), state=el('status'), refresh=el('refresh');
function clear(){
  report.hidden=journey.hidden=refresh.hidden=true;
  for(const id of ['source','title','body','comments','revision','journey'])el(id).replaceChildren();
  state.className='';state.textContent='Waiting for a link';
}
function child(parent,tag,text){
  const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
}
function show(r){
  el('source').textContent=r.project+' #'+r.url.split('/').pop()+' · '+r.commit.slice(0,10);
  el('title').textContent=r.title;
  el('body').textContent=r.body;
  r.comments.forEach((c,i)=>{
    const p=child(el('comments'),'p','');
    child(p,'small','Comment '+(i+1));child(p,'span',c);
  });
  el('revision').textContent=['Commit '+r.commit,'Store '+r.revision,'Issue ID '+r.issueId,'Discussion digest '+r.digest].join('\n');
  report.hidden=false;
}
function renderJourney(result,send,key){
  if(!result||typeof result.message!=='string')return;
  child(journey,'h2',result.message);if(typeof result.reason==='string')child(journey,'p',result.reason);
  if(typeof result.details==='string')child(journey,'pre',result.details);
  if(Array.isArray(result.sources))for(const source of result.sources){
    const d=child(journey,'details','');
    child(d,'summary',source.label);
    child(d,'pre',source.excerpt);
  }
  if(Array.isArray(result.actions))for(const item of result.actions){
    if(item&&typeof item.label==='string'&&item.action&&typeof item.action==='object'&&!Array.isArray(item.action))
      child(journey,'button',item.label).onclick=()=>send(item.action);
  }
  if(typeof result.question==='string'){
    const label=child(journey,'label',result.question);
    const input=child(label,'input','');input.required=true;input.maxLength=1024;input.autocomplete='off';
    const submit=child(journey,'button','Submit clarification');
    submit.onclick=()=>{
      input.setCustomValidity(!input.value.trim()?'Enter the missing observation.':new TextEncoder().encode(input.value).length>1024?'Shorten this observation.':'');
      if(input.reportValidity())send({kind:'clarify',key,activityId:result.activityId,text:input.value});
    };
  }
  journey.hidden=false;
}
let busy=false, submission;
const cancel=el('cancel');
function lock(value){
  busy=value;
  for(const input of [token,link,refresh,el('import')])input.disabled=value;
}
async function request(payload){
  const response=await fetch('/api/conversations/issues',{method:'POST',headers:{'content-type':'application/json','x-operator-token':token.value},body:JSON.stringify(payload)});
  const data=await response.json();
  if(!response.ok||data.status!=='ready'){
    state.className='blocked';state.textContent=data.reason||(response.status===401?'Check the operator token.':'Unavailable. Use manual intake.');
    return;
  }
  return data;
}
function interrupted(){state.className='blocked';state.textContent='Request interrupted. Check owner state in manual intake before retrying.'}
async function openIssue(){
  if(busy)return;
  clear();lock(true);state.textContent='Reading issue and checking revision…';
  const url=link.value;
  try{
    const data=await request({url});
    if(!data)return;
    show(data.report);
    state.textContent='Ready · Checkout verified';
    const digest=data.report.digest;
    if(!submission||submission.digest!==digest)submission={digest,key:crypto.randomUUID()};
    const key=submission.key;
    const send=async action=>{
      if(busy)return;
      lock(true);journey.replaceChildren();journey.hidden=true;state.textContent='Checking the latest evidence…';
      try{
        if(action.kind==='start'){
          cancel.hidden=false;
          cancel.disabled=false;
          cancel.onclick=async()=>{
            cancel.disabled=true;
            try{await request({url,digest,action:{kind:'cancel',key}})}catch{interrupted()}
          };
        }
        const next=await request({url,digest:data.report.digest,action});
        if(!next){report.hidden=true;return}
        state.textContent='Ready · Checkout verified';renderJourney(next.result,send,key);
      }catch{interrupted()}finally{cancel.hidden=true;lock(false)}
    };
    if(data.automatic){lock(false);await send({kind:'start',key})}
  }catch{interrupted()}finally{refresh.hidden=false;lock(false)}
}
form.onsubmit=event=>{event.preventDefault();openIssue()};
refresh.onclick=()=>form.requestSubmit();
link.oninput=token.oninput=()=>{submission=undefined;clear()};
</script></html>`;
