/** Recovery and verified review share the Studio thread and in-memory operator. */
export const TASK_CONVERSATION_SCRIPT = String.raw`
const recoveryStates={
 pending:'pending',running:'running',waiting_approval:'waiting for approval',
 paused:'paused',completed:'completed',failed:'failed',
};
const unknownOutcome='Outcome unknown. Inspect current state before trying again.';
const unknownOutcomeText='Outcome unknown. Inspect current state before trying again.';
function recoverySummaryText(summary){
 const current=/^Task is (pending|running|waiting_approval|paused|completed|failed)\.$/.exec(summary);
 if(current)return 'Task '+recoveryStates[current[1]]+'.';
 const checkpoint=/^Checkpoint only\. Last state was (pending|running|waiting_approval|paused|completed|failed)\.$/.exec(summary);
 return checkpoint?'Checkpoint only. Last state was '+recoveryStates[checkpoint[1]]+'.':summary;
}
function recoveryDetailText(line){
 const task=/^Task (\S+) · Run (\S+)$/.exec(line);
 if(task)return ['Task',task[1]+' · Run '+task[2]];
 const budget=/^(task|run) (tokens?|cost|repair|reviewer) used (\S+) of (\S+)$/.exec(line);
 if(budget){
  const kind={tokens:'token',token:'token',cost:'cost',repair:'repairs',reviewer:'reviews'};
  return ['Budget',(budget[1]==='task'?'Task':'Run')+' · '+kind[budget[2]]+' used '+budget[3]+' / '+budget[4]];
 }
 const compact=/^(\d+) of (\d+) steps done · (\d+) open risks · (\d+) constraints$/.exec(line);
 if(compact)return ['Compact',compact[1]+' / '+compact[2]+' steps done · '+compact[3]+' open risks · '+compact[4]+' constraints'];
 return ['Details',line];
}
function bindTasks(form) {
 const thread=byId('conv-thread'),task=byId('task'),version=byId('version');
 const submit=byId('task-submit'),statusLine=byId('task-status'),actions=byId('actions');
 const history=byId('task-history'),fresh=byId('task-new');
 const labels={review:'Inspect review',inspect:'Inspect task',pause:'Pause',resume:'Resume',compact:'Compact'};
 const reviewMessages=new Map([
  [unknownOutcome,unknownOutcomeText],
  ['Review accepted','Review accepted'],['Changes requested','Changes requested'],['Review unavailable','Review unavailable'],
  ['Review inspection failed','Review inspection failed'],['Review failed','Review failed'],['Review evidence unavailable','Review evidence unavailable'],
  ['Connect an admitted review host.','Connect an admitted review host.'],['Select a task and its verified version.','Select a task and its verified version.'],
  ['Check the review host before trying again.','Check the review host before trying again.'],['Select the current verified version.','Select the current verified version.'],
  ['Check for a review of the current verified version.','Check for a review of the current verified version.'],['Inspect the verified task with its owner.','Inspect the verified task with its owner.'],
  ['Check access to the current review evidence.','Check access to the current review evidence.'],
 ]);
 const recoveryMessages=new Map([
  [unknownOutcome,unknownOutcomeText],
  ['Task unavailable. Check the selected task.','Task unavailable. Check the selected task.'],
  ['Invalid task. Check the selected task.','Invalid task. Check the selected task.'],['Task state changed. Inspect again before continuing.','Task state changed. Inspect again before continuing.'],
  ['Action unavailable in this state. Inspect the task again.','Action unavailable in this state. Inspect the task again.'],
  ['Task owner refused the action. Check the workspace and inspect again.','Task owner refused the action. Check the workspace and inspect again.'],
  ['Task state unavailable. Inspect again to confirm the outcome.','Task state unavailable. Inspect again to confirm the outcome.'],
  ['Conflicting task and checkpoint. Ask the task owner to reconcile them.','Conflicting task and checkpoint. Ask the task owner to reconcile them.'],
  ['Approval required. Check the approval request.','Approval required. Check the approval request.'],
  ['Terminal task. No further recovery actions.','Terminal task. No further recovery actions.'],
  ['Recovery hold. Ask the task owner to reconcile it.','Recovery hold. Ask the task owner to reconcile it.'],
  ['Resume requires a checkpoint. Contact the task owner.','Resume requires a checkpoint. Contact the task owner.'],
  ['Budget limit reached. Check with the task owner.','Budget limit reached. Check with the task owner.'],
  ['Work remains in flight. Inspect again after settlement.','Work remains in flight. Inspect again after settlement.'],
 ]);
 let workflow,active;
 function recent(){
  const list=state[state.workflow].recent || [];
  history.replaceChildren();
  if(list.length)add(history,'div','In this tab').className='conv-label';
  for(const item of list){
   const button=add(history,'button',item.id+(item.version?' · '+item.version:''));
   button.type='button';button.title=button.textContent;
   button.disabled=Boolean(active);
   if(task.value.trim()===item.id && version.value.trim()===item.version)button.setAttribute('aria-current','true');
   button.onclick=()=>{
    if(active||!button.isConnected)return;
    reset();task.value=item.id;version.value=item.version;welcome();recent();submit.focus();
   };
  }
 }
 function remember(id,verifiedVersion){
  const slice=state[state.workflow];
  const others=(slice.recent||[]).filter(item=>item.id!==id||item.version!==verifiedVersion);
  slice.recent=[{id,version:verifiedVersion},...others].slice(0,5);
 }
 function welcome(){
  const intro=add(thread,'article','');intro.className='task-intro';intro.lang='en';
  const review=workflow==='UC-06';
  add(intro,'h2',review?'Inspect a verified review':'Resume your task');
  const list=state[state.workflow].recent||[];
  add(intro,'p',list.length?'Select a recent task or enter its details below, then submit the lookup.':review
   ?'Enter the task ID and verified version from the result, or ask the task owner for them.'
   :'Enter the task ID from the result, or ask the task owner for it.');
 }
 fresh.onclick=()=>{if(!active){select(state.workflow);task.focus()}};

function add(parent,tag,text){
 const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
}
function reset(){
 active?.abort();active=null;fresh.disabled=false;history.replaceChildren();actions.replaceChildren();form.insertBefore(actions,statusLine);thread.replaceChildren();statusLine.textContent='';submit.disabled=false;
}
task.oninput=version.oninput=()=>{reset();recent();if(!task.value.trim())welcome()};
function select(name){
 reset();
 task.value=version.value='';
 const review=name==='review';
 workflow=review?'UC-06':'UC-04';
 version.parentElement.hidden=!review;
 version.required=review;
 submit.textContent=review?labels.review:labels.inspect;
 byId('task-title').textContent=review?'Verified review':'Task recovery';
 byId('task-scope').textContent=review?'Read-only':'Local task store';
 welcome();recent();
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
   if(!response.ok)throw 'Unable to read the history. Check access and try again.';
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
function renderReviewDetails(table,lines){
 const levels=[['error','Error'],['warning','Warning'],['info','Info']];
 const pattern=/^(error|warning|info) at line ([1-9]\d*) \((evidence-[0-9]{1,12})\)$/;
 function row(heading,value){const tr=add(table,'tr','');add(tr,'th',heading).scope='row';add(tr,'td',value);}
 const findings=lines.map(line=>pattern.exec(line)).filter(Boolean);
 for(const [level,label] of levels){
  const group=findings.filter(item=>item[1]===level).sort((a,b)=>Number(a[2])-Number(b[2]));
  for(const item of group)row(label+' · Line '+item[2],item[3]);
 }
 for(const line of lines){
  if(pattern.test(line))continue;
  if(line.startsWith('Evidence: '))row('Evidence',line.slice('Evidence: '.length));
  else row('Details',reviewMessages.get(line)??line);
 }
}
async function run(action,revision){
 if(active||!form.reportValidity())return;
 if(!memToken){statusLine.textContent='Apply an operator token before looking up a task.';return}
 const flow=workflow,taskId=task.value.trim();
 if(!taskId||(flow==='UC-06'&&!revision?.trim())){statusLine.textContent='Complete the selection.';return}
 const controller=new AbortController(),signal=controller.signal;
 if(document.activeElement===submit||actions.contains(document.activeElement))task.focus();
 active=controller;submit.disabled=true;actions.replaceChildren();form.insertBefore(actions,statusLine);
 fresh.disabled=true;recent();
 if(flow==='UC-06')thread.replaceChildren();
 thread.querySelector('.task-intro')?.remove();
 for(const prior of thread.querySelectorAll('details[open]'))prior.open=false;
 const article=add(thread,'article','');
 const prompt=add(article,'p',labels[action]+' · '+taskId+(flow==='UC-06'?' · '+revision:''));
 prompt.className='conv-bubble';prompt.lang='en';
 const author=add(article,'div','slop-loop');author.className='task-author';
 const activity=add(article,'details','');activity.className='task-activity';const steps=add(activity,'summary','Details');
 const headers={'x-operator-token':memToken,'content-type':'application/json'};
 const timeout=()=>AbortSignal.any([signal,AbortSignal.timeout(45000)]);
 statusLine.textContent='Sending request…';
 try{
  const response=await fetch('/api/studio',{method:'POST',headers,signal:timeout(),body:JSON.stringify({workflow:flow,taskId,action,version:revision})});
  if(response.status!==202)throw response.status===409?'A request is still running. Check again shortly.':'Request refused. Check the selection and operator access.';
  const {activityId}=await response.json();
  if(!/^[a-f0-9-]{36}$/.test(activityId))throw invalid;
  const url='/api/activity/'+activityId;
  await readActivity(url,activityId,flow,headers,signal,kind=>{
   const label={started:'Request admitted',progress:flow==='UC-06'?'Checking verified review…':'Checking task state…',completed:'Result received',failed:'Action failed'}[kind];
   add(activity,'p',label);steps.textContent='Details · '+(activity.childElementCount-1)+' steps';statusLine.textContent=label;thread.scrollTop=thread.scrollHeight;
  });
  const result=await fetch(url+'/result',{headers,signal:timeout()});
  if(!result.ok)throw 'Unable to read the result. Check the current state again.';
  const view=await result.json();signal.throwIfAborted();
  if(!view.failed)remember(taskId,flow==='UC-06'?revision:'');
  const messages=flow==='UC-06'?reviewMessages:recoveryMessages;
  const badge=add(author,'strong',messages.get(view.summary)??(flow==='UC-04'?recoverySummaryText(view.summary):view.summary));
  badge.className='task-result';
  if(view.failed)badge.classList.add('unavailable');
  else if(['Running','Task is running.','Review accepted','Task is completed.'].includes(view.summary))badge.classList.add('positive');
  else if(['Paused','Task is paused.','Changes requested'].includes(view.summary))badge.classList.add('attention');
  statusLine.textContent='';
  if(flow==='UC-06'&&!view.failed){
   add(article,'p','Verified version · '+view.version);
   if(view.summary==='Review accepted')add(article,'p','No findings.');
  }
  if(!view.failed&&flow==='UC-04'){
   for(const name of view.actions){
    if(!['pause','resume','compact'].includes(name))continue;
    const button=add(actions,'button',labels[name]);button.type='button';
    button.onclick=()=>{
     if(actions.contains(button)&&state.workflow==='recovery'&&task.value.trim()===taskId)run(name,view.version);
    };
   }
   if(actions.childElementCount)article.append(actions);
  }
  if(view.details.length){
   const details=add(article,'details','');details.className='task-details';add(details,'summary',flow==='UC-04'?'Task state':'Findings and evidence');
   details.open=true;
   const table=add(details,'table','');table.setAttribute('aria-label',flow==='UC-04'?'Task information':'Review details');
   if(flow==='UC-06')renderReviewDetails(table,view.details);
   else for(const line of view.details){
    const row=add(table,'tr','');
    const [heading,text]=recoveryDetailText(line);
    add(row,'th',heading).scope='row';add(row,'td',messages.get(line)??text);
   }
  }
 }catch(error){
  if(!signal.aborted)statusLine.textContent=typeof error==='string'?error:'Outcome unknown. Inspect current state before trying again.';
 }finally{
  if(!signal.aborted){active=null;fresh.disabled=false;recent();submit.disabled=false;thread.scrollTop=thread.scrollHeight}
 }
}
form.onsubmit=e=>{e.preventDefault();run(workflow==='UC-04'?'inspect':'review',workflow==='UC-06'?version.value.trim():undefined)};
return {reset,select};
}
`;
