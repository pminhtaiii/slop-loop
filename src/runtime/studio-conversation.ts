/** Build-free, opt-in Studio page. The existing workspace remains the default. */
export function conversationPage(controlled: boolean): string {
  return String.raw`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Studio · Task conversations</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#222421;background:#fffefa;font:15px/1.5 "Segoe UI",sans-serif;display:grid;grid-template-columns:238px minmax(0,1fr);height:100dvh}
aside,header,footer{padding:22px}aside{background:#f3f3ee;border-right:1px solid #dedfd9}
strong{font-size:18px;letter-spacing:-.5px}strong span{color:#bf481d}small,label,summary{font-size:13px;color:#555b54}label:not([hidden]){display:block}
nav{display:grid;gap:6px;margin:36px 0}button,input{font:inherit;border:1px solid #d6d8d1;border-radius:9px;background:#fffefa;padding:10px 14px;min-width:0;color:inherit}
input{width:100%;margin-top:4px}button,summary{cursor:pointer}nav button{text-align:left;border-color:transparent;background:none}
button[aria-pressed=true]{background:#ffe8d9;color:#913410;font-weight:600}button:hover{border-color:#bf481d}button:disabled{opacity:.55;cursor:wait}
main{display:grid;grid-template-rows:auto minmax(0,1fr) auto;min-height:0}header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #dedfd9;gap:12px}
h1{font-size:17px;margin:0}section{overflow:auto;padding:24px;overflow-wrap:anywhere}
article,form,#actions,#status{width:min(100%,720px);margin:auto}article{padding:14px 0 24px}
.bubble{margin:0 0 24px auto;width:fit-content;max-width:90%;padding:12px 18px;background:#f3f3ee;border-radius:18px 18px 4px 18px}
details{margin:12px 0;border-left:2px solid #dedfd9;padding-left:14px}summary{font-weight:600}p{margin:6px 0}
form,#actions{display:flex;align-items:end;gap:10px;flex-wrap:wrap}form label{flex:1 1 140px}
form button,#actions button:first-child{background:#a93c15;color:white;border-color:#a93c15}#actions{margin-bottom:12px}
#status{padding:6px 0;color:#85401e}footer{border-top:1px solid #dedfd9}
@media(max-width:700px){body{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}aside,header,footer,section{padding:12px 16px}nav{display:flex;margin:6px 0}button,input{padding:8px 10px}aside{border-right:none}header small{max-width:48%}}
</style>
<aside><strong><span>◩</span> Slop-loop Studio</strong>
<nav aria-label="Workflow"><button aria-pressed="true">Task recovery</button><button aria-pressed="false">Verified review</button><a href="/conversation/questions">Ask codebase</a><a href="/conversation/repair">Fix bug &amp; approval</a><a href="/conversation/triage">Triage issue</a></nav>
<label>Operator token<input id="token" type="password" autocomplete="off" required form="composer"></label></aside>
<main><header><h1>Task recovery</h1><small>${controlled ? 'Controlled data' : 'Local workspace'}</small></header>
<section aria-label="Conversation"><article>Inspect an existing task to see its current state and permitted actions.</article></section>
<footer><div id="actions"></div><div id="status" role="status"></div>
<form id="composer" autocomplete="off"><label>Task ID<input id="task" required maxlength="128" placeholder="Existing task"></label>
<label hidden>Verified version<input id="version" maxlength="256" placeholder="Version ID"></label><button>Inspect task</button></form></footer></main>
<script>
const $=s=>document.querySelector(s);
const thread=$('section'),token=$('#token'),task=$('#task'),version=$('#version'),form=$('form'),submit=$('form button'),statusLine=$('#status'),actions=$('#actions');
let workflow='UC-04',active;
function add(parent,tag,text){
 const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
}
function reset(){
 active?.abort();active=null;actions.replaceChildren();thread.replaceChildren();statusLine.textContent='';submit.disabled=false;
}
for(const el of [task,token,version])el.oninput=reset;
document.querySelectorAll('nav button').forEach((button,i)=>button.onclick=()=>{
 reset();workflow=i?'UC-06':'UC-04';
 for(const item of document.querySelectorAll('nav button'))item.setAttribute('aria-pressed',String(item===button));
 $('h1').textContent=button.textContent;version.parentElement.hidden=!i;version.required=!!i;
 submit.textContent=i?'Inspect review':'Inspect task';
 add(thread,'article',i?'Select a verified version to read its current review.':'Inspect an existing task to see its current state and permitted actions.');
});
const invalid='Invalid activity. Inspect current state again.';
async function readActivity(url,id,flow,headers,signal,report){
 let last=0;
 for(let attempt=0;attempt<=3;attempt++){
  if(attempt)await new Promise(resolve=>setTimeout(resolve,1000*2**(attempt-1)));
  signal.throwIfAborted();
  const connection=new AbortController();
  let timer;
  function arm(){clearTimeout(timer);timer=setTimeout(()=>connection.abort(),45000)}
  try{
   arm();
   const response=await fetch(url,{headers:{...headers,'Last-Event-ID':String(last)},signal:AbortSignal.any([signal,connection.signal])});
   if(!response.ok)throw 'History unavailable. Check access and inspect current state.';
   if(!response.headers.get('content-type')?.startsWith('text/event-stream'))throw invalid;
   const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
   let buffer='';
   frames:while(true){
    const {done,value}=await reader.read();if(done)break;
    arm();buffer+=value;
    let end;
    while((end=buffer.indexOf('\n\n'))>=0){
     const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);
     if(frame.startsWith(':')&&!frame.includes('\n'))continue;
     const match=/^id: ([1-9]\d*)\ndata: (.+)$/.exec(frame);
     if(!match||frame.length>4096)throw invalid;
     let data;
     try{data=JSON.parse(match[2])}catch{throw invalid}
     if(!data||data.activityId!==id||data.workflow!==flow||data.sequence!==Number(match[1])||!Number.isSafeInteger(data.sequence)||Object.keys(data).length!==4||!['started','progress','completed','failed'].includes(data.kind))throw invalid;
     if(data.sequence<=last)continue;
     if(data.sequence!==last+1)break frames;
     last=data.sequence;signal.throwIfAborted();report(data.kind);
     if(data.kind==='completed'||data.kind==='failed')return;
    }
    if(buffer.length>4096)throw invalid;
   }
  }catch(error){if(typeof error==='string')throw error;signal.throwIfAborted()}
  finally{clearTimeout(timer);connection.abort()}
 }
 throw 'Connection interrupted. Inspect current state before trying again.';
}
async function run(action,revision){
 if(active||!form.reportValidity())return;
 const flow=workflow,taskId=task.value.trim();
 if(!taskId||(flow==='UC-06'&&!revision?.trim())){statusLine.textContent='Complete the selection.';return}
 const controller=new AbortController(),signal=controller.signal;
 active=controller;submit.disabled=true;actions.replaceChildren();
 if(flow==='UC-06')thread.replaceChildren();
 const article=add(thread,'article','');
 add(article,'p',action[0].toUpperCase()+action.slice(1)+' · '+taskId+(flow==='UC-06'?' · '+revision:'')).className='bubble';
 const activity=add(article,'details','');add(activity,'summary','Activity');
 const headers={'x-operator-token':token.value,'content-type':'application/json'};
 const timeout=()=>AbortSignal.any([signal,AbortSignal.timeout(45000)]);
 statusLine.textContent='Submitting…';
 try{
  const response=await fetch('/api/studio',{method:'POST',headers,signal:timeout(),body:JSON.stringify({workflow:flow,taskId,action,version:revision})});
  if(response.status!==202)throw response.status===409?'Operation pending. Inspect again later.':'Request refused. Check the selection and operator access.';
  const {activityId}=await response.json();
  if(!/^[a-f0-9-]{36}$/.test(activityId))throw invalid;
  const url='/api/activity/'+activityId;
  await readActivity(url,activityId,flow,headers,signal,kind=>{
   const label={started:'Request admitted',progress:flow==='UC-06'?'Checking verified review…':'Checking task state…',completed:'Owner responded',failed:'Operation failed'}[kind];
   add(activity,'p',label);statusLine.textContent=label;thread.scrollTop=thread.scrollHeight;
  });
  const result=await fetch(url+'/result',{headers,signal:timeout()});
  if(!result.ok)throw 'Result unavailable. Inspect current state.';
  const view=await result.json();signal.throwIfAborted();
  add(article,'strong',view.summary);statusLine.textContent=view.summary;
  if(view.details.length){
   const details=add(article,'details','');add(details,'summary',flow==='UC-04'?'Task and run':'Findings and evidence');
   details.open=true;for(const line of view.details)add(details,'p',line);
  }
  if(!view.failed&&flow==='UC-04')for(const name of view.actions){
   if(!['pause','resume','compact'].includes(name))continue;
   const button=add(actions,'button',name[0].toUpperCase()+name.slice(1));
   button.onclick=()=>{task.focus();run(name,view.version)};
  }
 }catch(error){
  if(!signal.aborted)statusLine.textContent=typeof error==='string'?error:'Outcome unknown. Inspect current state before trying again.';
 }finally{
  if(!signal.aborted){active=null;submit.disabled=false;thread.scrollTop=thread.scrollHeight}
 }
}
form.onsubmit=e=>{e.preventDefault();run(workflow==='UC-04'?'inspect':'review',workflow==='UC-06'?version.value.trim():undefined)};
</script></html>`;
}
