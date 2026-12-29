/** Reopening the selected project may inspect its checkpoints. Only Resume dispatches work. */
export const TASK_RECOVERY_UI = String.raw`
  var recoveryPanel,recoveryEpoch=0;
  function taskHold(reason){
    return ({
      delivery:"Delivery unconfirmed. Check the saved receipt and branch before retrying.",
      "checks-failed":"Candidate checks failed. The isolated changes are saved.",
      "runner-unavailable":"The isolated runner is unavailable. The changes are saved.",
      pending:"Waiting for approval.",rejected:"Approval rejected. Developer direction required.",
      verification:"Interrupted verification or retry. Review the saved checkpoint before continuing.",exhausted:"Repair budget exhausted.",settlement:"Budget reservation unresolved.",handoff:"Repair handed off. No action to replay.",
      permission:"Fresh permission or evidence required.",claimed:"Review or continuation already recorded."
    })[reason]||"Uncertain task state. Work preserved for inspection.";
  }
  async function findRepairs(target,epoch){
    clearEl(recoveryPanel);
    recoveryPanel.hidden=true;
    if(!target?.selection?.startsWith("local."))return;
    try{
      var list=await apiCall("recoverTask",{},{selection:target.selection});
      if(epoch!==recoveryEpoch||state.target!==target||workspaceId||workspaceRequest)return;
      if(!list.tasks)throw Error("Task discovery unavailable");
      if(!list.tasks.length&&!list.cursor)return;
      var select=h("select");
      select.setAttribute("aria-label","Saved repairs");
      select.appendChild(new Option("Choose a saved repair",""));
      var more=h("button","","Load more repairs"),cursor;
      more.type="button";
      function appendPage(page){
        page.tasks.forEach(function(id){select.appendChild(new Option("Repair "+id.slice(0,8),id));});
        cursor=page.cursor;
        more.hidden=!cursor;
      }
      appendPage(list);
      more.onclick=async function(){
        more.disabled=true;
        try{
          var page=await apiCall("recoverTask",{},{selection:target.selection,cursor:cursor});
          if(epoch!==recoveryEpoch||state.target!==target||workspaceRequest)return;
          appendPage(page);
        }catch(_){more.textContent="Retry loading more repairs";}
        finally{more.disabled=false;}
      };
      var label=h("span"),resume=h("button","","Resume saved repair");
      label.setAttribute("role","status");
      resume.type="button";resume.hidden=true;
      recoveryPanel.append(select,more,label,resume);
      recoveryPanel.hidden=false;
      var generation=0;
      select.onchange=async function(){
        var id=select.value,attempt=++generation;
        resume.hidden=true;
        workspaceId=null;
        progressStatus.textContent=workspaceStatus.textContent="";
        renderPreparation(target);
        label.textContent=id?"Checking saved work…":"";
        if(!id)return;
        try{
          var info=await apiCall("recoverTask",{},{selection:target.selection,taskId:id});
          if(epoch!==recoveryEpoch||state.target!==target||attempt!==generation||workspaceRequest)return;
          if(info.status==="retired"){label.textContent=retirementText(info);return;}
          if(info.status==='delivered'&&info.taskId===id){
            workspaceId=id;verificationId=id;verificationEpoch++;progressStatus.textContent='Delivered locally.';label.textContent='';
            verifyPanel.hidden=false;deliveryPanel(verifyPanel,info,null,en=>en,continueDelivery);
            renderPreparation(target);return;
          }
          if(info.status==="isolated"&&info.taskId===id){
            workspaceReceipt=info.receipt?{taskId:id,receipt:info.receipt}:null;
            workspaceId=id;renderPreparation(target);
            label.textContent="Isolated workspace ready.";return;
          }
          if(info.taskId===id){
            workspaceId=id;
            progressStatus.textContent="Checkpoint "+info.sequence+".";
            // Initial verification takes the same task lock as Resume.
            await renderPreparation(target);
            if(epoch!==recoveryEpoch||state.target!==target||attempt!==generation||workspaceRequest||workspaceId!==id)return;
          }
          label.textContent=(info.status==="recovered"?"Recovered · Next step: "+info.next:taskHold(info.reason))+
            (info.diverged?" Developer checkout changed. Task baseline preserved.":"");
          if(info.status!=="recovered"||workspaceId!==id)return;
          resume.hidden=false;
          resume.onclick=async function(){
            var active=state;
            if(epoch!==recoveryEpoch||active.target!==target||workspaceId!==id||active.preparing)return;
            resume.hidden=true;select.disabled=true;active.preparing=true;
            label.textContent="Resuming saved work…";
            renderPreparation(target);
            var tick=++verificationEpoch;
            setTimeout(function(){void readVerification(target,id,tick,null,true);},500);
            try{
              var result=await apiCall("resumeTask",{},{selection:target.selection,taskId:id,revision:info.revision});
              if(epoch!==recoveryEpoch||active!==state||state.target!==target)return;
              drawVerification(result.verification);
              label.textContent=result.status==="saved"?"Progress saved · "+result.sequence+" checkpoints.":taskHold(result.reason);
            }catch(_){if(verificationEpoch===tick)drawVerification(null);label.textContent="Continuation uncertain. Reopen the project to check.";}
            finally{if(verificationEpoch===tick)verificationEpoch++;active.preparing=false;select.disabled=false;renderPreparation(state.target);}
          };
        }catch(_){if(attempt===generation)label.textContent=taskHold();}
      };
      if(!cursor&&list.tasks.length===1){select.selectedIndex=1;void select.onchange();}
    }catch(_){if(epoch===recoveryEpoch){recoveryPanel.hidden=false;recoveryPanel.textContent=taskHold();}}
  }
  if(addProject){
    routes.recoverTask={method:"POST",path:"/api/conversations/projects/recover"};
    routes.resumeTask={method:"POST",path:"/api/conversations/projects/resume"};
    recoveryPanel=h("div");
    recoveryPanel.id="local-task-recovery";
    recoveryPanel.hidden=true;
    progressStatus.after(recoveryPanel);
  }
`;
