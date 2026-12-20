/** Recovery and verified review share the Studio thread and in-memory operator. */
export const TASK_CONVERSATION_SCRIPT = String.raw`
const recoveryStates={
 pending:'đang chờ xử lý',running:'đang chạy',waiting_approval:'đang chờ phê duyệt',
 paused:'đang tạm dừng',completed:'đã hoàn tất',failed:'thất bại',
};
const unknownOutcome='Outcome unknown. Inspect current state before trying again.';
const unknownOutcomeText='Chưa rõ kết quả. Tra cứu trạng thái hiện tại rồi thử lại.';
function recoverySummaryText(summary){
 const current=/^Task is (pending|running|waiting_approval|paused|completed|failed)\.$/.exec(summary);
 if(current)return 'Tác vụ '+recoveryStates[current[1]]+'.';
 const checkpoint=/^Checkpoint only\. Last state was (pending|running|waiting_approval|paused|completed|failed)\.$/.exec(summary);
 return checkpoint?'Chỉ có checkpoint. Trạng thái gần nhất: '+recoveryStates[checkpoint[1]]+'.':summary;
}
function recoveryDetailText(line){
 const task=/^Task (\S+) · Run (\S+)$/.exec(line);
 if(task)return ['Tác vụ',task[1]+' · Lượt chạy '+task[2]];
 const budget=/^(task|run) (tokens?|cost|repair|reviewer) used (\S+) of (\S+)$/.exec(line);
 if(budget){
  const kind={tokens:'token',token:'token',cost:'chi phí',repair:'lượt sửa lỗi',reviewer:'lượt đánh giá'};
  return ['Ngân sách',(budget[1]==='task'?'Tác vụ':'Lượt chạy')+' · '+kind[budget[2]]+' đã dùng '+budget[3]+' / '+budget[4]];
 }
 const compact=/^(\d+) of (\d+) steps done · (\d+) open risks · (\d+) constraints$/.exec(line);
 if(compact)return ['Rút gọn ngữ cảnh',compact[1]+' / '+compact[2]+' bước đã xong · '+compact[3]+' rủi ro còn mở · '+compact[4]+' ràng buộc'];
 return ['Chi tiết',line];
}
function bindTasks(form) {
 const thread=byId('conv-thread'),task=byId('task'),version=byId('version');
 const submit=byId('task-submit'),statusLine=byId('task-status'),actions=byId('actions');
 const history=byId('task-history'),fresh=byId('task-new');
 const labels={review:'Xem đánh giá',inspect:'Tra cứu tác vụ',pause:'Tạm dừng',resume:'Tiếp tục',compact:'Rút gọn ngữ cảnh'};
 const reviewMessages=new Map([
  [unknownOutcome,unknownOutcomeText],
  ['Review accepted','Đánh giá đã chấp nhận'],['Changes requested','Cần chỉnh sửa'],['Review unavailable','Không thể xem đánh giá'],
  ['Review inspection failed','Tra cứu đánh giá thất bại'],['Review failed','Đánh giá thất bại'],['Review evidence unavailable','Không thể xem bằng chứng đánh giá'],
  ['Connect an admitted review host.','Kết nối máy chủ đánh giá được phép.'],['Select a task and its verified version.','Chọn tác vụ và phiên bản đã xác minh.'],
  ['Check the review host before trying again.','Kiểm tra máy chủ đánh giá rồi thử lại.'],['Select the current verified version.','Chọn đúng phiên bản hiện tại đã xác minh.'],
  ['Check for a review of the current verified version.','Chưa có đánh giá cho phiên bản hiện tại.'],['Inspect the verified task with its owner.','Kiểm tra tác vụ với bên quản lý.'],
  ['Check access to the current review evidence.','Kiểm tra quyền đọc bằng chứng đánh giá hiện tại.'],
 ]);
 const recoveryMessages=new Map([
  [unknownOutcome,unknownOutcomeText],
  ['Task unavailable. Check the selected task.','Không tìm thấy tác vụ. Kiểm tra mã đã nhập.'],
  ['Invalid task. Check the selected task.','Mã tác vụ không hợp lệ.'],['Task state changed. Inspect again before continuing.','Trạng thái đã thay đổi. Tra cứu lại trước khi tiếp tục.'],
  ['Action unavailable in this state. Inspect the task again.','Trạng thái hiện tại không cho phép thao tác này. Tra cứu lại tác vụ.'],
  ['Task owner refused the action. Check the workspace and inspect again.','Bên quản lý từ chối thao tác. Kiểm tra workspace rồi tra cứu lại.'],
  ['Task state unavailable. Inspect again to confirm the outcome.','Chưa xác nhận được trạng thái. Tra cứu lại để kiểm tra kết quả.'],
  ['Conflicting task and checkpoint. Ask the task owner to reconcile them.','Tác vụ và checkpoint không khớp. Yêu cầu bên quản lý đối chiếu.'],
  ['Approval required. Check the approval request.','Tác vụ cần phê duyệt. Mở yêu cầu phê duyệt để xem.'],
  ['Terminal task. No further recovery actions.','Tác vụ đã kết thúc. Không còn thao tác khôi phục.'],
  ['Recovery hold. Ask the task owner to reconcile it.','Khôi phục đang bị giữ lại. Yêu cầu bên quản lý đối chiếu.'],
  ['Resume requires a checkpoint. Contact the task owner.','Cần checkpoint để tiếp tục. Liên hệ bên quản lý tác vụ.'],
  ['Budget limit reached. Check with the task owner.','Đã chạm giới hạn ngân sách. Kiểm tra với bên quản lý tác vụ.'],
  ['Work remains in flight. Inspect again after settlement.','Còn thao tác đang chạy. Tra cứu lại khi thao tác kết thúc.'],
 ]);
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
  const intro=add(thread,'article','');intro.className='task-intro';intro.lang='vi';
  const review=workflow==='UC-06';
  add(intro,'h2',review?'Xem kết quả đánh giá':'Tiếp tục tác vụ của bạn');
  const list=state[state.workflow].recent||[];
  add(intro,'p',list.length?'Chọn một mục gần đây hoặc nhập thông tin bên dưới rồi bấm tra cứu.':review
   ?'Lấy mã tác vụ và phiên bản đã xác minh từ kết quả công việc hoặc từ bên quản lý tác vụ, rồi nhập bên dưới.'
   :'Lấy mã tác vụ từ kết quả công việc hoặc hỏi bên quản lý tác vụ, rồi nhập bên dưới để xem trạng thái.');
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
 byId('task-title').textContent=review?'Đánh giá phiên bản':'Khôi phục tác vụ';
 byId('task-scope').textContent=review?'Chỉ đọc':'Kho tác vụ cục bộ';
 welcome();recent();
}
const invalid='Tiến trình không hợp lệ. Hãy tra cứu lại trạng thái hiện tại.';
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
   if(!response.ok)throw 'Không đọc được lịch sử. Kiểm tra quyền rồi tra cứu lại.';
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
 throw 'Kết nối bị gián đoạn. Hãy tra cứu trạng thái trước khi thử lại.';
}
function renderReviewDetails(table,lines){
 const levels=[['error','Lỗi'],['warning','Cảnh báo'],['info','Thông tin']];
 const pattern=/^(error|warning|info) at line ([1-9]\d*) \((evidence-[0-9]{1,12})\)$/;
 function row(heading,value){const tr=add(table,'tr','');add(tr,'th',heading).scope='row';add(tr,'td',value);}
 const findings=lines.map(line=>pattern.exec(line)).filter(Boolean);
 for(const [level,label] of levels){
  const group=findings.filter(item=>item[1]===level).sort((a,b)=>Number(a[2])-Number(b[2]));
  for(const item of group)row(label+' · Dòng '+item[2],item[3]);
 }
 for(const line of lines){
  if(pattern.test(line))continue;
  if(line.startsWith('Evidence: '))row('Bằng chứng',line.slice('Evidence: '.length));
  else row('Chi tiết',reviewMessages.get(line)??line);
 }
}
async function run(action,revision){
 if(active||!form.reportValidity())return;
 if(!memToken){statusLine.textContent='Áp dụng mã vận hành trước khi tra cứu.';return}
 const flow=workflow,taskId=task.value.trim();
 if(!taskId||(flow==='UC-06'&&!revision?.trim())){statusLine.textContent='Nhập đủ thông tin tra cứu.';return}
 const controller=new AbortController(),signal=controller.signal;
 if(document.activeElement===submit||actions.contains(document.activeElement))task.focus();
 active=controller;submit.disabled=true;actions.replaceChildren();form.insertBefore(actions,statusLine);
 fresh.disabled=true;recent();
 if(flow==='UC-06')thread.replaceChildren();
 thread.querySelector('.task-intro')?.remove();
 for(const prior of thread.querySelectorAll('details[open]'))prior.open=false;
 const article=add(thread,'article','');
 const prompt=add(article,'p',labels[action]+' · '+taskId+(flow==='UC-06'?' · '+revision:''));
 prompt.className='conv-bubble';prompt.lang='vi';
 const author=add(article,'div','slop-loop');author.className='task-author';
 const activity=add(article,'details','');activity.className='task-activity';const steps=add(activity,'summary','Chi tiết');
 const headers={'x-operator-token':memToken,'content-type':'application/json'};
 const timeout=()=>AbortSignal.any([signal,AbortSignal.timeout(45000)]);
 statusLine.textContent='Đang gửi yêu cầu…';
 try{
  const response=await fetch('/api/studio',{method:'POST',headers,signal:timeout(),body:JSON.stringify({workflow:flow,taskId,action,version:revision})});
  if(response.status!==202)throw response.status===409?'Còn yêu cầu đang xử lý. Hãy tra cứu lại sau.':'Yêu cầu bị từ chối. Kiểm tra thông tin và quyền vận hành.';
  const {activityId}=await response.json();
  if(!/^[a-f0-9-]{36}$/.test(activityId))throw invalid;
  const url='/api/activity/'+activityId;
  await readActivity(url,activityId,flow,headers,signal,kind=>{
   const label={started:'Đã tiếp nhận yêu cầu',progress:flow==='UC-06'?'Đang tra cứu đánh giá…':'Đang tra cứu trạng thái…',completed:'Đã nhận kết quả',failed:'Thao tác thất bại'}[kind];
   add(activity,'p',label);steps.textContent='Chi tiết · '+(activity.childElementCount-1)+' bước';statusLine.textContent=label;thread.scrollTop=thread.scrollHeight;
  });
  const result=await fetch(url+'/result',{headers,signal:timeout()});
  if(!result.ok)throw 'Không lấy được kết quả. Hãy tra cứu lại trạng thái.';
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
   add(article,'p','Phiên bản đã xác minh · '+view.version);
   if(view.summary==='Review accepted')add(article,'p','Không có phát hiện.');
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
   const details=add(article,'details','');details.className='task-details';add(details,'summary',flow==='UC-04'?'Trạng thái tác vụ':'Phát hiện và bằng chứng');
   details.open=true;
   const table=add(details,'table','');table.setAttribute('aria-label',flow==='UC-04'?'Thông tin tác vụ':'Chi tiết đánh giá');
   if(flow==='UC-06')renderReviewDetails(table,view.details);
   else for(const line of view.details){
    const row=add(table,'tr','');
    const [heading,text]=recoveryDetailText(line);
    add(row,'th',heading).scope='row';add(row,'td',messages.get(line)??text);
   }
  }
 }catch(error){
  if(!signal.aborted)statusLine.textContent=typeof error==='string'?error:'Chưa rõ kết quả. Hãy tra cứu trạng thái trước khi thử lại.';
 }finally{
  if(!signal.aborted){active=null;fresh.disabled=false;recent();submit.disabled=false;thread.scrollTop=thread.scrollHeight}
 }
}
form.onsubmit=e=>{e.preventDefault();run(workflow==='UC-04'?'inspect':'review',workflow==='UC-06'?version.value.trim():undefined)};
return {reset,select};
}
`;
