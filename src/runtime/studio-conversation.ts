/** Recovery and verified review share the Studio thread and in-memory operator. */
export const TASK_CONVERSATION_SCRIPT = String.raw`
function bindTasks(form) {
 const thread=byId('conv-thread'),task=byId('task'),version=byId('version');
 const submit=byId('task-submit'),statusLine=byId('task-status'),actions=byId('actions');
 let workflow,active;
function add(parent,tag,text){
 const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
}
function reset(){
 active?.abort();active=null;actions.replaceChildren();thread.replaceChildren();statusLine.textContent='';submit.disabled=false;
}
task.oninput=version.oninput=reset;
function select(name){
 reset();
 task.value=version.value='';
 const review=name==='review';
 workflow=review?'UC-06':'UC-04';
 version.parentElement.hidden=!review;
 version.required=review;
 submit.textContent=review?'Inspect review':'Inspect task';
 add(thread,'article',review?'Select a verified version to read its current review.':'Inspect an existing task to see its current state and permitted actions.');
}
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
 if(!memToken){statusLine.textContent='Apply an operator token first.';return}
 const flow=workflow,taskId=task.value.trim();
 if(!taskId||(flow==='UC-06'&&!revision?.trim())){statusLine.textContent='Complete the selection.';return}
 const controller=new AbortController(),signal=controller.signal;
 if(document.activeElement===submit||actions.contains(document.activeElement))task.focus();
 active=controller;submit.disabled=true;actions.replaceChildren();
 if(flow==='UC-06')thread.replaceChildren();
 const article=add(thread,'article','');
 add(article,'p',action[0].toUpperCase()+action.slice(1)+' · '+taskId+(flow==='UC-06'?' · '+revision:'')).className='conv-bubble';
 const activity=add(article,'details','');add(activity,'summary','Activity');
 const headers={'x-operator-token':memToken,'content-type':'application/json'};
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
   button.type='button';
   button.onclick=()=>run(name,view.version);
  }
 }catch(error){
  if(!signal.aborted)statusLine.textContent=typeof error==='string'?error:'Outcome unknown. Inspect current state before trying again.';
 }finally{
  if(!signal.aborted){active=null;submit.disabled=false;thread.scrollTop=thread.scrollHeight}
 }
}
form.onsubmit=e=>{e.preventDefault();run(workflow==='UC-04'?'inspect':'review',workflow==='UC-06'?version.value.trim():undefined)};
return {reset,select};
}
`;
