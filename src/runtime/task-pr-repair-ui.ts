/** Correction approvals in the same authenticated Unified Chat publication panel. */
export const CORRECTION_UI = String.raw`
if(state.rounds>=3) {
 watch.append(el('strong',tr('Repair budget exhausted','Đã hết lượt sửa')));
 for(const row of state.history || []) watch.append(el('p',row.event+' · '+(row.head||'')));
}
if(state.canRepair&&state.proposal&&!state.proposal.reportOnly)control('Review correction','Xem đề xuất sửa','repair-preview');
const repair=state.repair;
if(repair&&state.status==='approval'){
 watch.append(el('p',repair.account+' · '+repair.repository+' · '+repair.remote+' / '+repair.branch+' → '+repair.base));
 watch.append(el('code',repair.head),el('p',repair.message));
 for(const group of repair.groups)watch.append(el('p',group.file+' · '+group.reason));
 watch.append(el('p',tr('Isolated edits and checks · ','Sửa riêng và kiểm tra · ')+repair.checks.map(c=>c.recipe+' '+c.selection).join(', ')));
 watch.append(el('p',tr('Commit and existing branch push require separate approvals.','Cần phê duyệt riêng cho commit và đẩy lên nhánh hiện tại.')));
 if(repair.stage==='repair'){
   function permission(en,vi){
    const label=el('label');
    const box=el('input');
    box.type='checkbox';
    label.append(box,tr(en,vi));
    watch.append(label);
    return box;
   }
   const replies=permission('Allow replies','Cho phép trả lời');
   const resolutions=permission('Allow resolutions','Cho phép đóng thảo luận');
   resolutions.disabled=true;
   replies.onchange=()=>{resolutions.disabled=!replies.checked;if(!replies.checked)resolutions.checked=false;};
   watch.append(button('Approve isolated repair','Phê duyệt sửa riêng',()=>{
    watch.replaceChildren(el('p',tr('Verifying correction…','Đang kiểm tra thay đổi…')));
    void refresh('repair-approve',state.binding,{replies:replies.checked,resolutions:resolutions.checked});
   }));
 }else{
   watch.append(el('pre',repair.diff),el('code',repair.commit));
   watch.append(el('p',repair.proof.passed+tr(' checks passed · ',' kiểm tra đạt · ')+repair.proof.reviews.map(r=>r.role+' '+r.status).join(', ')));
   if(repair.stage==='commit')control('Approve exact commit','Phê duyệt commit này','repair-commit');
   if(repair.stage==='push')control('Approve branch push','Phê duyệt đẩy nhánh','repair-push');
 }
 control('Decline correction','Từ chối thay đổi','repair-decline');
 return;
}
`;
