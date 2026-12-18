/** Prepared targets only. Keep just the opaque recovery key in the tab URL. */
export const CONVERSATION_INTAKE = String.raw`
  routes.intake={method:"POST",path:"/api/conversations/intake"};
  function markIntake(id){
    history.replaceState(null,"",id?"/conversation/repair#repair-"+id:location.pathname);
  }
  if(picker)window.addEventListener("pagehide",function(){
    var draft=state.repair.intake;
    if(!draft||!memToken)return;
    void fetch(routes.intake.path,{
      method:"POST",keepalive:true,headers:{"Content-Type":"application/json","x-operator-token":memToken},
      body:JSON.stringify({idempotencyKey:draft.id,action:"cancel"})
    }).catch(function(){});
  });
  function repairActive(r){
    return ["waiting-approval","waiting-info","running"].includes(r.experiment?.status);
  }
  function intakeControls(ctx,thread){
    var r=ctx.state.repair, d=r.intake, card=mk("div","conv-card");
    if(!picker||r.inspectOnly)return;
    if(!d&&r.receipt&&r.receipt.activityId===r.pendingActivityId&&!r.experimentId&&ctx.state.streamBroken){
      d=r.intake={id:r.receipt.id,state:"unknown"};
      ctx.state.error=null;
    }
    if(r.autoTarget)thread.appendChild(mk("strong",null,"Auto selected Fix bug for "+r.autoTarget));
    if(d||repairActive(r)){
      ctx.byId("conv-submit-btn").disabled=Boolean(!d||d.state!=="clarify");
    }
    if(!d){
      card.appendChild(mk("p","muted","Describe the goal, actual result and expected result. Send uses Groq for extraction and may start a repair immediately."));
    }else{
      var waiting=d.state==="clarify";
      if(waiting){
        var fields={goal:"goal",observedBehavior:"observed behavior",expectedBehavior:"expected behavior"};
        card.appendChild(mk("strong",null,"Draft for "+d.target));
        Object.keys(fields).forEach(function(k){if(d.facts[k])card.appendChild(mk("p",null,fields[k]+": "+d.facts[k]));});
        if(d.confirmText)card.appendChild(mk("p",null,d.version===1?"Edit your description or Send unchanged to start.":"Send unchanged to start, or cancel to make further edits."));
        else if(d.mode==="repair"&&d.facts.goal&&d.facts.observedBehavior&&!d.facts.expectedBehavior)card.appendChild(mk("p",null,"What should happen instead?"));
        else card.appendChild(mk("p",null,"Please provide "+Object.keys(fields).filter(function(k){return !d.facts[k];}).map(function(k){return fields[k];}).join(", ")+"."));
      }else card.appendChild(mk("p",null,d.state==="unknown"?"Outcome unknown. Check status or ask the operator to reconcile.":"Checking description…"));
      if(d.state==="unknown")card.appendChild(btn(ctx,null,"Check status",false,function(){void submitDescription(ctx,"status");}));
      else card.appendChild(btn(ctx,null,"Cancel draft",false,function(){void submitDescription(ctx,"cancel");}));
    }
    thread.appendChild(card);
  }
  async function submitDescription(ctx,action,text){
    var r=ctx.state.repair;
    var original=action?(r.intake?.confirmText??null):ctx.byId("conv-prompt-input").value;
    var id=r.intake?.id||crypto.randomUUID(), d={id:id,state:"extracting",confirmText:original};
    var mode=r.intake?.mode||"repair";
    var payload=action?{idempotencyKey:id,action:action}:{idempotencyKey:id,mode:mode,selection:ctx.state.target.selection,text:text,version:(r.intake?.version||0)+1};
    if(!action)r.selectionAtSend=payload.selection;
    r.intake=d;
    markIntake(id);
    ctx.state.error=null;
    ctx.renderAll();
    var result;
    try{
      result=await ctx.apiCall("intake",{},payload);
    }catch(e){
      if(r.intake!==d)return;
      if(!action&&([400,413,429].includes(e.status)||e.code==="INTAKE_BUSY")){
        if(payload.version>1)return submitDescription(ctx,"cancel");
        result={state:"manual"};
      }else{
        // Cancel only unfinished work. An admitted repair returns its existing receipt.
        if(!action)return submitDescription(ctx,"cancel");
        try{result=await ctx.apiCall("intake",{},{idempotencyKey:id,action:"status"});}
        catch(_){result={state:"unknown"};}
      }
    }
    if(r.intake!==d||ctx.state!==state)return;
    return receiveDescription(ctx,id,result,action,mode,original);
  }
  receiveAutoRepair=function(ctx,id,result,action,original){
    markIntake(id);
    return receiveDescription(ctx,id,result,action,"auto",original);
  };
  function receiveDescription(ctx,id,result,action,mode,original){
    var r=ctx.state.repair,input=ctx.byId("conv-prompt-input");
    if(result?.suggestion==="repair")r.autoTarget=result.target;
    if(result?.state==="clarify"&&!action){
      r.intake={...result,id:id,mode:mode};
      if(input.value===original)input.value=result.confirmText||"";
      ctx.renderAll();
      input.focus();
      return;
    }
    if(["extracting","clarify"].includes(result?.state)&&action==="status")return submitDescription(ctx,"cancel");
    if(result?.state==="started"&&result.activityId){
      r.intake=null;
      var bug=Object.assign({repositoryId:result.target},result.facts);
      if(ctx.state.workflow==="repair"&&input.value===original)input.value="";
      if(result.experimentId&&action&&ctx.state.workflow==="repair"){
        ctx.state.streamBroken=false;
        bindStart(r,bug);
        r.busy=false;
        r.experimentId=result.experimentId;
        void reloadState(ctx,r.experimentId);
        return;
      }
      r.receipt={id:id,activityId:result.activityId};
      attachRepair(ctx,result.activityId,bug);
    }else if(result?.state==="manual"||result?.state==="cancelled"){
      r.intake=null;
      if(r.receipt?.id===id){
        r.receipt=null;
        r.busy=false;
        ctx.state.streamBroken=false;
      }
      r.autoTarget=null;
      markIntake("");
      if(result.state==="manual"&&result.reselect&&ctx.state.target?.selection===r.selectionAtSend){
        ctx.state.error="Project selection unavailable. Choose a project again, review your description and Send.";
        void loadTargets();
      }else if(result.state==="manual")ctx.state.error="No repair started. Send a fresh description with the goal, actual and expected behavior. Remove sensitive details or ask the operator to check extraction.";
      else if(ctx.state.workflow==="repair"){ctx.state.error="Draft cancelled. Send a fresh description to try again.";if(input.value===original)input.value="";}
    }else r.intake={id:id,state:"unknown"};
    ctx.renderAll();
  }
  function recoverDescription(ctx){
    if(!picker||ctx.state.repair.intake)return;
    var match=/^#repair-([a-f0-9-]{36})$/.exec(location.hash);
    if(!match)return;
    ctx.state.repair.intake={id:match[1]};
    void submitDescription(ctx,"cancel");
  }
  function cancelDescription(ctx){
    if(ctx.state.repair.intake)void submitDescription(ctx,"cancel");
  }
`;
