/**
 * Conversational Coding Agent Studio UC-03 repair & UC-05 approval browser slice.
 * Handles inline repair lifecycle and direct `?experimentId=` entry via shared activity SSE
 * and authoritative owner reads without polling or client-side authority synthesis.
 */
export const CONVERSATION_REPAIR_SCRIPT = String.raw`(function(){
  var ID_RE=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,DIG_RE=/^sha256:[a-f0-9]{64}$/,seq=0;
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
  function consentErr(st,app,exp){
    if(st.streamBroken||st.repair.decisionSubmitting)return"Stream broken or pending";
    if(exp&&exp.status!=="waiting-approval")return"No pending approval";
    if(!app||typeof app!=="object")return"No approval loaded";
    var c=app.control,p=app.presentation,ins=app.inspection;
    if(!c||c.mode!=="waiting"||!Number.isSafeInteger(c.version)||c.version<0)return"Control not waiting";
    if(!p||typeof p.presentationDigest!=="string"||!DIG_RE.test(p.presentationDigest))return"Invalid digest";
    if(!Number.isSafeInteger(p.requestVersion)||p.requestVersion<1)return"Invalid request version";
    var cnt=p.page&&p.page.pageCount,el=p.elements;
    if(!Number.isSafeInteger(cnt)||cnt<1||(p.page&&p.page.truncated))return"Invalid page count";
    var tOk=el&&((Array.isArray(el.targets)&&el.targets.length&&el.targets.every(hasT))||hasT(el.targets));
    if(!el||!hasT(el.action)||!hasT(el.necessity)||!tOk||!hasT(el.consequences)||!hasT(el.verificationStatus))return"Missing summary elements";
    if(!ins||ins.presentationDigest!==p.presentationDigest||!Array.isArray(ins.pages)||ins.pages.length!==cnt||!ins.pages.every(hasT))return"Inspection missing or mismatched";
    return"";
  }
  async function loadCatalog(ctx){
    var r=ctx.state.repair;if(r.catalogLoaded)return;r.catalogLoaded=true;
    try{var cat=await ctx.apiCall("catalog",{});r.catalog=cat;r.hostMissing=false;[["targetRepo","repositoryIds","conv-repair-repo"],["checkSetId","checkSetIds","conv-repair-checkset"]].forEach(function(cfg){var a=cat&&cat[cfg[1]];if(!r[cfg[0]]&&Array.isArray(a)&&a.length){r[cfg[0]]=a[0];var el=ctx.byId(cfg[2]);if(el&&!el.value)el.value=a[0];}});ctx.renderAll();}
    catch(e){if(e&&(e.status===503||e.code==="UPSTREAM_UNCONFIGURED"||e.code==="REAL_REPAIR_HOST_REQUIRED")){r.hostMissing=true;ctx.renderAll();}}
  }
  async function reloadState(ctx,expId){
    var r=ctx.state.repair,id=expId||r.experimentId,exp=null;initMeta(r);if(!id)return;
    try{var er=await ctx.apiCall("repairStateRefresh",{id:id});exp=er&&er.experiment?er.experiment:er;if(exp&&typeof exp==="object"){r.experiment=exp;r.experimentId=exp.id||id;r.hostMissing=false;if(typeof exp.version==="number"&&exp.version>r.maxExpVer)r.maxExpVer=exp.version;}}
    catch(e){if(e&&e.code==="REAL_REPAIR_HOST_REQUIRED"){r.hostMissing=true;r.approval=null;ctx.state.error=errOf(e,"Host required");ctx.setStatus("Host Required");return void ctx.renderAll();}if(!e||e.status!==404)ctx.state.error=errOf(e,"Refresh failed");}
    if(!exp||exp.status==="waiting-approval"||(r.approval&&r.approval.control&&r.approval.control.mode==="waiting")){try{r.approval=await ctx.apiCall("repairApprovalRead",{id:id});}catch(e2){r.approval=null;if(!exp||exp.status==="waiting-approval")ctx.state.error=errOf(e2,"Approval unavailable");}}
    else if(r.approval&&r.approval.control&&r.approval.control.mode==="waiting")r.approval=null;
    ctx.state.streamBroken=false;ctx.setStatus(exp?exp.status:(r.approval&&r.approval.control?r.approval.control.mode:"Loaded"));ctx.renderAll();
  }
  function isSup(r,ev,aid){if(!ev||ev.kind!=="waiting"||ev.stage!=="approval_pending")return false;if(r.resolvedIds[aid]||(r.experiment&&r.experiment.status!=="waiting-approval")||(r.approval&&r.approval.control&&r.approval.control.mode!=="waiting"))return true;return Boolean(ev.details&&typeof ev.details.version==="number"&&ev.details.version<r.maxExpVer);}
  function hooks(ctx,aid){
    return{
      onEvent:function(ev){var r=ctx.state.repair;if(ev.details&&typeof ev.details.experimentId==="string"&&!r.experimentId)r.experimentId=ev.details.experimentId;if(isSup(r,ev,aid)){r.supersededAlert="Ignored replayed approval hold.";return;}ctx.setStatus(ev.kind==="progress"?"Running ("+ev.stage+")":ev.outcomeCode==="REJECTED"?"Rejected":ev.kind);},
      onTerminal:function(rec){var r=ctx.state.repair,last=rec.events&&rec.events.length?rec.events[rec.events.length-1]:null;ctx.state.pendingSubmit=false;r.decisionSubmitting=false;r.answerSubmitting=false;if(isSup(r,last,aid)){r.supersededAlert="Ignored replayed approval hold.";return void ctx.renderAll();}r.resolvedIds[aid]=true;if(last&&last.kind==="failed"&&last.summary)ctx.state.error=(last.outcomeCode?last.outcomeCode+": ":"")+last.summary;var id=(last&&last.details&&last.details.experimentId)||r.experimentId;if(id)void reloadState(ctx,id);else ctx.renderAll();},
      onFailure:function(){ctx.state.pendingSubmit=false;ctx.state.repair.decisionSubmitting=false;ctx.state.repair.answerSubmitting=false;}
    };
  }
  async function postAct(ctx,route,params,body,flag,relErr){
    var r=ctx.state.repair;r[flag]=true;r.supersededAlert=null;ctx.state.error=null;ctx.setStatus("Submitting...");ctx.renderAll();
    try{var res=await ctx.apiCall(route,params,body);if(r.pendingActivityId)r.resolvedIds[r.pendingActivityId]=true;r.pendingActivityId=res.activityId;r.activityIds.push(res.activityId);ctx.connectActivityStream(res.activityId,hooks(ctx,res.activityId));return true;}
    catch(e){r[flag]=false;ctx.state.error=errOf(e,"Refused");ctx.setStatus("Refused");if(relErr&&r.experimentId)await reloadState(ctx,r.experimentId);else ctx.renderAll();return false;}
  }
  function ensureFields(ctx){
    var box=ctx.byId("conv-slice-fields"),sb=ctx.byId("conv-submit-btn"),r=ctx.state.repair;if(sb)sb.disabled=Boolean(ctx.state.pendingSubmit);if(!box)return;box.classList.remove("hidden");if(box.getAttribute("data-repair-mounted")==="1")return;ctx.clearEl(box);box.setAttribute("data-repair-mounted","1");
    [["repo","Admitted repository","targetRepo","Repository ID"],["checkset","Check set ID","checkSetId","Check set ID"],["observed","Observed behavior","observedText","Observed (required)"],["expected","Expected behavior","expectedText","Expected (required)"],["check","Failing check command","failingCheck","Check command"],["acceptance","Acceptance criteria","acceptanceText","Acceptance (optional)"],["ref","Reference context only","referenceText","Ref URL/path"]].forEach(function(d){var i=mk("input","conv-input");i.id="conv-repair-"+d[0];i.type="text";i.placeholder=d[3];i.setAttribute("aria-label",d[1]);i.value=r[d[2]]||"";i.addEventListener("input",function(){r[d[2]]=i.value;});box.appendChild(i);});
  }
  function renderApproval(thread,ctx,exp){
    var r=ctx.state.repair,app=r.approval,h=ctx.h,card=h("div","conv-card approval");
    add(card,[add(h("div","conv-actions"),[h("strong",null,"UC-05 Approval & Control"),btn(ctx,null,"Reload owner state",false,function(){void reloadState(ctx,r.experimentId);})])]);
    if(r.supersededAlert){var sup=h("div","conv-card error");sup.setAttribute("role","alert");card.appendChild(add(sup,[h("p",null,r.supersededAlert)]));}
    var ctrl=app&&app.control;
    if(ctrl&&ctrl.mode==="rejected"){
      var fb=mk("textarea","conv-input");fb.placeholder="Revision instructions (optional)";fb.setAttribute("aria-label","Revision instructions");fb.value=r.reviseFeedback||"";fb.addEventListener("input",function(){r.reviseFeedback=fb.value;});
      var dr=h("div","conv-actions");
      [["resume","primary","Resume task"],["revise",null,"Revise task"]].forEach(function(c){dr.appendChild(btn(ctx,c[1],c[2],r.decisionSubmitting,function(){var ec=exp&&exp.control;if(!ec||!Number.isSafeInteger(ec.taskVersion)||ec.taskVersion<1||!Number.isSafeInteger(ec.controlVersion)||ec.controlVersion<0){ctx.state.error="Control versions unavailable; reload first.";return void ctx.renderAll();}var b={kind:c[0],expectedTaskVersion:ec.taskVersion,expectedControlVersion:ec.controlVersion,idempotencyKey:key("dir")};if(hasT(fb.value))b.feedback=fb.value.trim();void postAct(ctx,"repairContinueAsync",{id:r.experimentId},b,"decisionSubmitting",false);}));});
      return void thread.appendChild(add(card,[h("p","bad-text","Rejected — held until explicit direction."),fb,dr]));
    }
    var pres=app&&app.presentation;
    if(!pres||!ctrl||ctrl.mode!=="waiting"||(exp&&exp.status!=="waiting-approval"))return void thread.appendChild(add(card,[h("p","muted","No pending approval."+(ctrl&&ctrl.mode?" Control: "+ctrl.mode:"")),add(h("div","conv-actions"),[btn(ctx,"primary","Approve Action",true),btn(ctx,"danger","Reject",true)])]));
    var el=pres.elements||{},grid=h("div","conv-kv");
    [["Action",el.action],["Reason",el.necessity],["Targets",Array.isArray(el.targets)?el.targets.join(", "):el.targets],["Consequences",el.consequences],["Verification",el.verificationStatus],["Presentation Digest",pres.presentationDigest],["Request / Control Version",String(pres.requestVersion||"?")+" / "+String(ctrl.version)]].forEach(function(p){kv(grid,ctx,p[0],String(p[1]||"Missing"));});
    card.appendChild(grid);
    var ins=app.inspection;
    if(ins&&Array.isArray(ins.pages)&&ins.pages.length){var det=mk("details","conv-artifact");det.appendChild(h("summary","conv-artifact-head","Inspect exact action ("+ins.pages.length+" pages)"));ins.pages.forEach(function(pg,i){add(det,[h("div","conv-artifact-head","Page "+(i+1)+" of "+ins.pages.length),h("pre",null,String(pg))]);});card.appendChild(det);}
    else card.appendChild(h("p","bad-text","Inspection pages unavailable."));
    var err=consentErr(ctx.state,app,exp);if(err)card.appendChild(h("p","bad-text","Consent disabled: "+err));
    var acts=h("div","conv-actions");
    [["Approve Action","primary","approve"],["Reject","danger","reject"]].forEach(function(c){acts.appendChild(btn(ctx,c[1],c[0],Boolean(err),function(){if(!consentErr(ctx.state,r.approval,r.experiment))void postAct(ctx,"repairDecisionAsync",{id:r.experimentId},{presentationDigest:pres.presentationDigest,expectedVersion:pres.requestVersion,decision:c[2],idempotencyKey:key("dec")},"decisionSubmitting",true);}));});
    thread.appendChild(add(card,[acts]));
  }
  sliceHandlers.repair={
    initFromQuery:function(ctx){initMeta(ctx.state.repair);var qId=qExpId();if(qId){ctx.state.repair.experimentId=qId;void reloadState(ctx,qId);}void loadCatalog(ctx);},
    render:function(thread,ctx){
      initMeta(ctx.state.repair);ensureFields(ctx);void loadCatalog(ctx);
      var r=ctx.state.repair,exp=r.experiment,h=ctx.h;
      if(r.hostMissing){var hc=h("div","conv-card error");hc.setAttribute("role","alert");thread.appendChild(add(hc,[h("strong",null,"REAL_REPAIR_HOST_REQUIRED"),h("p",null,"Start Studio with --host or --target.")]));}
      if(r.submittedBug||r.experimentId){var b=r.submittedBug;thread.appendChild(b?add(h("div","conv-bubble"),[h("strong",null,"Target: "+b.repositoryId+" ("+b.checkSetId+")"),h("p",null,b.goal),h("p","muted","Observed: "+b.observedBehavior+" | Expected: "+b.expectedBehavior),b.reproduction?h("p","mono","Check: "+b.reproduction):null]):add(h("div","conv-bubble"),[h("strong",null,"Experiment "+r.experimentId),h("p","muted","Direct UC-05 owner inspection")]));}
      else if(!r.hostMissing)thread.appendChild(add(h("div","conv-card"),[h("strong",null,"Fix bug & UC-05 Approval"),h("p","muted","Submit bug details to follow milestones and consent.")]));
      r.activityIds.forEach(function(aid){ctx.renderActivityDetails(thread,aid,aid===r.pendingActivityId);});
      if(exp){
        var st=stageState(exp),sc=h("div","conv-card"),grid=h("div","conv-kv");
        if(!r.activityIds.length&&st.ms.length){var md=mk("details","conv-activity");md.appendChild(h("summary",null,"Recorded milestones ("+st.ms.length+")"));st.ms.forEach(function(m){if(m)md.appendChild(h("div","conv-event",(m.kind||"event")+": "+(m.summary||m.outcome||"")));});thread.appendChild(md);}
        ST.forEach(function(l,i){kv(grid,ctx,(i+1)+". "+l,st.f[i]?"Failed":st.d[i]?"Done":(i===4&&st.vc)||(i===5&&st.rc)?"Cleared by new patch":"Pending");});
        var fMs=st.ms.filter(function(m){return m&&(m.outcome==="failure"||(m.kind==="investigation_completed"&&/fail/i.test(m.summary||"")));}),pMs=st.ms.filter(function(m){return m&&m.kind==="plan_proposed";});
        thread.appendChild(add(sc,[h("strong",null,"Repair Pipeline ("+(exp.status||"active")+")"),grid,h("p",fMs.length?"bad-text":"muted","Failing check: "+(fMs.length?fMs[fMs.length-1].summary:"No failing check observed.")),h("p",null,"Proposed plan: "+(pMs.length?pMs[pMs.length-1].summary:((r.approval&&r.approval.presentation&&r.approval.presentation.elements&&r.approval.presentation.elements.action)||"None proposed.")))]));
        var rep=exp.workflowReport,diff=(rep&&rep.diff)||exp.diff;
        if(st.d[3]||(diff&&(diff.patch||(Array.isArray(diff.changedFiles)&&diff.changedFiles.length)))){var fl=diff&&Array.isArray(diff.changedFiles)&&diff.changedFiles.length?diff.changedFiles.join(", "):"Patch diff";thread.appendChild(add(h("div","conv-card"),[h("strong",null,"Applied Patch"),diff&&(diff.patch||(Array.isArray(diff.changedFiles)&&diff.changedFiles.length))?add(h("div","conv-artifact"),[h("div","conv-artifact-head",fl),h("pre",null,String(diff.patch||"Changed: "+fl))]):h("p","muted","Patch applied.")]));}
        thread.appendChild(add(h("div","conv-card"),[h("strong",null,"Current Checks & Review"),h("p",st.f[4]?"bad-text":st.d[4]?"ok-text":"muted","Checks: "+(st.vc?"Cleared by newer patch":st.f[4]?"Verification failed":st.d[4]?"Verification passed":"Pending")),h("p",st.f[5]?"bad-text":st.d[5]?"ok-text":"muted","Review: "+(st.rc?"Cleared by newer patch":st.f[5]?"Review failed":st.d[5]?"Review completed":"Withheld / unavailable")),rep&&Array.isArray(rep.limitations)&&rep.limitations.length?h("p","muted","Withheld: "+rep.limitations.join("; ")):null]));
        if(exp.status==="waiting-info"){var q=(exp.workflowClarification&&exp.workflowClarification.questions&&exp.workflowClarification.questions[0])?{questionId:exp.workflowClarification.questionId,questionDigest:exp.workflowClarification.questionDigest,text:exp.workflowClarification.questions[0].text}:(exp.submission&&exp.submission.questions&&exp.submission.questions[0])||null;if(q){var qi=mk("input","conv-input");qi.placeholder="Type answer...";qi.setAttribute("aria-label","Clarification answer");qi.value=r.clarificationDraft||"";qi.addEventListener("input",function(){r.clarificationDraft=qi.value;});thread.appendChild(add(h("div","conv-card approval"),[h("strong",null,"Clarification Needed"),h("p",null,q.text),qi,btn(ctx,"primary",r.answerSubmitting?"Submitting...":"Submit Answer",r.answerSubmitting,function(){if(hasT(qi.value)&&!r.answerSubmitting){r.clarificationDraft="";void postAct(ctx,"repairAnswerAsync",{id:r.experimentId},{questionId:q.questionId,questionDigest:q.questionDigest,experimentVersion:exp.version||1,answers:[qi.value.trim()],idempotencyKey:key("ans")},"answerSubmitting",false);}})]));}}
      }
      if(r.experimentId&&(r.approval||(exp&&exp.status==="waiting-approval")||r.supersededAlert))renderApproval(thread,ctx,exp);
      if(exp&&(exp.workflowReport||["completed","failed","incomplete","implemented-unverified"].indexOf(exp.status)!==-1)){var rp=exp.workflowReport||{};thread.appendChild(add(h("div","conv-card"),[h("strong",null,"Final Outcome: "+exp.status),Array.isArray(rp.failureReasons)&&rp.failureReasons.length?h("p","bad-text","Failures: "+rp.failureReasons.join("; ")):null,rp.safeNextAction?h("p","muted","Next: "+rp.safeNextAction):null]));}
    },
    submit:async function(ctx){
      if(ctx.state.pendingSubmit)return;initMeta(ctx.state.repair);
      var r=ctx.state.repair,byId=ctx.byId,pEl=byId("conv-prompt-input"),oEl=byId("conv-repair-observed"),eEl=byId("conv-repair-expected");
      var val=function(el,fb){return((el&&el.value)||fb||"").trim();},goal=val(pEl,""),obs=val(oEl,r.observedText),ex=val(eEl,r.expectedText);
      var bad=[[!goal,pEl,"Describe bug goal."],[!obs,oEl,"Provide observed behavior."],[!ex,eEl,"Provide expected behavior."]].find(function(x){return x[0];});
      if(bad){ctx.state.error=bad[2];if(bad[1]&&bad[1].focus)bad[1].focus();return void ctx.renderAll();}
      var repo=val(byId("conv-repair-repo"),r.targetRepo||(r.catalog&&r.catalog.repositoryIds&&r.catalog.repositoryIds[0])||"default-repo"),cs=val(byId("conv-repair-checkset"),r.checkSetId||(r.catalog&&r.catalog.checkSetIds&&r.catalog.checkSetIds[0])||"checks-1");
      var repro=val(byId("conv-repair-check"),r.failingCheck),acc=val(byId("conv-repair-acceptance"),r.acceptanceText),ref=val(byId("conv-repair-ref"),r.referenceText);
      var bug={goal:goal,observedBehavior:obs,expectedBehavior:ex,reproduction:repro,acceptanceCriteria:acc?acc.split(/[;\r\n]+/).map(function(s){return s.trim();}).filter(Boolean):[]};
      if(ref)bug.constraints=["User reference (context only): "+ref];
      ctx.state.pendingSubmit=true;r.experimentId=null;r.experiment=null;r.approval=null;r.maxExpVer=0;
      r.submittedBug={repositoryId:repo,checkSetId:cs,goal:goal,observedBehavior:obs,expectedBehavior:ex,reproduction:repro};
      var payload={source:{kind:"bug",repositoryId:repo,checkSetId:cs,bugInput:bug},idempotencyKey:key("start")};
      if(r.catalog&&r.catalog.profileId)payload.profileId=r.catalog.profileId;
      var ok=await postAct(ctx,"repairStartAsync",{},payload,"startSubmitting",false);r.startSubmitting=false;
      if(ok){if(pEl)pEl.value="";}else{ctx.state.pendingSubmit=false;ctx.renderAll();}
    }
  };
})();`;
