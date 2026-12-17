import { CONVERSATION_INTAKE } from './workspace-ui-conversation-intake.ts';
import { REPAIR_ACTIONS } from './workspace-ui-repair-actions.ts';
/**
 * Conversational Coding Agent Studio UC-03 repair & UC-05 approval browser slice.
 * Handles inline repair lifecycle and direct `?experimentId=` entry via shared activity SSE
 * and authoritative owner reads without polling or client-side authority synthesis.
 */
export const CONVERSATION_REPAIR_SCRIPT = String.raw`(function(){
  var ID_RE=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,seq=0;
  var ST=["Investigate","Plan","Approve","Patch","Verify","Review","Deliver"];
  var KN=["investigation_completed","plan_proposed","plan_approved","patch_applied","verification_completed","review_completed","task_completed"];
  var key=function(p){return p+"-"+Date.now()+"-"+(++seq);};
  var hasT=function(v){return typeof v==="string"&&v.trim().length>0;};
  var errOf=function(e,fb){return(e&&e.code?e.code+": ":"")+((e&&e.message)||fb);};
  var add=function(p,ks){ks.forEach(function(k){if(k)p.appendChild(k);});return p;};
  var mk=function(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=String(x);return e;};
  var btn=function(c,cls,lbl,dis,fn){var b=c.h("button",cls,lbl);b.type="button";b.disabled=Boolean(dis);if(fn)b.addEventListener("click",fn);return b;};
  var kv=function(g,c,l,v){g.appendChild(add(c.h("div","conv-kv-cell"),[c.h("div","conv-kv-label",l),c.h("div","mono",v)]));};
  function initMeta(r){if(!Array.isArray(r.activityIds))r.activityIds=[];if(!r.resolvedIds||typeof r.resolvedIds!=="object")r.resolvedIds={};if(typeof r.maxExpVer!=="number")r.maxExpVer=0;["checkSetId","acceptanceText","referenceText","reviseFeedback"].forEach(function(k){if(typeof r[k]!=="string")r[k]="";});}
  function qExpId(){var s=typeof window!=="undefined"&&window.location&&typeof window.location.search==="string"?window.location.search:"";if(!s)return"";var raw=typeof URLSearchParams==="function"?(new URLSearchParams(s).get("experimentId")||""):((/[?&]experimentId=([^&#]+)/.exec(s)||[])[1]||"");return ID_RE.test(raw)?raw:"";}
  function stageState(exp){
    var ms=exp&&Array.isArray(exp.milestones)?exp.milestones:[],d=[false,false,false,false,false,false,false],f=[false,false,false,false,false,false,false],vc=false,rc=false;
    ms.forEach(function(m){if(!m||typeof m!=="object")return;var i=KN.indexOf(m.kind);if(i===-1)return;if(m.kind==="patch_applied"){if(d[4]||f[4])vc=true;if(d[5]||f[5])rc=true;}d[i]=m.outcome==="success"||(m.kind==="plan_proposed"&&m.outcome==="info");f[i]=m.outcome==="failure";if(m.kind==="verification_completed")vc=false;if(m.kind==="review_completed")rc=false;for(var n=i+1;n<d.length;n++){d[n]=false;f[n]=false;}});
    return{ms:ms,d:d,f:f,vc:vc,rc:rc};
  }
  async function loadCatalog(ctx){
    var r=ctx.state.repair;if(picker||!memToken||r.catalogLoaded)return;r.catalogLoaded=true;
    try{var cat=await ctx.apiCall("catalog",{});if(ctx.state.workflow!=="repair"){r.catalogLoaded=false;return;}r.catalog=cat;r.hostMissing=false;[["targetRepo","repositoryIds","conv-repair-repo"],["checkSetId","checkSetIds","conv-repair-checkset"]].forEach(function(cfg){var a=cat&&cat[cfg[1]];if(!r[cfg[0]]&&Array.isArray(a)&&a.length){r[cfg[0]]=a[0];var el=ctx.byId(cfg[2]);if(el&&!el.value)el.value=a[0];}});ctx.renderAll();}
    catch(e){if(ctx.state.workflow!=="repair"){r.catalogLoaded=false;return;}if(e&&(e.status===503||e.code==="UPSTREAM_UNCONFIGURED"||e.code==="REAL_REPAIR_HOST_REQUIRED")){r.hostMissing=true;ctx.renderAll();}}
  }
${REPAIR_ACTIONS}
${CONVERSATION_INTAKE}
  function ensureFields(ctx){
    var prompt=ctx.byId("conv-prompt-input");if(prompt){prompt.placeholder="Describe the bug to repair...";prompt.setAttribute("aria-label","Repair goal");}
    var box=ctx.byId("conv-slice-fields"),sb=ctx.byId("conv-submit-btn"),r=ctx.state.repair;if(sb)sb.disabled=Boolean(ctx.state.pendingSubmit||ctx.state.streamBroken||r.busy||intakePending(r));if(!box)return;box.classList.remove("hidden");if(ctx.byId("conv-repair-observed"))return;ctx.clearEl(box);box.setAttribute("data-repair-mounted","1");
    [["repo","Admitted repository","targetRepo","Repository ID"],["checkset","Check set ID","checkSetId","Check set ID"],["observed","Observed behavior","observedText","Observed (required)"],["expected","Expected behavior","expectedText","Expected (required)"],["check","Failing check command","failingCheck","Check command"],["acceptance","Acceptance criteria","acceptanceText","Acceptance (optional)"],["ref","Reference context only","referenceText","Ref URL/path"]].forEach(function(d){if(picker&&["repo","checkset","check"].includes(d[0]))return;var i=mk("input","conv-input");i.id="conv-repair-"+d[0];i.type="text";i.placeholder=d[3];i.setAttribute("aria-label",d[1]);i.value=r[d[2]]||"";i.addEventListener("input",function(){r[d[2]]=i.value;});box.appendChild(i);});
  }
  function renderApproval(thread,ctx,exp){
    var r=ctx.state.repair,app=r.approval,h=ctx.h,card=h("div","conv-card approval");
    add(card,[add(h("div","conv-actions"),[h("strong",null,"UC-05 Approval & Control"),btn(ctx,null,"Reload owner state",r.admitting||(r.busy&&!ctx.state.streamBroken),function(){void reloadState(ctx,r.experimentId);})])]);
    if(r.supersededAlert){var sup=h("div","conv-card error");sup.setAttribute("role","alert");card.appendChild(add(sup,[h("p",null,r.supersededAlert)]));}
    var ctrl=app&&app.control;
    if(ctrl&&exp&&exp.control&&
        (ctrl.mode==="rejected"||(ctrl.version===exp.control.controlVersion&&(exp.status==="waiting-approval"||(exp.status==="waiting-info"&&clarificationAnswered(exp)))&&(ctrl.mode==="runnable"||ctrl.mode==="approved")))){
      var fb=mk("textarea","conv-input");fb.placeholder="Revision instructions (optional)";fb.setAttribute("aria-label","Revision instructions");fb.value=r.reviseFeedback||"";fb.addEventListener("input",function(){r.reviseFeedback=fb.value;});
      var dr=h("div","conv-actions");
      (ctrl.mode==="rejected"?[["revise",null,"Revise task"]]:[["resume","primary","Resume task"]]).forEach(function(c){dr.appendChild(btn(ctx,c[1],c[2],r.decisionSubmitting||ctx.state.streamBroken,function(){var ec=exp&&exp.control;if(!ec||!Number.isSafeInteger(ec.taskVersion)||ec.taskVersion<1||!Number.isSafeInteger(ec.controlVersion)||ec.controlVersion<0){ctx.state.error="Control versions unavailable; reload first.";return void ctx.renderAll();}var b={kind:c[0],expectedTaskVersion:ec.taskVersion,expectedControlVersion:ec.controlVersion,idempotencyKey:key("dir")};if(r.decisionRef&&c[0]==="resume")b.decisionRef=r.decisionRef;if(hasT(fb.value))b.feedback=fb.value.trim();void postAct(ctx,"repairContinueAsync",{id:r.experimentId},b,"decisionSubmitting",false);}));});
      return void thread.appendChild(add(card,[ctrl.mode!=="rejected"?h("p","ok-text",(exp.status==="waiting-info"?"Answer recorded. Resume separately to continue.":"Approved. Resume separately to continue.")):h("p","bad-text","Rejected — held until explicit direction."),fb,dr]));
    }
    var pres=app&&app.presentation;
    if(!pres||!ctrl||ctrl.mode!=="waiting"||(exp&&exp.status!=="waiting-approval"))return void thread.appendChild(add(card,[h("p","muted",(!exp||(exp.status==="waiting-approval"&&(!ctrl||ctrl.mode==="waiting"))?"Approval details unavailable. Reload owner state.":"No pending approval.")+(ctrl&&ctrl.mode?" Control: "+ctrl.mode:"")),add(h("div","conv-actions"),[btn(ctx,"primary","Approve Action",true),btn(ctx,"danger","Reject",true)])]));
    var el=pres.elements||{},grid=h("div","conv-kv");
    [["Action",el.action],["Reason",el.necessity],["Targets",Array.isArray(el.targets)?el.targets.join(", "):el.targets],["Consequences",el.consequences],["Verification",el.verificationStatus],["Presentation Digest",pres.presentationDigest],["Request / Control Version",String(pres.requestVersion||"?")+" / "+String(ctrl.version)]].forEach(function(p){kv(grid,ctx,p[0],String(p[1]||"Missing"));});
    card.appendChild(grid);
    var ins=app.inspection;
    if(ins&&Array.isArray(ins.pages)&&ins.pages.length){var det=mk("details","conv-artifact");det.appendChild(h("summary","conv-artifact-head","Inspect exact action ("+ins.pages.length+" pages)"));ins.pages.forEach(function(pg,i){add(det,[h("div","conv-artifact-head","Page "+(i+1)+" of "+ins.pages.length),h("pre",null,String(pg))]);});card.appendChild(det);}
    else card.appendChild(h("p","bad-text","Inspection pages unavailable."));
    var err=consentErr(ctx.state,app,exp);if(err)card.appendChild(h("p","bad-text","Consent disabled: "+err));
    var acts=h("div","conv-actions");
    [["Approve Action","primary","approve"],["Reject","danger","reject"]].forEach(function(c){acts.appendChild(btn(ctx,c[1],c[0],Boolean(err),function(){if(ctx.state.workflow==="repair"&&r.approval===app&&r.experiment===exp&&!consentErr(ctx.state,app,exp))void postAct(ctx,"repairDecisionAsync",{id:r.experimentId},{presentationDigest:pres.presentationDigest,expectedVersion:pres.requestVersion,decision:c[2],idempotencyKey:key("dec")},"decisionSubmitting",true);}));});
    if(picker&&!err&&det){
      for(var action of acts.children)action.disabled=true;
      det.addEventListener("toggle",function(){if(det.open)for(var action of acts.children)action.disabled=false;});
    }
    thread.appendChild(add(card,[acts]));
  }
  sliceHandlers.repair={
    cancelDescription:cancelDescription,
    inspect:reloadState,
    initFromQuery:function(ctx){initMeta(ctx.state.repair);var qId=qExpId();if(!qId)recoverDescription(ctx);if(qId){ctx.state.repair.experimentId=qId;void reloadState(ctx,qId);}void loadCatalog(ctx);},
    render:function(thread,ctx){
      initMeta(ctx.state.repair);if(!ctx.state.repair.inspectOnly){ensureFields(ctx);void loadCatalog(ctx);}
      var r=ctx.state.repair,exp=r.experiment,h=ctx.h;
      intakeControls(ctx,thread);
      if(r.hostMissing){var hc=h("div","conv-card error");hc.setAttribute("role","alert");thread.appendChild(add(hc,[h("strong",null,"REAL_REPAIR_HOST_REQUIRED"),h("p",null,"Start Studio with --host or --target.")]));}
      if(r.submittedBug||r.experimentId){var b=r.submittedBug;thread.appendChild(b?add(h("div","conv-bubble"),[h("strong",null,"Target: "+b.repositoryId+(b.checkSetId?" ("+b.checkSetId+")":"")),h("p",null,b.goal),h("p","muted","Observed: "+b.observedBehavior+" | Expected: "+b.expectedBehavior),b.reproduction?h("p","mono","Check: "+b.reproduction):null]):add(h("div","conv-bubble"),[h("strong",null,"Experiment "+r.experimentId),h("p","muted","Direct UC-05 owner inspection")]));}
      else if(!r.hostMissing)thread.appendChild(add(h("div","conv-card"),[h("strong",null,"Fix bug & UC-05 Approval"),h("p","muted","Submit bug details to follow milestones and consent.")]));
      if(r.experimentId&&r.submittedBug){var link=h("a","muted","Reopen experiment "+r.experimentId);link.href="/conversation/repair?experimentId="+encodeURIComponent(r.experimentId);thread.appendChild(link);}
      r.activityIds.forEach(function(aid){ctx.renderActivityDetails(thread,aid,aid===r.pendingActivityId);});
      if(exp){
        var st=stageState(exp),sc=h("div","conv-card"),grid=h("div","conv-kv");
        if(st.ms.length){var md=mk("details","conv-activity");md.appendChild(h("summary",null,"Recorded milestones ("+st.ms.length+")"));st.ms.forEach(function(m){if(m)md.appendChild(h("div","conv-event",(m.kind||"event")+": "+(m.summary||m.outcome||"")));});thread.appendChild(md);}
        var stopped=st.ms.findLast(function(m){return m&&m.kind==="task_failed";});
        if(stopped&&stopped.summary&&exp.status==="incomplete")thread.appendChild(h("p","bad-text",stopped.summary));
        ST.forEach(function(l,i){kv(grid,ctx,(i+1)+". "+l,st.f[i]?"Failed":st.d[i]?"Done":(i===4&&st.vc)||(i===5&&st.rc)?"Cleared by new patch":(["completed","failed","incomplete","implemented-unverified"].includes(exp.status)?"Not recorded":"Pending"));});
        var check=st.f[4]&&st.ms.findLast(function(m){return m&&m.kind==="verification_completed";});
        var baseline=st.ms.findLast(function(m){return m&&m.kind==="investigation_completed";});
        var plan=st.ms.findLast(function(m){return m&&m.kind==="plan_proposed";});
        var failure=check?(check.summary||"Verification failed. Details unavailable."):baseline&&baseline.summary&&/fail/i.test(baseline.summary)&&!/^no failing check/i.test(baseline.summary)?baseline.summary:null;
        var proposal=plan?(plan.summary||"Details unavailable."):(r.approval?.presentation?.elements?.action||"None proposed.");
        thread.appendChild(add(sc,[h("strong",null,"Repair Pipeline ("+(exp.status||"active")+")"),grid,
          h("p",failure?"bad-text":"muted","Failing check: "+(failure||(baseline?"No failing check observed.":"No check result recorded."))),
          h("p",null,"Proposed plan: "+proposal)]));
        var rep=exp.workflowReport,diff=(rep&&rep.diff)||exp.diff;
        if(st.d[3]||(diff&&(diff.patch||(Array.isArray(diff.changedFiles)&&diff.changedFiles.length)))){var fl=diff&&Array.isArray(diff.changedFiles)&&diff.changedFiles.length?diff.changedFiles.join(", "):"Patch diff";thread.appendChild(add(h("div","conv-card"),[h("strong",null,"Applied Patch"),diff&&(diff.patch||(Array.isArray(diff.changedFiles)&&diff.changedFiles.length))?add(h("div","conv-artifact"),[h("div","conv-artifact-head",fl),h("pre",null,String(diff.patch||"Changed: "+fl))]):h("p","muted","Patch applied.")]));}
        thread.appendChild(add(h("div","conv-card"),[h("strong",null,"Current Checks & Review"),h("p",st.f[4]?"bad-text":st.d[4]?"ok-text":"muted","Checks: "+(st.vc?"Cleared by newer patch":st.f[4]?"Verification failed":st.d[4]?"Verification passed":exp.status==="completed"?"Not recorded":"Pending")),h("p",st.f[5]?"bad-text":st.d[5]?"ok-text":"muted","Review: "+(st.rc?"Cleared by newer patch":st.f[5]?"Review failed":st.d[5]?"Review completed":"Withheld / unavailable")),rep&&Array.isArray(rep.limitations)&&rep.limitations.length?h("p","muted","Withheld: "+rep.limitations.join("; ")):null]));
        if(exp.status==="waiting-info")renderClarification(thread,ctx,exp);
      }
      if(tasklessIntake(exp)){if(exp.status==="waiting-info")renderIntake(thread,ctx,exp);}
      else if(r.experimentId&&(!r.busy||ctx.state.streamBroken||exp))renderApproval(thread,ctx,exp);
      if(exp&&(exp.workflowReport||["completed","failed","incomplete","implemented-unverified"].indexOf(exp.status)!==-1)){var rp=exp.workflowReport||{};thread.appendChild(add(h("div","conv-card"),[h("strong",null,(["completed","failed","incomplete","implemented-unverified"].includes(exp.status)?"Final Outcome: ":"Current report: ")+exp.status),Array.isArray(rp.failureReasons)&&rp.failureReasons.length?h("p","bad-text","Failures: "+rp.failureReasons.join("; ")):null,rp.safeNextAction?h("p","muted","Next: "+rp.safeNextAction):null]));}
    },
    submit:async function(ctx){
      if(ctx.state.pendingSubmit||ctx.state.streamBroken||ctx.state.repair.busy||intakePending(ctx.state.repair))return;initMeta(ctx.state.repair);
      var r=ctx.state.repair,byId=ctx.byId,pEl=byId("conv-prompt-input"),oEl=byId("conv-repair-observed"),eEl=byId("conv-repair-expected");
      var val=function(el,fb){return(el?el.value:fb||"").trim();},goal=val(pEl,""),obs=val(oEl,r.observedText),ex=val(eEl,r.expectedText);
      if(picker){
        if(!ctx.state.target||repairActive(r)||r.intake&&r.intake.state!=="clarify")return;
        if(goal&&(r.intake||!obs&&!ex&&!val(byId("conv-repair-acceptance"))&&!val(byId("conv-repair-ref"))))return submitDescription(ctx,null,goal);
      }
      var bad=[[!goal,pEl,"Describe bug goal."],[!obs,oEl,"Provide observed behavior."],[!ex,eEl,"Provide expected behavior."]].find(function(x){return x[0];});
      if(bad){ctx.state.error=bad[2];if(bad[1]&&bad[1].focus)bad[1].focus();return void ctx.renderAll();}
      var repoEl=byId("conv-repair-repo"),checkEl=byId("conv-repair-checkset");
      var repo=val(repoEl),cs=val(checkEl),catalog=r.catalog;
      if(!picker){
      if(!catalog){
        ctx.state.error="Repository choices unavailable. Apply an operator token and check the repair host.";
        return void ctx.renderAll();
      }
      if(!repo||!Array.isArray(catalog.repositoryIds)||!catalog.repositoryIds.includes(repo)){
        ctx.state.error="Choose an admitted repository.";
        repoEl.focus();
        return void ctx.renderAll();
      }
      if(!cs||!Array.isArray(catalog.checkSetIds)||!catalog.checkSetIds.includes(cs)){
        ctx.state.error="Choose an admitted check set.";
        checkEl.focus();
        return void ctx.renderAll();
      }
      }
      var repro=val(byId("conv-repair-check"),r.failingCheck),acc=val(byId("conv-repair-acceptance"),r.acceptanceText),ref=val(byId("conv-repair-ref"),r.referenceText);
      var bug={goal:goal,observedBehavior:obs,expectedBehavior:ex,reproduction:repro,acceptanceCriteria:acc?acc.split(/[;\r\n]+/).map(function(s){return s.trim();}).filter(Boolean):[]};
      if(ref)bug.constraints=["User reference (context only): "+ref];
      ctx.state.pendingSubmit=true;
      var submittedBug={repositoryId:repo,checkSetId:cs,goal:goal,observedBehavior:obs,expectedBehavior:ex,reproduction:repro};
      var payload={source:{kind:"bug",repositoryId:repo,checkSetId:cs,bugInput:bug},idempotencyKey:key("start")};
      if(r.catalog&&r.catalog.profileId)payload.profileId=r.catalog.profileId;
      if(picker){
        delete bug.reproduction;
        submittedBug.repositoryId=ctx.state.target.name;
        payload={selection:ctx.state.target.selection,bugInput:bug,idempotencyKey:payload.idempotencyKey};
      }
      var ok=await postAct(ctx,"repairStartAsync",{},payload,"startSubmitting",false,submittedBug);r.startSubmitting=false;
      if(ok&&ctx.state.workflow==="repair"&&pEl&&pEl.value.trim()===goal)pEl.value="";
    }
  };
})();`;
