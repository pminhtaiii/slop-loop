export const REPAIR_ACTIONS = String.raw`  async function reloadState(ctx,id){
    var r=ctx.state.repair, generation=++r.generation;
    if(!id || r.admitting)return;
    function current(){return ctx.state.workflow==="repair" && generation===r.generation;}
    var confirmed=false;
    r.approval=null;
    ctx.renderAll();
    try{
      var er=await ctx.apiCall("repairStateRefresh",{id:id});
      if(!current())return;
      var exp=er.experiment||er;
      if(exp.id!==id)throw new Error("Experiment changed.");
      if(exp.status==="completed"&&stageState(exp).f[4])exp=Object.assign({},exp,{status:"failed"});
      confirmed=true;
      r.readUncertain=false;
      r.experiment=exp;
      r.experimentId=id;
      r.hostMissing=false;
      r.maxExpVer=Math.max(r.maxExpVer,exp.version||0);
      if(er.experiment&&hasT(er.liveActivityId)){
        r.experiment=Object.assign({},exp,{status:"running",control:null});
        r.busy=true;
        if(r.pendingActivityId!==er.liveActivityId)attachRepair(ctx,er.liveActivityId);
        else if(ctx.state.streamBroken){r.attach=function(){ctx.connectActivityStream(er.liveActivityId,hooks(ctx,er.liveActivityId));};r.attach();}
        ctx.setStatus("Running");
        return void ctx.renderAll();
      }
      if(!tasklessIntake(exp) && (exp.status==="waiting-approval" || exp.status==="waiting-info" || (!["completed","failed","incomplete","implemented-unverified"].includes(exp.status)&&(r.decisionRef || ctx.state.streamBroken)))){
        var approval=await ctx.apiCall("repairApprovalRead",{id:id});
        if(!current())return;
        var mode=approval?.control?.mode;
        if(mode==="approved"||mode==="runnable"){
          var control=exp.control;
          if(!Number.isSafeInteger(control?.taskVersion)||control.taskVersion<1||
            !Number.isSafeInteger(control.controlVersion)||control.controlVersion<0||
            control.controlVersion!==approval.control.version){
            throw new Error("Control versions unavailable or changed. Reload owner state.");
          }
        }
        r.approval=approval;
      }
      if(exp.status!=="running"){
        if(ctx.state.streamBroken||r.error===ctx.state.error)ctx.state.error=null;
        r.error=null;ctx.state.streamBroken=false;
        r.busy=false;
        r.decisionSubmitting=false;
        r.answerSubmitting=false;
      }
      ctx.setStatus(exp.status);
    }catch(e){
      if(!current())return;
      if(!confirmed&&r.experimentId===id){r.readUncertain=true;ctx.state.streamBroken=true;ctx.setStatus("Status uncertain");}
      if(e.code==="REAL_REPAIR_HOST_REQUIRED"){r.hostMissing=true;ctx.setStatus("Host Required");}
      ctx.state.error=errOf(e,"Refresh failed");
    }
    ctx.renderAll();
  }
  function isSup(r,ev,aid){if(!ev||ev.kind!=="waiting"||ev.stage!=="approval_pending")return false;if(r.resolvedIds[aid]||r.pendingActivityId!==aid)return true;return Boolean(ev.details&&typeof ev.details.version==="number"&&ev.details.version<r.maxExpVer);}
  function bindStart(repair,bug){
    repair.activityIds=[];repair.toolRow=null;
    repair.submittedBug=bug;
    repair.experimentId=null;repair.experiment=null;repair.approval=null;repair.decisionRef=null;repair.maxExpVer=0;
    repair.attach=null;repair.busy=true;
  }
  function hooks(ctx,aid,bug){
    function current(){var r=ctx.state.repair;return ctx.state.workflow==="repair"&&!r.admitting&&r.pendingActivityId===aid&&!r.resolvedIds[aid];}
    // The admission belongs to the new start. Only an explicit refusal can restore the previous experiment.
    var previous;
    if(bug){
      var repair=ctx.state.repair;
      previous={activityIds:repair.activityIds,experimentId:repair.experimentId,experiment:repair.experiment,submittedBug:repair.submittedBug,decisionRef:repair.decisionRef,maxExpVer:repair.maxExpVer};
      bindStart(repair,bug);
    }
    function select(r,id){
      if(id&&!r.experimentId)r.experimentId=id;
    }
    return{
      onEvent:function(ev){if(!current())return;var r=ctx.state.repair;if(ev.details)select(r,ev.details.experimentId);if(ev.kind==="progress"&&ev.stage==="resumed"&&ev.details?.experimentId===r.experiment?.id){
        r.generation++;r.approval=null;r.decisionRef=null;r.experiment=Object.assign({},r.experiment,{status:"running",control:null});
      }
      if(isSup(r,ev,aid)){r.supersededAlert="Ignored replayed approval hold.";return;}ctx.setStatus(ev.kind==="progress"?"Running ("+ev.stage+")":ev.outcomeCode==="REJECTED"?"Rejected":ev.kind);},
      onTerminal:function(rec){if(!current())return;var r=ctx.state.repair,last=rec.events&&rec.events.length?rec.events[rec.events.length-1]:null;ctx.state.pendingSubmit=false;r.busy=false;r.decisionSubmitting=false;r.answerSubmitting=false;if(isSup(r,last,aid)){r.supersededAlert="Ignored replayed approval hold.";return void ctx.renderAll();}r.resolvedIds[aid]=true;r.attach=null;if(last&&last.kind==="failed"&&last.summary)ctx.state.error=(last.outcomeCode?last.outcomeCode+": ":"")+last.summary;select(r,last&&last.details&&last.details.experimentId);
        if(previous&&!r.experimentId&&last&&last.kind==="failed"&&last.outcomeCode==="EXPERIMENT_ACTIVE"){Object.assign(r,previous);if(!r.experimentId){r.blocked=false;ctx.state.streamBroken=false;if(picker)markIntake("");return void ctx.renderAll();}}
        var id=r.experimentId;if(id)void reloadState(ctx,id);else{r.busy=Boolean(bug);ctx.state.streamBroken=true;ctx.state.error="Outcome unknown. Inspect the new experiment in a separate tab.";ctx.renderAll();}},
      onFailure:function(){if(!current())return;ctx.state.repair.attach=null;if(bug&&!ctx.state.repair.experimentId)ctx.state.error+=" Repair outcome unknown. Inspect the new experiment in a separate tab before continuing.";ctx.state.pendingSubmit=false;ctx.state.repair.decisionSubmitting=false;ctx.state.repair.answerSubmitting=false;}
    };
  }
  function attachRepair(ctx,aid,bug){
    var r=ctx.state.repair;
    if(r.pendingActivityId)r.resolvedIds[r.pendingActivityId]=true;
    r.pendingActivityId=aid;
    var callbacks=hooks(ctx,aid,bug);
    if(!r.activityIds.includes(aid))r.activityIds.push(aid);
    r.attach=function(){
      ctx.state.pendingSubmit=true;
      ctx.connectActivityStream(aid,callbacks);
    };
    if(ctx.state.workflow==="repair")r.attach();
  }
  async function postAct(ctx,route,params,body,flag,relErr,bug){
    var r=ctx.state.repair;if(ctx.state.streamBroken||r.busy||r.admitting)return false;++r.generation;r.admitting=true;r.busy=true;r[flag]=true;r.supersededAlert=null;ctx.state.error=null;ctx.setStatus("Submitting...");ctx.renderAll();
    try{if(route==="repairDecisionAsync")await confirmPresentation(ctx,params.id,r.approval);var res=await ctx.apiCall(route,params,body);if(!res||!hasT(res.activityId))throw new Error("Missing activity receipt.");r.admitting=false;if(route==="repairContinueAsync"){r.decisionRef=null;r.approval=null;}if(route==="repairDecisionAsync"){r.decisionRef=body.decision==="approve"&&res.decision&&res.decision.eventRef;r.approval=null;}if(picker&&bug)markIntake("");
      if (r!==ctx.state.repair || !ctx.state.workflow) return false;
      attachRepair(ctx,res.activityId,bug);
      return true;}
    catch(e){r.admitting=false;r.busy=false;r[flag]=false;if(relErr)r.approval=null;var unknown=(!e.status||e.status===408||e.status>=500)&&(Boolean(bug)||!String(e.message).includes("Approval changed"));if(unknown&&bug)bindStart(r,bug);r.blocked=Boolean(unknown);r.error=unknown?"Outcome unknown. Inspect owner state before another action. "+errOf(e,""):errOf(e,"Refused");if(ctx.state.workflow!=="repair")return false;ctx.state.pendingSubmit=false;ctx.state.streamBroken=unknown;ctx.state.error=r.error;ctx.setStatus(unknown?"Unknown":"Refused");ctx.renderAll();return false;}
  }
  function tasklessIntake(exp){
    return exp&&exp.taskId===null&&!exp.workflowClarification&&exp.submission?.questions?.length;
  }
  function intakePending(r){return tasklessIntake(r.experiment)&&r.experiment.status==="waiting-info";}
  function renderIntake(thread,ctx,exp){
    var r=ctx.state.repair,h=ctx.h;
    var card=h("div","conv-card");
    card.appendChild(h("p",null,"No task started. End this intake, review the recorded answers in the form, then submit a new repair."));
    card.appendChild(btn(ctx,"primary","End intake and edit",r.busy||ctx.state.streamBroken,function(){
      if(r.experiment!==exp)return;
      function fill(id,value,prop){
        var field=ctx.byId("conv-"+id);
        if(!field||field.value.trim()||!hasT(value))return;
        field.value=value;
        if(prop)r[prop]=value;
      }

      exp.submission.questions.forEach(function(q){
        var answer=exp.answers?.find(function(a){return a.questionId===q.questionId&&a.questionDigest===q.questionDigest;});
        if(!Array.isArray(answer?.answers))return;
        var value=answer.answers.join("; ");
        if(q.questionId==="q-reproduction")fill("repair-check",value,"failingCheck");
        if(q.questionId==="q-acceptance-criteria")fill("repair-acceptance",value,"acceptanceText");
        if(q.questionId==="q-intent")fill("prompt-input",value);
      });
      fill("prompt-input",r.submittedBug?.goal);
      void postAct(ctx,"repairContinueAsync",{id:exp.id},{kind:"end",expectedTaskVersion:0,expectedControlVersion:0,idempotencyKey:key("end")},"decisionSubmitting",false);
    }));
    card.appendChild(btn(ctx,null,"Reload owner state",r.busy&&!ctx.state.streamBroken,function(){void reloadState(ctx,exp.id);}));
    thread.appendChild(card);
  }
  function answered(exp,q){
    var size=q.questions?.length||1;
    return Array.isArray(exp.answers)&&exp.answers.some(function(a){
      return a.questionId===q.questionId&&a.questionDigest===q.questionDigest&&
        Array.isArray(a.answers)&&a.answers.length===size&&a.answers.every(hasT);
    });
  }
  function clarificationAnswered(exp){
    var list=exp.workflowClarification?[exp.workflowClarification]:exp.submission?.questions;
    return list&&list.length&&list.every(function(q){return answered(exp,q);});
  }
  function renderClarification(thread,ctx,exp){
    var group=exp.workflowClarification||exp.submission;
    if(!group||!group.questions||!group.questions.length)return;
    var r=ctx.state.repair;
    var q=exp.workflowClarification||group.questions.find(function(item){return !answered(exp,item);});
    if(!q||answered(exp,q))return;
    var questions=exp.workflowClarification?group.questions:[q];
    var draftKey=JSON.stringify([exp.id,q.questionId,q.questionDigest]);
    if(!r.answers||r.draftDigest!==draftKey){r.draftDigest=draftKey;r.answers=[];}
    var card=ctx.h("div","conv-card approval");
    card.appendChild(ctx.h("strong",null,"Clarification Needed"));
    var inputs=questions.map(function(item,i){
      var field=mk("input","conv-input");
      field.setAttribute("aria-label","Clarification answer"+(questions.length>1?" "+(i+1):""));
      field.value=r.answers[i]||"";
      field.addEventListener("input",function(){r.answers[i]=field.value;});
      add(card,[ctx.h("p",null,item.text),field]);
      return field;
    });
    var note=ctx.h("p","muted","");
    note.setAttribute("role","status");
    card.appendChild(note);
    var disabled=r.busy||r.answerSubmitting||ctx.state.streamBroken||!Number.isSafeInteger(exp.version)||exp.version<1;
    card.appendChild(btn(ctx,"primary",r.answerSubmitting?"Submitting...":"Submit Answer",disabled,function(){
      var answers=inputs.map(function(field){return field.value.trim();});
      if(!answers.every(hasT)){
        note.textContent="Answer every question before submitting.";
        inputs[answers.findIndex(function(value){return !value;})].focus();
        return;
      }
      if(r.experiment===exp&&!r.answerSubmitting)void postAct(ctx,"repairAnswerAsync",{id:r.experimentId},{questionId:q.questionId,questionDigest:q.questionDigest,experimentVersion:exp.version,answers:answers,idempotencyKey:key("ans")},"answerSubmitting",false);
    }));
    thread.appendChild(card);
  }
`;
