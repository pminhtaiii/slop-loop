// Keep just the opaque key in this tab until authorized owner state resolves admission.
export const CONVERSATION_AUTO = String.raw`
  var receiveAutoRepair;
  var auto=byId("auto-mode");
  routes.auto={method:"POST",path:"/api/conversations/intake"};
  if(auto){
    auto.onchange=renderAll;
    state.questions.autoKey=sessionStorage.getItem("studio.auto");
    window.addEventListener("pagehide",function(){
      var q=state.questions;
      if(q.autoKey&&memToken)void fetch(routes.auto.path,{method:"POST",keepalive:true,headers:{"content-type":"application/json","x-operator-token":memToken},body:JSON.stringify({action:"cancel",idempotencyKey:q.autoKey})}).catch(function(){});
    });
  }
  function clearAuto(q){
    q.autoKey=null;
    sessionStorage.removeItem("studio.auto");
  }
  function renderAuto(thread){
    if(!auto)return;
    var q=state.questions,visible=state.workflow==="questions"&&!q.sessionId;
    byId("auto-controls").classList.toggle("hidden",!visible);
    if(q.autoKey&&state.workflow==="repair")byId("conv-submit-btn").disabled=true;
    if(!visible)return;
    var r=state.repair;
    var blocked=r.intake||r.busy||r.admitting||r.blocked||["waiting-approval","waiting-info","running"].includes(r.experiment?.status);
    auto.disabled=Boolean(q.autoKey||blocked);
    if(blocked)auto.checked=false;
    if(auto.checked)byId("conv-prompt-input").placeholder="Ask a repository question or describe the bug…";
    if(q.autoKey){
      byId("conv-submit-btn").disabled=true;
      var check=h("button",null,q.routing?"Cancel routing":"Check Auto status");
      check.type="button";
      check.disabled=!memToken;
      check.onclick=function(){void submitAuto(q.routing?"cancel":"status");};
      thread.appendChild(h("p",null,q.routing?"Checking request…":"Outcome unknown. Check status or contact the operator."));
      thread.appendChild(check);
    }
  }
  function cancelAuto(){
    if(auto&&state.questions.autoKey)void submitAuto("cancel");
  }
  async function submitAuto(action){
    var q=state.questions, input=byId("conv-prompt-input");
    var original=action?null:input.value,text=input.value.trim(),key=q.autoKey||crypto.randomUUID();
    if(!action&&(!text||q.autoKey||auto.disabled||!state.target))return;
    var attempt={};
    q.attempt=attempt;
    q.autoKey=key;
    sessionStorage.setItem("studio.auto",key);
    q.routing=!action;
    state.error=null;
    renderAll();
    var result;
    try{
      result=await apiCall("auto",{},action?{action:action,idempotencyKey:key}:{mode:"auto",selection:state.target.selection,text:input.value,version:1,idempotencyKey:key});
    }catch(e){
      if(state.questions!==q||attempt!==q.attempt)return;
      if(!action&&([400,413,429].includes(e.status)||e.code==="INTAKE_BUSY"))result={state:"manual"};
      else if(!action)return submitAuto("cancel");
    }
    if(state.questions!==q||attempt!==q.attempt)return;
    if(action==="status"&&["extracting","clarify"].includes(result?.state))return submitAuto("cancel");
    q.routing=false;
    auto.checked=false;
    if(result?.localStart){
      clearAuto(q);
      renderAll();
      if(!action&&input.value===original&&state.workflow==="questions"&&state.target?.localDelivery){
        input.value=text;
        await inspectWorkspace(false,{key:key,preview:result.localStart});
      }
      return;
    }
    if(result?.state==="manual"||result?.state==="cancelled"){
      clearAuto(q);
      if(state.workflow==="questions"){
        if(result.state==="manual")state.error=result.suggestion==="repair"?"Select Fix bug and supply more detail. No task has started.":"No question started. Choose a workflow or revise the request.";
        input.focus();
      }
    }else if(result?.suggestion==="repair"&&result.activityId&&["clarify","started","unknown"].includes(result.state)){
      if(action&&result.state==="clarify")return submitAuto("cancel");
      // A switch after dispatch detaches. Keep the key until the user returns to check status.
      if(state.workflow!=="questions"&&(state.workflow!=="repair"||state.repair.inspectOnly))return;
      clearAuto(q);
      var edited=input.value!==original?input.value:null;
      input.value="";
      if(state.workflow==="questions")switchWorkflow("repair");
      input.value=edited??"";
      return receiveAutoRepair(ctx,key,result,action,edited===null?"":null);
    }else if(result?.state==="started"&&result.activityId&&result.sessionId&&state.workflow==="questions"){
      q.autoTarget=result.target;
      return sliceHandlers.questions.submit(ctx,{...result,original:original,text:action?"Question recovered":text});
    }
    renderAll();
  }
`;
