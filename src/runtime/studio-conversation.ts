/** Recovery and verified review share the Studio thread and in-memory operator. */
export const TASK_CONVERSATION_SCRIPT = String.raw`
function bindTasks(form) {
 const thread=byId('conv-thread'),task=byId('task'),version=byId('version');
 const submit=byId('task-submit'),statusLine=byId('task-status'),actions=byId('actions');
 const history=byId('task-history'),fresh=byId('task-new');
 let workflow,active;
 function recent(){
  const list=state[state.workflow].recent || [];
  history.replaceChildren();
  if(list.length)add(history,'div','Trong thẻ này').className='conv-label';
  for(const item of list){
   const button=add(history,'button',item.id+(item.version?' · '+item.version:''));
   button.type='button';button.title=button.textContent;
   button.disabled=Boolean(active);
   if(task.value.trim()===item.id && version.value.trim()===item.version)button.setAttribute('aria-current','true');
   button.onclick=()=>{
    if(active||!button.isConnected)return;
    reset();task.value=item.id;version.value=item.version;task.focus();
    run(workflow==='UC-06'?'review':'inspect',item.version||undefined);
   };
  }
 }
 function remember(id,verifiedVersion){
  const slice=state[state.workflow];
  const others=(slice.recent||[]).filter(item=>item.id!==id||item.version!==verifiedVersion);
  slice.recent=[{id,version:verifiedVersion},...others].slice(0,5);
 }
 function welcome(){
  const intro=add(thread,'article','');intro.className='task-intro';intro.lang='vi';
  const review=workflow==='UC-06';
  add(intro,'h2',review?'Xem kết quả đánh giá':'Tiếp tục tác vụ của bạn');
  add(intro,'p',review?'Nhập mã tác vụ và phiên bản đã xác minh để xem nhận xét và bằng chứng.':'Nhập mã tác vụ để xem trạng thái và các thao tác có thể thực hiện.');
 }
 fresh.onclick=()=>{if(!active){select(state.workflow);task.focus()}};

function add(parent,tag,text){
 const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
}
function reset(){
 active?.abort();active=null;fresh.disabled=false;history.replaceChildren();actions.replaceChildren();thread.replaceChildren();statusLine.textContent='';submit.disabled=false;
}
task.oninput=version.oninput=()=>{reset();recent();if(!task.value.trim())welcome()};
function select(name){
 reset();
 task.value=version.value='';
 const review=name==='review';
 workflow=review?'UC-06':'UC-04';
 version.parentElement.hidden=!review;
 version.required=review;
 submit.textContent=review?'Inspect review':'Inspect task';
 byId('task-title').textContent=review?'Đánh giá phiên bản':'Khôi phục tác vụ';
 byId('task-scope').textContent=review?'Chỉ đọc':'Kho tác vụ cục bộ';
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
 fresh.disabled=true;recent();
 if(flow==='UC-06')thread.replaceChildren();
 thread.querySelector('.task-intro')?.remove();
 for(const prior of thread.querySelectorAll('details[open]'))prior.open=false;
 const article=add(thread,'article','');
 const labels={review:'Xem đánh giá',inspect:'Kiểm tra',pause:'Tạm dừng',resume:'Tiếp tục',compact:'Rút gọn ngữ cảnh'};
 const prompt=add(article,'p',labels[action]+' · '+taskId+(flow==='UC-06'?' · '+revision:''));
 prompt.className='conv-bubble';prompt.lang='vi';
 const author=add(article,'div','slop-loop');author.className='task-author';
 const activity=add(article,'details','');activity.className='task-activity';const steps=add(activity,'summary','Chi tiết');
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
   add(activity,'p',label);steps.textContent='Chi tiết · '+(activity.childElementCount-1)+' bước';statusLine.textContent=label;thread.scrollTop=thread.scrollHeight;
  });
  const result=await fetch(url+'/result',{headers,signal:timeout()});
  if(!result.ok)throw 'Result unavailable. Inspect current state.';
  const view=await result.json();signal.throwIfAborted();
  if(!view.failed)remember(taskId,flow==='UC-06'?revision:'');
  const badge=add(author,'strong',view.summary);
  badge.className='task-result';
  if(view.failed)badge.classList.add('unavailable');
  else if(['Running','Task is running.','Review accepted','Task is completed.'].includes(view.summary))badge.classList.add('positive');
  else if(['Paused','Task is paused.','Changes requested'].includes(view.summary))badge.classList.add('attention');
  statusLine.textContent='';
  if(view.details.length){
   const details=add(article,'details','');details.className='task-details';add(details,'summary',flow==='UC-04'?'Trạng thái tác vụ':'Phát hiện và bằng chứng');
   details.open=true;
   const table=add(details,'table','');table.setAttribute('aria-label',flow==='UC-04'?'Thông tin tác vụ':'Chi tiết đánh giá');
   for(const line of view.details){
    const row=add(table,'tr','');
    const heading=flow==='UC-06'?(line.startsWith('Evidence: ')?'Bằng chứng':view.failed?'Lý do':'Nhận xét')
     :line.startsWith('Task ')?'Tác vụ':line.includes(' used ')?'Ngân sách':'Chi tiết';
    add(row,'th',heading).scope='row';add(row,'td',line);
   }
  }
  if(!view.failed&&flow==='UC-04')for(const name of view.actions){
   if(!['pause','resume','compact'].includes(name))continue;
   const button=add(actions,'button',name[0].toUpperCase()+name.slice(1));
   button.type='button';
   button.onclick=()=>{
    if(actions.contains(button)&&state.workflow==='recovery'&&task.value.trim()===taskId)run(name,view.version);
   };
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
