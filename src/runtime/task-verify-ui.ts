/** Poll operator-bound verification while the task is active. Never send files, policy or evidence from the browser. */
import { DELIVERY_UI } from './task-delivery-ui.ts';
export const TASK_VERIFY_UI = String.raw`
  ${DELIVERY_UI}
  var verifyPanel,verificationId,verificationEpoch=0;
  async function readDelivery(target,id,tick,decision){
    if(!target||!id||tick!==verificationEpoch||state.target!==target||id!==workspaceId)return;
    verifyPanel.textContent='Checking local delivery…';
    const value=await apiCall("taskDeliver",{},{selection:target.selection,taskId:id,...decision}).catch(()=>({status:'held'}));
    if(tick!==verificationEpoch||state.target!==target||id!==workspaceId)return;
    deliveryPanel(verifyPanel,value,fields=>readDelivery(target,id,tick,fields),en=>en,continueDelivery);
  }
  function continueDelivery(value,panel){
    const target=state.target, button=h('button','','Continue on this branch');
    const hint=h('span','','Describe the next repair in the conversation box.');
    button.type='button';
    panel.append(hint,button);
    button.onclick=async function(){
      if(!button.isConnected||state.preparing||state.target!==target||workspaceId!==value.taskId)return;
      const instruction=byId('conv-prompt-input').value;
      if(!instruction.trim()||new TextEncoder().encode(instruction).length>4096){hint.textContent='Enter a repair instruction (up to 4096 bytes).';return;}
      const active=state;
      active.preparing=true;
      button.disabled=true;
      renderPreparation(target);
      try{
        const result=await apiCall('continueTask',{},{selection:target.selection,taskId:value.taskId,binding:value.binding,instruction});
        if(active!==state||target!==state.target||workspaceId!==value.taskId)return;
        if(result.status!=='isolated'){hint.textContent='Cannot continue. Check the branch tip, active worktrees, existing continuations and permissions.';return;}
        workspaceId=result.taskId;
        workspaceReceipt={taskId:result.taskId,receipt:result.receipt};
        progressStatus.textContent='';
        workspaceStatus.textContent='Fresh workspace on '+result.branch;
        drawVerification(null);
      }catch{hint.textContent='Continuation unconfirmed. Reopen the project to check.';}
      finally{active.preparing=false;button.disabled=false;renderPreparation(state.target);}
    };
  }
  if(addProject){
    routes.continueTask={method:'POST',path:'/api/conversations/projects/continue'};
    routes.taskDeliver={method:"POST",path:"/api/conversations/projects/deliver"}; routes.taskVerify={method:"POST",path:"/api/conversations/projects/verify"};
    verifyPanel=h("div");
    verifyPanel.id="task-verification";
    verifyPanel.setAttribute("role","status");
    verifyPanel.hidden=true;
    addProject.after(verifyPanel);
  }
  function drawVerification(result){
    if(!verifyPanel)return;
    clearEl(verifyPanel);
    verifyPanel.hidden=!result;
    if(!result)return;
    if(result.status==='committed'&&result.localDelivery){
       void readDelivery(state.target,workspaceId,++verificationEpoch);
       return;
    }
    if(result.retirement?.status==="retired"){showRetired(result.retirement);return;}
    if(result.status==="held"&&result.reason==="review"){
      verifyPanel.textContent="Review paused. Reconcile saved evidence, permissions and usage before continuing.";
      return;
    }
    if(result.status==="review-paused"){
      verifyPanel.append(h("span","","Review paused."));
      result.completed.forEach(function(role){
        verifyPanel.append(h("strong","",(role==="standards"?"Standards":"Spec")+" · Saved"));
      });
      var resumeReview=h("button","","Resume review"),reviewTask=workspaceId,reviewTarget=state.target;
      resumeReview.type="button";
      resumeReview.onclick=function(){
        if(state.target!==reviewTarget||workspaceId!==reviewTask||state.preparing)return;
        verifyPanel.textContent="Resuming review…";
        void readVerification(reviewTarget,reviewTask,++verificationEpoch,{decision:"resume-review",binding:result.binding});
      };
      verifyPanel.append(resumeReview);
      return;
    }
    if(result.status==="corrected"&&result.canRecheck){
 var check=h("button","","Check correction and resume reviewers"),checkTask=workspaceId,checkTarget=state.target;
 check.type="button";
 check.onclick=function(){
 if(state.target!==checkTarget||workspaceId!==checkTask||state.preparing)return;
 check.disabled=true;
 check.textContent="Checking correction…";
 void readVerification(checkTarget,checkTask,++verificationEpoch,{decision:"recheck",binding:result.binding});
 };
 verifyPanel.append(check);
 }
 if(result.status==="held"&&result.reason){
 var cause={"checks-failed":"Correction failed a required check. Review paused.","runner-unavailable":"Checks unavailable. Review paused.",continuity:"Original reviewer context unavailable. Review paused."}[result.reason];
 if(cause){verifyPanel.textContent=cause;return;}
 }
 var title={equivalent:"Review evidence still applies. No commit approved.",corrected:"Correction saved. Checks pending.",changes:"Review requested changes.",checking:"Verifying repair…",approval:"Approval needed for this commit.",approved:"Approved commit interrupted.",unfinished:"Verified commit interrupted.",rejecting:"Rejection interrupted. Confirm rejection to finish.",confirm:"Approval interrupted. Confirm the exact proposal again.",committed:"Verified repair committed.",rejected:"Commit rejected. Task paused.",held:"Evidence or permission changed. Commit paused."}[result.status];
    verifyPanel.append(h("span","",title||"Verification paused."));
    if(result.status==="equivalent"){
      var proof=result.equivalence;
      verifyPanel.append(h("div","","Reviewed revision · "+proof.reviewed));
      verifyPanel.append(h("div","","Proposed squash · "+proof.target));
      verifyPanel.append(h("div","","Same starting and resulting trees · "+proof.start+" → "+proof.tree));
    }
    if(result.assessment) result.assessment.reports.forEach(function(review){
      var title=review.role==="standards"?"Standards":"Spec";
      verifyPanel.append(h("strong","",title+" · "+(review.status==="pass"?"Passed":"Blocked")));
      review.findings.forEach(function(finding){
        verifyPanel.append(h("div","",finding.severity+" · "+finding.file+":"+finding.line+" ("+finding.side+") · "+finding.message));
      });
    });
    if(result.repair){
      var repair=result.repair;
      var summary=repair.actions+(repair.actions===1?" correction":" corrections")+" · "+repair.excluded+(repair.excluded===1?" advisory":" advisories")+" · "+repair.used+" of "+repair.limit+" rounds used";
      verifyPanel.append(h("div","",summary));
      var reason={oversized:"The combined findings exceed the coder assignment limit. No correction was sent.",exhausted:"Repair limit reached. Remaining findings need your attention.",permission:"Correction paused. Permission or budget unavailable.",uncertain:"Correction paused. Check the previous attempt before continuing."}[repair.status];
      if(reason)verifyPanel.append(h("div","",reason));
      if(result.status==="changes"&&repair.status==="available"){
        var assign=h("button","","Assign corrections to coder");
        assign.type="button";
        assign.onclick=function(){
          assign.disabled=true;
          assign.textContent="Saving correction…";
          void readVerification(state.target,workspaceId,++verificationEpoch,{decision:"repair",binding:result.binding});
        };
        verifyPanel.append(assign);
      }
    }
    if(typeof result.passed==="number"){
      verifyPanel.append(h("div","",result.passed+" passed · "+result.failed+" failed"));
      (result.unrelated||[]).forEach(function(test){
        verifyPanel.append(h("div","","Unrelated baseline failure · "+test+" · left unchanged."));
      });
    }
    if(!["approval","approved","confirm","rejecting","unfinished"].includes(result.status))return;
    result.changes.forEach(function(change){verifyPanel.append(h("div","",change.kind+" "+change.path));});
    verifyPanel.append(h("div","","Proposed message: "+result.message));
    var actions={approval:["approve","reject"],approved:["approve"],confirm:["approve"],rejecting:["reject"],unfinished:["finish"]}[result.status];
    actions.forEach(function(action){
      var button=h("button","",action==="finish"?"Finish verified commit":result.status==="rejecting"?"Confirm rejection":result.status==="approved"?"Finish approved commit":action==="approve"?"Approve verified commit":"Reject verified commit");
      button.type="button";
      button.onclick=function(){
        clearEl(verifyPanel);
        verifyPanel.textContent="Checking decision…";
        void readVerification(state.target,workspaceId,++verificationEpoch,{decision:action,binding:result.binding});
      };
      verifyPanel.append(button);
    });
  }
  async function readVerification(target,id,tick,decision,poll){
    if(!target||!id||tick!==verificationEpoch||state.target!==target||id!==workspaceId)return;
    try{
      var value=await apiCall("taskVerify",{},{selection:target.selection,taskId:id,...(poll?{watch:true}:decision)});
      if(tick!==verificationEpoch||state.target!==target||id!==workspaceId)return;
      if(poll?value.status==="checking":decision||value.status!=="held"||value.reason==="review")drawVerification(value);
    }catch(_){
      if(decision&&tick===verificationEpoch)drawVerification({status:"held"});
    }
    if(poll&&tick===verificationEpoch)setTimeout(function(){void readVerification(target,id,tick,null,true);},500);
  }
  function syncVerification(target){
    if(!verifyPanel||verificationId===workspaceId)return;
    verificationId=workspaceId;
    verificationEpoch++;
    drawVerification(null);
    if(workspaceId&&progressStatus.textContent)return readVerification(target,workspaceId,verificationEpoch);
  }
`;
