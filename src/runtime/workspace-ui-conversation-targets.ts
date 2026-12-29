import { START_UI } from './task-start-ui.ts';
import { TASK_HISTORY_UI } from './task-history-ui.ts';
import { TASK_RETIRE_UI } from './task-retire-ui.ts';
import { TASK_VERIFY_UI } from './task-verify-ui.ts';
import { TASK_RECOVERY_UI } from './task-recovery-ui.ts';
export const CONVERSATION_TARGETS = String.raw`
  var discover=byId("discover-checks"),report=byId("project-checks-report"),checkTarget;
  routes.projectChecks={method:"POST",path:"/api/conversations/projects/checks"};
  if(discover)discover.onclick=async function(){
    var target=state.target;
    discover.disabled=true;
    report.textContent="Looking for supported checks…";
    try{
      var result=await apiCall("projectChecks",{},{selection:target.selection});
      if(target!==state.target)return;
      report.textContent=result.status==="missing"?"No supported check found. For pytest, add a [pytest] section to pytest.ini.":
        result.status==="conflict"?"Equally ranked checks. A choice is needed only for repair.":"Preferred check: "+result.candidates[0].id;
      result.candidates.forEach(function(item){
        report.appendChild(h("div","",item.id+" (unvalidated) · "+item.sources.join(", ")));
      });
    }catch(_){
      if(target===state.target)report.textContent="Checks unavailable. Select the project again and retry.";
    }finally{
      discover.disabled=false;
    }
  };
  if(typeof SAFE_CLIENT_MESSAGES_VI!=="undefined"){
    SAFE_CLIENT_MESSAGES_VI["Question refused. Choose an eligible project and try again."]="Current source or question service unavailable. Try again.";
    SAFE_CLIENT_MESSAGES_VI["Choose a readable Python Git checkout with a commit."]="Choose a readable Python Git checkout with a commit.";
    SAFE_CLIENT_MESSAGES_VI["Project selection expired. Choose a project again."]="Project selection expired. Choose a project again.";
  }
  var picker=byId("python-target");
  if(byId("add-project")){
    var unavailable="Project unavailable. Select it again or use Add local project to locate the checkout.";
    if(typeof SAFE_OWNER_MESSAGES_VI!=="undefined")SAFE_OWNER_MESSAGES_VI.TARGET_UNAVAILABLE=unavailable;
    if(typeof SAFE_CLIENT_MESSAGES_VI!=="undefined")SAFE_CLIENT_MESSAGES_VI[unavailable]=unavailable;
  }
  routes.targets={method:"GET",path:"/api/conversations/targets"};
  var expiryTimer,addProject=byId("add-project"),knownTargets=[],loading=0;
  routes.projects={method:"POST",path:"/api/conversations/projects"};
  if(addProject)addProject.onclick=async function(){
    var active=state;
    active.picking=true;active.error=null;renderAll();
    try{
      var picked=await apiCall("projects",{},{});
      if(picked&&active===state)await loadTargets(picked);
    }catch(_){
      active.error="Choose a readable Python Git checkout with a commit.";
    }finally{
      active.picking=false;
      if(active===state)renderAll();
    }
  };
  async function loadTargets(picked){
    clearTimeout(expiryTimer);
    if(!picker)return;
    var active=state;
    var request=++loading;
    state.target=null;
    picker.disabled=true;
    clearEl(picker);
    picker.appendChild(new Option("Choose a project",""));
    renderTargets();
    if(!memToken)return;
    try{
      var rows=picked?knownTargets.filter(function(r){return !r.selection.startsWith("local.");}).concat(picked.projects):await apiCall("targets",{});
      if(request!==loading)return;
      knownTargets=rows;
      if(active!==state)return;
      ["Local","Demo"].forEach(function(group){
        var opt=h("optgroup");
        opt.label=group==="Local"?"Local projects":"Demo projects";
        rows.forEach(function(row){
          if(row.group===group)opt.appendChild(new Option(row.name,row.selection));
        });
        if(opt.children.length)picker.appendChild(opt);
      });
      if(picked){
        cancelAuto();
        if(state.workflow==="repair")sliceHandlers.repair.cancelDescription(ctx);
        state.target=picked.projects[picked.index];
        picker.value=state.target.selection;
      }
      picker.disabled=!rows.length;
      if(rows.length)expiryTimer=setTimeout(function(){
        if(active!==state)return;
        state.error="Project selection expired. Choose a project again.";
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
      state.error="Unable to load projects. Check operator access.";
    }
    renderAll();
  }

  function renderTargets(){
    if(!picker)return;
    var wf=state.workflow, target=state.target;
    renderPreparation(target);
    var active=wf==="questions"&&state.questions.sessionId&&!state.questions.expired;
    var hidden=(wf!=="questions"&&wf!=="repair")||Boolean(active);
    byId("target-controls").classList.toggle("hidden",hidden);
    if(discover){
      discover.hidden=!target?.selection?.startsWith("local.");
      if(checkTarget!==target)report.textContent="";
      checkTarget=target;
    }
    picker.required=!hidden;
    picker.disabled=hidden||picker.options.length<2||state.pendingSubmit||state.picking;
    if(addProject)addProject.disabled=!memToken||state.pendingSubmit||state.picking;
    if(state.picking)byId("conv-submit-btn").disabled=true;
    byId("target-workflows").textContent=target?"Supports: "+[target.questions&&"Ask codebase",target.repair&&"Fix bug"].filter(Boolean).join(", "):
      !memToken?"Apply an operator token to load projects.":picker.options.length<2?addProject?"Add a Python Git checkout.":"No prepared projects are available.":"Choose a project.";
    if(!hidden&&(!target||!(wf==="questions"&&auto?.checked?target.questions||target.repair:target[wf])))byId("conv-submit-btn").disabled=true;
  }
  var prepareButton, preparation, preparationTarget,readinessButton;
  var startWorkspace,refreshWorkspace,workspaceNote,workspaceStatus,workspaceId,workspaceRequest;
  var runTask,progressStatus,retryTask,workspaceReceipt,sourceChooser;
  ${TASK_VERIFY_UI}
  ${TASK_HISTORY_UI}
  ${START_UI}
  async function runAdmittedTask(){
    var active=state,target=state.target,id=workspaceId;
    if(!id||!target||active.preparing)return;
    var instruction=target.instructionRequired?byId("conv-prompt-input").value:null;
    if(instruction!==null&&(!instruction.trim()||new TextEncoder().encode(instruction).length>4096)){
      retryTask=id;
      progressStatus.textContent="Describe the repair in the conversation box (up to 4096 bytes).";
      return;
    }
    active.preparing=true;
    renderPreparation(target);
    retryTask=null;
    progressStatus.textContent="Running repair with automatic checkpoints…";
    var tick=++verificationEpoch;
    setTimeout(function(){void readVerification(target,id,tick,null,true);},500);
    try{
      var request={selection:target.selection,taskId:id};
      if(instruction!==null){
        if(workspaceReceipt?.taskId!==id)throw Error("Missing task receipt");
        request.instruction=instruction;
        request.receipt=workspaceReceipt.receipt;
      }
      var result=await apiCall("taskProgress",{},request);
      if(active!==state||target!==state.target||id!==workspaceId)return;
      if(result.status==="denied")retryTask=id;
      drawVerification(result.verification);
      if(result.verification?.retirement?.status==="retired")return;
      progressStatus.textContent=result.verification?"Progress saved · "+result.sequence+" checkpoints.":result.status==="saved"?"Progress saved · "+result.sequence+" checkpoints. Verification is separate.":
        result.reason==="prerequisite"&&target.localDelivery?"The reported bug did not reproduce. Start a new isolated repair to choose a different source.":
        result.reason==="prerequisite"?"The reported bug did not reproduce. Review the baseline and approve a new scope before changing prerequisites.":
        result.reason==="checks-failed"?"Candidate checks failed. The isolated changes are saved.":
        result.reason==="runner-unavailable"?"The isolated runner is unavailable. Verification is incomplete.":
        result.reason==="instruction-changed"?"Restore the approved instruction or start a new repair for this request.":
        result.status==="denied"?"Repair unavailable. Connect a permitted isolated runner.":"Repair paused. Check saved progress before continuing.";
    }catch(_){
      if(active===state&&target===state.target&&id===workspaceId&&verificationEpoch===tick){
        drawVerification(null);
        progressStatus.textContent="Progress unknown. Check task recovery before continuing.";
      }
    }finally{
      if(verificationEpoch===tick)verificationEpoch++;
      active.preparing=false;
      renderPreparation(state.target);
    }
  }
  async function inspectWorkspace(refresh,routed){
    var active=state,target=state.target;
    if(!target||active.preparing)return;
    active.preparing=true;
    if(!refresh&&recoveryPanel){recoveryEpoch++;recoveryPanel.hidden=true;}
    if(routed)workspaceRequest=routed.key;
    if(!refresh&&!workspaceRequest)workspaceRequest=crypto.randomUUID();
    var key=refresh?{taskId:workspaceId}:{requestId:workspaceRequest};
    renderPreparation(target);
    workspaceStatus.textContent=refresh?"Checking for changes…":"Creating a private repair workspace…";
    try{
      if(!refresh&&target.localDelivery&&target.instructionRequired&&!byId("conv-prompt-input").value.trim()){
        workspaceStatus.textContent="Describe your repair before selecting a source.";
        workspaceRequest=null;
        return;
      }
      if(!refresh&&target.localDelivery)sourceChooser=new AbortController();
      var result=!refresh&&target.localDelivery?
        await startChoices(workspaceStatus,byId("conv-prompt-input"),fields=>apiCall("workspace",{},{selection:target.selection,...fields}),()=>state===active&&state.target===target,en=>en,workspaceRequest,routed?.preview??"unspecified",sourceChooser.signal):
        await apiCall("workspace",{},{selection:target.selection,...key});
      if(active!==state||target!==state.target||(refresh&&workspaceId!==key.taskId))return;
      if(result.status==="isolated"){
        if(workspaceId!==result.taskId)progressStatus.textContent="";
        workspaceId=result.taskId;
        workspaceReceipt=result.receipt?{taskId:workspaceId,receipt:result.receipt}:null;
        workspaceRequest=null;
        workspaceStatus.textContent="Isolated workspace ready · "+result.changedFiles+" agent changes."+
          (result.diverged?" Checkout changed. The task baseline is unchanged.":"");
        if(result.branch)workspaceStatus.append(" Integration branch · "+result.branch);
      }else if(result.status==="cancelled"){
        workspaceRequest=null;
        if(routed)void apiCall("auto",{},{action:"cancel",idempotencyKey:routed.key}).catch(()=>{});
        workspaceStatus.textContent="Setup cancelled.";
      }else if(result.status==="shallow"){
        showHistoryOffer(active,target,result.history);
      }else if(result.status==="changed"||result.status==="denied"){
        workspaceRequest=null;
        workspaceStatus.textContent=result.status==="changed"?"Files changed during setup. Pause edits and retry.":"Workspace creation is disabled by the host.";
      }else workspaceStatus.textContent="Workspace paused. Check project files and Git configuration before retrying.";
    }catch(_){
      if(active===state&&target===state.target&&(!refresh||workspaceId===key.taskId))workspaceStatus.textContent="Workspace status unknown. Retry to check the same request.";
    }finally{
      active.preparing=false;
      renderPreparation(state.target);
    }
  }
  function renderPreparation(target){
    if(!prepareButton)return;
    var local=Boolean(target?.selection?.startsWith("local."));
    prepareButton.hidden=!local;
readinessButton.hidden=!local;
    if(target!==preparationTarget){
      sourceChooser?.abort();
      sourceChooser=null;
      preparationTarget=target;
      workspaceId=workspaceRequest=workspaceReceipt=null;
      workspaceStatus.textContent=progressStatus.textContent="";
      if(recoveryPanel)void findRepairs(target,++recoveryEpoch);
      preparation.textContent="";
    }
    var verification=syncVerification(target);syncDiscard();
    startWorkspace.hidden=workspaceNote.hidden=!local;
    runTask.hidden=!local||!workspaceId||!!progressStatus.textContent&&retryTask!==workspaceId;
    refreshWorkspace.hidden=!local||!workspaceId;
    runTask.disabled=startWorkspace.disabled=refreshWorkspace.disabled=readinessButton.disabled=prepareButton.disabled=!local||state.preparing||state.pendingSubmit||state.picking;
    return verification;
  }
  if(addProject){
    routes.prepare={method:"POST",path:"/api/conversations/projects/prepare"};
    prepareButton=h("button");
    prepareButton.type="button";
    prepareButton.hidden=true;
    prepareButton.textContent="Prepare repair";
    preparation=h("span");
    preparation.setAttribute("role","status");
    routes.readiness={method:"POST",path:"/api/conversations/projects/readiness"};
readinessButton=h("button","","Check repair readiness");
readinessButton.type="button";
readinessButton.hidden=true;
    routes.workspace={method:"POST",path:"/api/conversations/projects/task"};
    startWorkspace=h("button","","Start isolated repair");
    refreshWorkspace=h("button","","Refresh workspace");
    startWorkspace.type=refreshWorkspace.type="button";
    workspaceNote=h("small","","Task objects are visible in local Git and can remain after cleanup. A mirror push can publish task refs.");
    workspaceStatus=h("span");
    workspaceStatus.setAttribute("role","status");
    startWorkspace.hidden=refreshWorkspace.hidden=workspaceNote.hidden=true;
    startWorkspace.onclick=function(){void inspectWorkspace(false);};
    refreshWorkspace.onclick=function(){void inspectWorkspace(true);};
    routes.taskProgress={method:"POST",path:"/api/conversations/projects/progress"};
    runTask=h("button","","Run admitted repair");
    runTask.type="button";
    runTask.hidden=true;
    runTask.onclick=function(){void runAdmittedTask();};
    progressStatus=h("span");
    progressStatus.setAttribute("role","status");
    addProject.after(prepareButton,readinessButton,preparation,startWorkspace,refreshWorkspace,workspaceNote,workspaceStatus,runTask,progressStatus);
readinessButton.onclick=function(){void checkBaseline(crypto.randomUUID());};
var captureMessages={
  expired:"This private input expired. Start a new preparation or check.",
  busy:"All capture slots are busy. Wait for an active request to finish and retry.",
  capacity:"Studio reached its request limit. Ask the operator to reconcile pending runs and restart Studio."
};
async function checkBaseline(requestId,choice){
 var active=state,target=state.target;
 if(!target||active.preparing)return;
 active.preparing=true;
 renderPreparation(target);
 preparation.textContent="Checking the captured input in isolation…";
 var messages={
  unconfigured:"The isolated runner is not configured. Ask the operator to connect one.",
  docker:"Docker unavailable. Ask the operator to restore isolated checks.",
  input:"A required input is missing. Provide a safe substitute without credentials.",
  missing:"No supported check found. Configure a supported test suite.",
  conflict:"Choose one check for this captured input.",
  empty:"No tests collected. Check test discovery.",
  startup:"Check failed to start. Check the isolated test setup.",
  timeout:"Check timed out. Ask the operator to review the run.",
  denied:"Check not authorized.",
  held:"Preparation paused. Check project files and runner access.",
  changed:"Files changed during preparation. Pause edits and retry.",
  unknown:"Dispatch uncertain. Ask the operator to reconcile the run before retrying."
 };
 try{
  var result=await apiCall("readiness",{},{selection:target.selection,requestId:requestId,choice:choice});
  if(active!==state||target!==state.target)return;
  preparation.textContent=captureMessages[result.status]||messages[result.status]||messages.unknown;
  if(result.status==="passed"||result.status==="assertions-failed"){
   preparation.textContent=result.recipe+(result.status==="passed"?" passed":" ran with failing assertions")+" ("+result.collected+" tests). Runnable for this captured input only. No fix attempted.";
  }
  if(result.status==="conflict")result.choices.forEach(function(id){
   var use=h("button","","Use "+id);
   use.type="button";
   use.onclick=function(){void checkBaseline(requestId,id);};
   preparation.appendChild(use);
  });
 }catch(_){
  if(active===state&&target===state.target)preparation.textContent=messages.unknown;
 }finally{
  active.preparing=false;
  renderPreparation(state.target);
 }
}
    prepareButton.onclick=async function(){
      var active=state,target=state.target;
      if(!target||active.preparing)return;
      active.preparing=true;
      renderPreparation(target);
      preparation.textContent="Preparing private input…";
      var message="Preparation paused. Resolve conflicts or provide safe, readable project files and retry.";
      try{
        var result=await apiCall("prepare",{},{selection:target.selection,requestId:crypto.randomUUID()});
        if(captureMessages[result.status])message=captureMessages[result.status];
        if(result.status==="prepared")message="Private input prepared. No checks have run.";
        if(result.status==="changed")message="Files changed during preparation. Pause edits and retry.";
      }catch(_){
        message="Preparation paused. Select the project again and retry.";
      }finally{
        active.preparing=false;
        if(active===state&&state.target===target)preparation.textContent=message;
        renderPreparation(state.target);
      }
    };
  }
${TASK_RECOVERY_UI}
${TASK_RETIRE_UI}
`;
