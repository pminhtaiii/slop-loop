/** Preserve native summary focus and expansion while replacing only the current activity text. */
export const ACTIVITY_UI = String.raw`
function compactActivity(status,post,signal) {
 const fold=el('details',null,'task-activity');
 const summary=el('summary');
 const headline=el('span');
 const list=el('ol');
 headline.setAttribute('aria-live','polite');
 summary.append(headline);
 fold.append(summary,list);
 fold.hidden=true;
 const problem=el('div');
 problem.setAttribute('role','alert');
 problem.hidden=true;
 const stop=el('button',tr('Stop repair','Dừng sửa lỗi'));
 stop.type='button';
 status.before(fold,problem);
 let spent;
 function removeStop(){
  stop.disabled=true;
  stop.onclick=null;
  stop.remove();
 }
 let selected, timer, running=false, version=0, previous;
 function reset(taskId){
  if(taskId!==selected){
   fold.hidden=true;
   problem.hidden=true;
   fold.open=false;
   previous=null;
   selected=taskId;
  }
 }
 function refresh(){
  clearTimeout(timer);
  removeStop();
  const run=++version;
  const locale=lang.value;
  if(!selected||signal.aborted)return;
  async function read(){
   if(run!==version||signal.aborted)return;
   let follow=false;
   try{
    const value=await post('activity',{taskId:selected,activity:locale});
    if(run!==version||signal.aborted||locale!==lang.value)return;
    follow=value.watch;
    const token=value.stop;
    if(!running||value.failure||typeof token!=='string'||!token||token===spent){
     removeStop();
    }else{
     stop.textContent=tr('Stop repair','Dừng sửa lỗi');
     stop.disabled=false;
     if(!stop.isConnected)status.before(stop);
     stop.onclick=async()=>{
      if(run!==version||signal.aborted||!running||stop.disabled||token===spent)return;
      spent=token;
      removeStop();
      try{
       const result=await post('progress',{taskId:selected,stop:token});
       if(result.status==='stopped')return;
      }catch{
       // A lost response cannot safely re-enable the same stop request.
      }
      if(run===version&&!signal.aborted)status.textContent=tr('Stop unconfirmed. Reopen to check saved work.','Chưa xác nhận dừng. Mở lại để kiểm tra.');
     };
    }
    const key=JSON.stringify(value);
    if(previous===key)return;
    previous=key;
    if(!Array.isArray(value.entries)){
     fold.hidden=problem.hidden=true;
     return;
    }
    problem.hidden=!value.failure;
    problem.textContent=value.failure||'';
    headline.textContent=value.text+' · '+value.entries.length+tr(value.entries.length===1?' activity':' activities',' hoạt động');
    list.replaceChildren(...value.entries.map(entry=>{
      const item=el('li');
      item.append(el('strong',entry.role),document.createTextNode(' · '+entry.objective),el('small',[entry.status,entry.evidence].filter(Boolean).join(' · ')));
      return item;
    }));
    fold.hidden=false;
   }catch{
    if(run===version){removeStop();fold.hidden=problem.hidden=true;previous=null;}
   }finally{
    if(run===version&&!signal.aborted&&(running||follow))timer=setTimeout(read,900);
   }
  }
  void read();
 }
 signal.addEventListener('abort',()=>{clearTimeout(timer);removeStop()},{once:true});
 lang.addEventListener('change',()=>{fold.hidden=problem.hidden=true;previous=null;refresh()},{signal});
 return {
  watch(id){reset(id);running=true;refresh()},
  finish(){running=false;refresh()},
  restore(id){reset(id);running=false;refresh()}
 };
}
`;
