/** Summarize only confirmed evidence. Keep inherited work and the reviewed delta distinct. */
export const DELIVERY_SUMMARY_UI = String.raw`
function localDeliverySummary(panel,value,tr){
  const message=document.createElement('article');
  function text(parent,tag,content){
    const node=document.createElement(tag);
    node.textContent=content;
    parent.append(node);
    return node;
  }
  const delivered=tr('Delivered locally to ','Đã bàn giao cục bộ vào ')+value.branch;
  try {
    const changes=value.changes;
    const paths=changes.slice(0,3).map(change=>change.path).join(', ');
    const others=changes.length>3?tr(' and ',' và ')+(changes.length-3)+tr(' more files',' tệp khác'):'';
    const reports=value.assessment.reports;
    const tests=value.checks.map(check=>check.recipe+' · '+check.selection).join(', ');
    const counts=value.passed+tr(' passed',' đạt')+(value.failed?', '+value.failed+tr(' failed',' lỗi'):'');
    const sentences=[
      delivered+'.',
      tr('The repair changed ','Bản sửa đã thay đổi ')+paths+others+'.',
      tests+' — '+counts+'.'
    ];
    if(value.inherited)sentences.push(tr('The branch also includes inherited edits.','Nhánh cũng chứa thay đổi có sẵn.'));
    if(value.corrections){
      const fixed=reports.flatMap(report=>report.dispositions||[]).filter(item=>item.resolution==='resolved');
      sentences.push(tr('Correction rounds before final review: ','Số vòng sửa trước đánh giá cuối: ')+value.corrections+'.');
      if(fixed.length)sentences.push(tr('Review findings resolved: ','Số vấn đề đã giải quyết: ')+fixed.length+'.');
      for(const item of (value.resolved||[]).slice(0,3)){
        sentences.push(tr('Reviewers marked this issue resolved at ','Người đánh giá đã xác nhận khắc phục tại ')+item.file+':'+item.line+' — '+item.message);
      }
    }
    if(value.unrelated.length)sentences.push(tr('Unrelated baseline failures remain.','Vẫn còn lỗi ban đầu không liên quan.'));
    if(value.assessment.omitted.length)sentences.push(tr('Review coverage was limited.','Phạm vi đánh giá có giới hạn.'));
    if(reports.some(r=>r.findings.length))sentences.push(tr('See Review for remaining findings.','Xem các vấn đề còn lại trong phần đánh giá.'));
    if(value.diverged)sentences.push(tr('Your checkout has changed independently.','Thư mục của bạn đã thay đổi riêng.'));
    text(message,'p',sentences.join(' '));
    const toggle=text(message,'button',tr('Review','Xem đánh giá'));
    toggle.type='button';
    toggle.setAttribute('aria-expanded','false');
    const details=document.createElement('section');
    details.hidden=true;
    message.append(details);
    const row=content=>text(details,'div',content);
    row(value.source+' · '+value.parent+' → '+value.commit);
    for(const change of changes)row(change.kind+' '+change.path);
    for(const item of value.resolved||[])row(tr('Resolved · ','Đã khắc phục · ')+item.file+':'+item.line+' · '+item.message);
    row(tests+' — '+counts);
    for(const failure of value.unrelated)row(tr('Unrelated baseline failure · ','Lỗi ban đầu không liên quan · ')+failure);
    for(const report of reports){
      row((report.role==='standards'?'Standards':'Spec')+' · '+report.status);
      for(const finding of report.findings)row(finding.severity+' · '+finding.file+':'+finding.line);
    }
    if(value.inherited){
      row(tr('Inherited work','Thay đổi có sẵn'));
      text(details,'pre',value.inherited);
    }
    row(tr('Reviewed repair','Bản sửa đã đánh giá'));
    text(details,'pre',value.diff);
    toggle.onclick=()=>{
      details.hidden=!details.hidden;
      toggle.setAttribute('aria-expanded',String(!details.hidden));
    };
    panel.replaceChildren(message);
  } catch {
    // Rendering can fail independently of a confirmed receipt. Discard partial detail.
    panel.textContent=delivered+' · '+value.commit;
  }
}
`;
