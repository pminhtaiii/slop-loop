/** Show the confirmed observation separately from whether Studio performed the transition. */
export const HANDOFF_UI = String.raw`
if(state.automaticHandoff)watch.append(el('p',tr('Automatic handoff after verification and review.','Tự động bàn giao sau khi xác minh và đánh giá.')));
if(state.eligible)watch.append(el('p',tr('Eligible for review. No changes made.','Đủ điều kiện đánh giá. Không thay đổi PR.')));
if(state.promotion==='confirmed'){
 watch.append(el('p',tr('Studio marked this PR ready. Monitoring ended.','Studio đã chuyển PR sang trạng thái sẵn sàng. Đã dừng theo dõi.')));
 if(state.mergeable!==true||!['local-only','checks-passed'].includes(state.checkStatus)||state.investigation!=='assessed'||state.proposal)
 watch.append(el('p',tr('New evidence needs attention. Check GitHub.','Có thông tin mới cần xem xét. Kiểm tra GitHub.')));
}
if(state.promotion==='external')watch.append(el('p',tr('Marked ready outside Studio. Readiness unverified.','PR đã được đánh dấu sẵn sàng bên ngoài Studio. Chưa xác minh.')));
if(state.promotion==='ambiguous')watch.append(el('p',tr('Ready transition unconfirmed. Check GitHub.','Chưa xác nhận chuyển trạng thái. Kiểm tra GitHub.')));
if(state.localOnly)watch.append(el('p',tr('Local verification only. No CI configured.','Chỉ kiểm tra cục bộ. Không có CI.')));
`;
