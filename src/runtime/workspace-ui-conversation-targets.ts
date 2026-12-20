export const CONVERSATION_TARGETS = String.raw`
  var picker=byId("python-target");
  routes.targets={method:"GET",path:"/api/conversations/targets"};
  var expiryTimer;
  async function loadTargets(){
    clearTimeout(expiryTimer);
    if(!picker)return;
    var active=state;
    state.target=null;
    picker.disabled=true;
    clearEl(picker);
    picker.appendChild(new Option("Chọn dự án",""));
    renderTargets();
    if(!memToken)return;
    try{
      var rows=await apiCall("targets",{});
      if(active!==state)return;
      ["Local","Demo"].forEach(function(group){
        var opt=h("optgroup");
        opt.label=group==="Local"?"Dự án cục bộ":"Dự án mẫu";
        rows.forEach(function(row){
          if(row.group===group)opt.appendChild(new Option(row.name,row.selection));
        });
        if(opt.children.length)picker.appendChild(opt);
      });
      picker.disabled=!rows.length;
      if(rows.length)expiryTimer=setTimeout(function(){
        if(active!==state)return;
        state.error="Lựa chọn dự án đã hết hạn. Vui lòng chọn lại dự án.";
        void loadTargets();
      },14*60*1000);
      picker.onchange=function(){
        if(state.workflow==="repair")sliceHandlers.repair.cancelDescription(ctx);
        cancelAuto();
        state.target=rows.find(function(row){return row.selection===picker.value;});
        state.error=null;
        renderAll();
      };
    }catch(_){
      if(active!==state)return;
      state.error="Không thể tải danh sách dự án. Vui lòng kiểm tra Quyền truy cập.";
    }
    renderAll();
  }

  function renderTargets(){
    if(!picker)return;
    var wf=state.workflow, target=state.target;
    var active=wf==="questions"&&state.questions.sessionId&&!state.questions.expired;
    var hidden=(wf!=="questions"&&wf!=="repair")||Boolean(active);
    byId("target-controls").classList.toggle("hidden",hidden);
    picker.required=!hidden;
    picker.disabled=hidden||picker.options.length<2||state.pendingSubmit;
    byId("target-workflows").textContent=target?"Hỗ trợ: "+[target.questions&&"Hỏi về mã nguồn",target.repair&&"Sửa lỗi"].filter(Boolean).join(", "):
      !memToken?"Áp dụng mã truy cập để tải danh sách dự án.":picker.options.length<2?"Chưa có dự án chuẩn bị sẵn.":"Chọn một dự án.";
    if(!hidden&&(!target||!(wf==="questions"&&auto?.checked?target.questions||target.repair:target[wf])))byId("conv-submit-btn").disabled=true;
  }
`;
