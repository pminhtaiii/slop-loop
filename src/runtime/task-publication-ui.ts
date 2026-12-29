/** Unified Chat offers one read-only destination question. Never infer publication approval from prose. */
export const PUBLICATION_UI = String.raw`
function draftIntent(text){
  if(!/\b(?:pr|pull request)\b/iu.test(text))return;
  if(/[?"'\x60]|\b(?:never|not|don't|dont|without|no|before|if|maybe|avoid|only|instead|unless|whether|example|example[s]|later|skip|local|cannot|can't)\b/iu.test(text))return null;
  const draft=/(?:^|[,;.]\s*|\b(?:and|then)\s+)(?:please\s+)?(?:open|create|submit|make|raise)\s+(?:a\s+|the\s+)?(?:draft\s+)?(?:PR|pull request)(?:\s+(?:against|into|to)\s+([a-z0-9_/-]+))?[.!]?\s*$/iu.exec(text);
  return draft?(draft[1]?{base:draft[1]}:{}):null;
}
function publicationQuestion(panel,taskId,instruction,post,current){
  const intent=draftIntent(instruction);
  const question=el('article');
  panel.append(question);
  let busy=false;
  function button(en,vi,fn){
    const node=el('button',tr(en,vi));
    node.type='button';
    node.onclick=()=>{if(!busy&&node.isConnected&&current())fn();};
    return node;
  }
  function ask(){
    question.replaceChildren();
    if(intent===null)question.append(el('p',tr('Would you like to prepare a draft PR for this repair?','Bạn có muốn chuẩn bị PR nháp cho bản sửa này?')));
    question.append(button('Preview draft PR','Xem trước PR nháp',()=>preview({})));
  }
  function details(value){
    question.replaceChildren();
    const ready=value.status==='preview';
    if(ready)question.append(el('p',tr('Prepare a draft PR as ','Chuẩn bị PR nháp với tài khoản ')+value.account+' · '+value.repository+' · '+value.visibility+' · '+value.head+' → '+value.base+'?'));
    else question.append(el('p',value.status==='destination'?tr('Choose a project remote and base branch.','Chọn remote và nhánh đích.'):value.status==='stale'?tr('Preview replaced. Refresh to review again.','Bản xem trước đã thay đổi. Hãy tải lại.'):tr('Preview unavailable. Check GitHub CLI access, destination and the delivered changes. Your repair remains local.','Không thể xem trước. Kiểm tra quyền GitHub CLI, nhánh đích và thay đổi. Bản sửa vẫn ở máy cục bộ.')));
    const review=el('details');
    review.open=!ready;
    review.append(el('summary',tr('Review draft details','Chi tiết PR nháp')));
    if(ready){
      review.append(el('p',tr('One commit · ','Một commit · ')+value.commit),el('pre',value.history));
      review.append(el('p',value.checks.map(c=>c.recipe+' · '+c.selection).join(', ')+' · '+value.passed+tr(' passed · ',' đạt · ')+value.failed+tr(' failed',' lỗi')));
      for(const failure of value.unrelated)review.append(el('p',tr('Unrelated failure · ','Lỗi không liên quan · ')+failure));
      for(const report of value.reviews)review.append(el('p',(report.role==='standards'?'Standards':'Spec')+' · '+report.status));
      review.append(el('p',tr('Inherited changes','Thay đổi có sẵn')),el('pre',value.inherited||tr('None','Không có')),el('p',tr('Outgoing diff','Thay đổi sẽ gửi')),el('pre',value.diff));
    }
    const fields={};
    for(const [key,label] of [['remote',tr('Remote','Remote')],['base',tr('Base branch','Nhánh đích')],['head',tr('Head branch','Nhánh nguồn')],['title',tr('Title','Tiêu đề')],['description',tr('Description','Mô tả')]]){
      const field=el(key==='description'?'textarea':'input');
      field.value=value[key]||'';
      field.setAttribute('aria-label',label);
      fields[key]=field;
      const row=el('label',label);
      row.append(field);
      review.append(row,el('br'));
    }
    review.append(button('Refresh preview','Cập nhật bản xem trước',()=>{
      const edits={binding:value.binding};
      for(const [key,node] of Object.entries(fields))if(node.value.trim())edits[key]=node.value;
      preview(edits);
    }));
    question.append(review);
  }
  async function preview(fields){
    busy=true;
    question.textContent=tr('Checking the draft destination…','Đang kiểm tra nhánh đích…');
    const result=await post('publication',{taskId,intent:'draft',...fields}).catch(()=>({status:'held'}));
    busy=false;
    if(question.isConnected&&current())details(result);
  }
  if(intent)void preview(intent);
  else ask();
}
`;
