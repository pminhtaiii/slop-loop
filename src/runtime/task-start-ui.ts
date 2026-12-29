/** The two Studio surfaces share the same ephemeral choice and approval controls. */
export const START_UI = String.raw`
function startChoices(parent, field, post, active, tr, requestId, initial, signal){
 const instruction=field.value;
 const chooser=document.createElement('span');
 const title=document.createElement('span');
 const choices=document.createElement('span');
 parent.replaceChildren(chooser);
 chooser.append(title,choices);
 const labels={
  main:tr('Start fresh from main','Bắt đầu từ main'),
  current:tr('Use committed current branch','Dùng commit hiện tại'),
  working:tr('Include my current work','Bao gồm công việc hiện tại')
 };
 return new Promise((resolve,reject)=>{
  let done=false;
  function end(result){
   if(done)return;
   done=true;
   field.removeEventListener('input',cancel);
   signal?.removeEventListener('abort',cancel);
   chooser.remove();
   resolve(result);
  }
  function cancel(){end({status:'cancelled'});}
  function button(container,label,click){
   const b=document.createElement('button');
   b.type='button';
   b.textContent=label;
   b.onclick=()=>{if(!done&&container.contains(b))click();};
   container.append(b);
  }
  const valid=()=>active()&&field.value===instruction&&chooser.isConnected;
  async function show(source,approval,suggestion){
   if(!valid())return cancel();
   choices.replaceChildren();
   title.textContent=approval?tr('Creating branch…','Đang tạo nhánh…'):tr('Checking the source…','Đang kiểm tra nguồn…');
   if(approval) {
    chooser.replaceChildren(title);
    field.removeEventListener('input',cancel);
   }
   try {
    const result=suggestion??await post({requestId,source,instruction,...(approval?{approval}:{})});
    if(done)return;
    if(approval)return end(result);
    if(!valid())return cancel();
    if(result.status==='manual'){
      title.textContent=tr('Confirm you want to fix this bug, then choose a starting point. ','Xác nhận sửa lỗi, sau đó chọn điểm bắt đầu. ');
      button(choices,tr('Confirm repair','Xác nhận sửa lỗi'),()=>{
        title.textContent=tr('Choose a starting point. ','Chọn điểm bắt đầu. ');
        choices.replaceChildren();
        Object.keys(labels).forEach(id=>button(choices,labels[id],()=>show(id)));
      });
    }else if(result.status==='choose'||result.status==='missing-main'){
      title.textContent=result.status==='choose'?tr('You have unfinished work. ','Bạn còn công việc chưa hoàn tất. '):tr('Local main is missing. Choose a source. ','Không có nhánh main cục bộ. Hãy chọn nguồn. ');
      result.choices.forEach(id=>button(choices,labels[id],()=>show(id)));
    }else if(result.status==='preview'&&result.policy){
      title.textContent=tr('Creating branch…','Đang tạo nhánh…');
      chooser.replaceChildren(title);
      field.removeEventListener('input',cancel);
      end(await post({requestId,source:result.source,instruction,policy:result.policy}));
    }else if(result.status==='preview'){
      const label=result.source==='main'?'main':result.source==='current'?tr('Committed current branch','Commit hiện tại'):tr('Working state','Trạng thái hiện tại');
      title.textContent=label+' · '+result.commit+' → '+result.branch+tr('. Bulk pushes may publish this branch and inherited edits. ','. Đẩy nhiều nhánh có thể công khai nhánh này và các thay đổi. ');
      button(choices,tr('Create integration branch','Tạo nhánh tích hợp'),()=>show(result.source,result.approval));
      Object.keys(labels).filter(id=>id!==result.source).forEach(id=>button(choices,labels[id],()=>show(id)));
    }else end(result);
   }catch(error){
    if(!done){reject(error);cancel();}
   }
  }
  button(chooser,tr('Cancel setup','Hủy thiết lập'),cancel);
  field.addEventListener('input',cancel);
  signal?.addEventListener('abort',cancel);
  if(typeof initial==='string')void show(initial);else void show(null,null,initial);
 });
}
`;
