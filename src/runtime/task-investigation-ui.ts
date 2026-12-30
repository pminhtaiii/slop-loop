/** Local repair approval belongs to the developer. All proposal text is inert. */
export const INVESTIGATION_UI = String.raw`
function planPanel(panel,result,choose,tr) {
 const {fixPlan:fix,checks,failed}=result;
 panel.replaceChildren(el('strong',tr('Investigator · Review the fix','Điều tra · Xem xét cách sửa')));
 for(const [title,value] of [
 [tr('Failed check','Kiểm thử lỗi'),failed+' · '+checks.join(', ')],
 [tr('Suspected cause','Nguyên nhân có thể'),fix.diagnosis],
 [tr('Location','Vị trí'),fix.suspectedCauseLocations.join(', ')],
 [tr('Proposed changes','Đề xuất sửa'),fix.strategy],
 [tr('Scope','Phạm vi'),fix.scopedChanges.join(', ')],
 [tr('Verify again','Kiểm tra lại'),checks.join(', ')]]){
  panel.append(el('div',title+' · '+value));
 }
 for(const [label,decision] of [[tr('Approve plan','Duyệt kế hoạch'),'approve'],[tr('Reject plan','Từ chối kế hoạch'),'reject'],[tr('Ask for clarification','Cần làm rõ'),'clarify']]){
  const button=el('button',label);
  button.type='button';
  button.onclick=()=>{if(button.isConnected)choose(decision)};
  panel.append(button);
 }
}
function investigationHold(reason,tr){
 switch(reason){
 case 'repair-exhausted':return tr('Repair incomplete. Conflicting changes or failed checks remain after the repair limit.','Chưa sửa xong. Vẫn còn xung đột hoặc kiểm thử lỗi sau khi hết lượt sửa.');
 case 'replan-exhausted':return tr('Repair incomplete. The planning limit was reached before the fix could be verified.','Chưa sửa xong. Đã hết lượt lập kế hoạch trước khi xác minh cách sửa.');
 case 'invalid-revision':return tr('Repair incomplete. The revised plan could not be verified.','Chưa sửa xong. Không thể xác minh kế hoạch mới.');
 case 'stale-plan':return tr('Plan changed or already answered. Reopen the repair.','Kế hoạch đã thay đổi hoặc đã có phản hồi. Mở lại tác vụ.');
 case 'awaiting-direction':return tr('Waiting for your direction. Start a new repair with the details.','Đang chờ hướng dẫn. Tạo tác vụ mới với thông tin bổ sung.');
 case 'parallel-unavailable':return tr('This fix needs multiple assignments. Parallel execution is unavailable.','Cần nhiều nhiệm vụ để sửa lỗi này. Chưa thể chạy song song.');
 case 'invalid-plan':return tr('The proposed scope or assignments could not be verified. No edits made.','Không xác minh được phạm vi hoặc phân công. Chưa sửa tệp.');
 case 'insufficient-evidence':return tr('More evidence is needed to diagnose this failure.','Cần thêm bằng chứng để chẩn đoán lỗi này.');
 case 'investigator-unavailable':return tr('Investigator unavailable. No edits made.','Không thể điều tra. Chưa sửa tệp.');
 }
}
`;
