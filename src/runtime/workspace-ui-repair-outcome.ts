/** Display only the repair owner's bounded milestones and report for this experiment. */
export const REPAIR_OUTCOME = String.raw`
  function repairStatusText(status){
    var labels={
      running:"Đang chạy","waiting-approval":"Đang chờ phê duyệt","waiting-info":"Đang chờ làm rõ",
      completed:"Đã hoàn tất",failed:"Thất bại",incomplete:"Chưa hoàn tất","implemented-unverified":"Đã sửa, chưa xác minh"
    };
    return Object.hasOwn(labels,status)?labels[status]:status;
  }
  function baselineLabel(ms){
    var item=ms.findLast(function(m){return m?.kind==="investigation_completed";});
    var summary=item?.summary||"";
    if(/^(no failing check observed|baseline (passed|succeeded))\b/i.test(summary))return "Kiểm thử ban đầu đã đạt";
    if(/^(baseline (reproduced|failed|failure)|failing check observed|failed check)\b/i.test(summary))return "Kiểm thử ban đầu thất bại · "+summary;
    return "Chưa có bằng chứng kiểm thử ban đầu";
  }
  function renderResult(thread,ctx,exp,st){
    var h=ctx.h,rep=exp.workflowReport||{},diff=rep.diff||exp.diff;
    var terminal=["completed","failed","incomplete","implemented-unverified"].includes(exp.status);
    var result=h("div","conv-card repair-result");
    result.appendChild(h("strong",null,(terminal?"Kết quả: ":"Tiến trình sửa lỗi: ")+repairStatusText(exp.status)));
    result.appendChild(h("p",null,baselineLabel(st.ms)));
    var failure=st.f[4]&&st.ms.findLast(function(m){return m?.kind==="verification_completed";});
    if(failure)result.appendChild(h("p","bad-text","Kiểm thử thất bại: "+(failure.summary||"Xác minh thất bại. Chưa có chi tiết.")));
    var stopped=st.ms.findLast(function(m){return m?.kind==="task_failed";});
    if(terminal&&exp.status!=="completed"&&stopped?.summary)result.appendChild(h("p","bad-text",stopped.summary));
    var plan=st.ms.findLast(function(m){return m?.kind==="plan_proposed";});
    if(exp.status!=="completed"&&plan)result.appendChild(h("p",null,"Kế hoạch đề xuất: "+(plan.summary||"Chưa có chi tiết.")));
    var files=Array.isArray(diff?.changedFiles)?diff.changedFiles.join(", "):"";
    if(files||diff?.patch){
      var detail=h("details","conv-artifact");
      detail.open=!terminal;
      detail.appendChild(h("summary",null,(st.d[3]?"Bản vá đã áp dụng":"Bản vá đề xuất")+(files?" · "+files:"")));
      detail.appendChild(h("pre",null,diff.patch||"Chưa có nội dung thay đổi"));
      result.appendChild(detail);
    }else{
      if(st.d[3])result.appendChild(h("p",null,"Đã áp dụng bản vá."));
      result.appendChild(h("p","muted","Chưa có nội dung thay đổi"));
    }
    result.appendChild(h("strong",null,"Kiểm thử và đánh giá hiện tại"));
    result.appendChild(h("p",st.f[4]?"bad-text":st.d[4]?"ok-text":"muted","Kiểm thử: "+(st.vc?"Đã thay thế bằng bản vá mới":st.f[4]?"Xác minh thất bại":st.d[4]?"Xác minh đã đạt":terminal?"Chưa có ghi nhận":"Đang chờ")));
    result.appendChild(h("p",st.f[5]?"bad-text":st.d[5]?"ok-text":"muted","Đánh giá: "+(st.rc?"Đã thay thế bằng bản vá mới":st.f[5]?"Đánh giá thất bại":st.d[5]?"Đánh giá đã xong":"Chưa thể hiển thị")));
    if(Array.isArray(rep.limitations)&&rep.limitations.length)result.appendChild(h("p","muted","Giới hạn hiển thị: "+rep.limitations.join("; ")));
    if(rep.safeNextAction)result.appendChild(h("p","muted","Bước tiếp theo: "+rep.safeNextAction));
    thread.appendChild(result);
  }
`;
