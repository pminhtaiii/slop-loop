/** Require a separate confirmation for the exact revision inspected by the operator. */
export const TASK_RETIRE_UI = String.raw`
 var discardButton,discardCancel,discardRevision,discardTask;
 function retirementText(info){
   if(info.outcome==="discarded")return "Repair discarded. Original checkout preserved.";
   return "Repair delivered Â· "+info.reference+" Â· "+info.passed+" passed Â· "+info.failed+" failed Â· "+info.commit.slice(0,12)+info.unrelated.map(function(test){return " · Unrelated baseline failure · "+test+" · left unchanged.";}).join("");
 }
 function syncDiscard(){
   if(!discardButton)return;
   if(discardTask!==workspaceId){
     discardTask=workspaceId;discardRevision=null;
   }
   discardButton.textContent=discardRevision?"Confirm discard":"Discard repair";
   discardButton.disabled=state.preparing||state.pendingSubmit||state.picking;
   discardButton.hidden=!workspaceId;
   discardCancel.hidden=!discardRevision;
 }
 function showRetired(info){
   if(!info||info.status!=="retired"||info.taskId!==workspaceId)return;
   workspaceId=null;workspaceRequest=null;discardRevision=null;
   recoveryEpoch++;recoveryPanel.hidden=true;
   workspaceStatus.textContent=retirementText(info);
   progressStatus.textContent="";
   renderPreparation(state.target);
 }
 if(addProject){
   routes.retireTask={method:"POST",path:"/api/conversations/projects/retire"};
   discardButton=h("button","","Discard repair");
   discardCancel=h("button","","Cancel discard");
   discardButton.type=discardCancel.type="button";
   discardButton.hidden=discardCancel.hidden=true;
   progressStatus.after(discardButton,discardCancel);
   discardCancel.onclick=function(){discardRevision=null;syncDiscard();workspaceStatus.textContent="Repair kept.";};
   discardButton.onclick=async function(){
     var active=state,target=state.target,id=workspaceId,revision=discardRevision;
     if(!id||!target||active.preparing)return;
     active.preparing=true;discardRevision=null;renderPreparation(target);
     try{
       var result=await apiCall("retireTask",{},{selection:target.selection,taskId:id,...(revision?{discard:revision}:{})});
       if(active!==state||target!==state.target||workspaceId!==id)return;
       if(result.status==="retired")showRetired(result);
       else if(result.status==="active"&&result.revision){
         discardRevision=result.revision;
         workspaceStatus.textContent="Remove this repair workspace and its private Git refs? This cannot be undone.";
       }else workspaceStatus.textContent="Cleanup paused. Reopen the project to check saved work.";
     }catch(_){
       if(active===state&&target===state.target&&workspaceId===id)workspaceStatus.textContent="Cleanup uncertain. Reopen the project to check.";
     }finally{active.preparing=false;renderPreparation(state.target);}
   };
 }
`;
