import { DELIVERY_SUMMARY_UI } from './task-delivery-summary-ui.ts';
/** Shared local delivery panel. All rendered strings are text nodes. */
export const DELIVERY_UI = String.raw`
${DELIVERY_SUMMARY_UI}
function deliveryPanel(panel,value,submit,tr,lifecycle){
 panel.replaceChildren();
 function line(text){const row=document.createElement('div');row.textContent=text;panel.append(row);}
 if(value.status==='held'){
 line(tr('Verified privately. Delivery unconfirmed. Check branch ownership, active worktrees, permissions and saved evidence before reopening.','Đã xác minh riêng. Chưa xác nhận bàn giao. Kiểm tra nhánh, quyền và bằng chứng trước khi mở lại.'));
 line(tr('The branch may already have moved. Compare its tip, index and working files with the approved commit. Preserve edits and reopen the saved repair before retrying.','Nhánh có thể đã thay đổi. So sánh đầu nhánh, vùng tạm và tệp đang làm việc với commit đã duyệt. Giữ lại chỉnh sửa và mở lại tác vụ trước khi thử lại.'));
 return;
 }
 if(value.status==='rejected'){
 line(tr('Delivery rejected. Your branch has not been advanced.','Đã từ chối bàn giao. Nhánh chưa được cập nhật.'));
 return;
 }
 if(value.status==='delivered'){
 localDeliverySummary(panel,value,tr);
 lifecycle?.(value,panel);
 return;
 }
 if(value.status!=='delivery-approval')return;
 line(tr('Verified privately. Review this local delivery.','Đã xác minh riêng. Xem lại bản bàn giao cục bộ.'));
 line(value.branch+' · '+value.parent+' → '+value.commit);
 line(tr('Keep this branch unchecked out in every worktree until delivery finishes. A concurrent checkout can move the branch without a receipt.','Không chuyển sang nhánh này ở bất kỳ cây làm việc nào cho đến khi hoàn tất. Thao tác đồng thời có thể làm nhánh thay đổi mà không có biên nhận.'));
 line(value.message);
 if(value.diverged)line(tr('Your checkout has changed independently. These changes will stay separate.','Thư mục đã thay đổi riêng. Các thay đổi này vẫn được giữ riêng.'));
 line(value.checks.map(c=>c.recipe+' · '+c.selection).join(', ')+' · '+value.passed+tr(' passed · ',' đạt · ')+value.failed+tr(' failed',' lỗi'));
 for(const report of value.assessment.reports)line((report.role==='standards'?'Standards':'Spec')+' · '+report.status);
 for(const failure of value.unrelated)line(tr('Unrelated baseline failure · ','Lỗi ban đầu không liên quan · ')+failure);
 for(const [name,patch] of [[tr('Inherited work','Thay đổi có sẵn'),value.inherited],[tr('Reviewed repair','Bản sửa đã đánh giá'),value.diff]]){
 if(!patch)continue;
 line(name);
 const pre=document.createElement('pre');pre.textContent=patch;panel.append(pre);
 }
 for(const decision of ['approve','reject']){
 const button=document.createElement('button');
 button.type='button';
 button.textContent=decision==='approve'?tr('Approve local delivery','Phê duyệt bàn giao cục bộ'):tr('Reject local delivery','Từ chối bàn giao cục bộ');
 button.onclick=()=>{if(button.isConnected)submit({decision,binding:value.binding});};
 panel.append(button);
 }
}
`;
