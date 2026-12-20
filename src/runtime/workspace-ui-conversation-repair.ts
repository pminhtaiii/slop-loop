import { REPAIR_OUTCOME } from './workspace-ui-repair-outcome.ts';
import { CONVERSATION_INTAKE } from './workspace-ui-conversation-intake.ts';
import { REPAIR_ACTIONS } from './workspace-ui-repair-actions.ts';
import { REPAIR_FIELDS } from './workspace-ui-06-repair-fields.ts';
/**
 * Conversational Coding Agent Studio UC-03 repair & UC-05 approval browser slice.
 * Handles inline repair lifecycle and direct `?experimentId=` entry via shared activity SSE
 * and authoritative owner reads without polling or client-side authority synthesis.
 */
export const CONVERSATION_REPAIR_SCRIPT = String.raw`(function(){
  var ID_RE=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,seq=0;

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
    try{var cat=await ctx.apiCall("catalog",{});if(ctx.state.workflow!=="repair"||ctx.state.repair!==r){r.catalogLoaded=false;return;}r.catalog=cat;r.hostMissing=false;ctx.renderAll();}
    catch(e){if(ctx.state.workflow!=="repair"||ctx.state.repair!==r){r.catalogLoaded=false;return;}if(e&&(e.status===503||e.code==="UPSTREAM_UNCONFIGURED"||e.code==="REAL_REPAIR_HOST_REQUIRED")){r.hostMissing=true;ctx.renderAll();}}
  }
${REPAIR_ACTIONS}
${REPAIR_OUTCOME}
${CONVERSATION_INTAKE}
${REPAIR_FIELDS}
  var approvalMessages=new Map([
    ["Stream broken or pending","Đang gửi quyết định hoặc mất kết nối."],
    ["No pending approval","Không có yêu cầu chờ phê duyệt."],
    ["No approval loaded","Chưa tải được yêu cầu phê duyệt."],
    ["Control not waiting","Tác vụ hiện không chờ phê duyệt."],
    ["Control versions disagree. Reload owner state.","Phiên bản điều khiển không khớp. Hãy tải lại trạng thái."],
    ["Invalid digest","Mã kiểm tra nội dung không hợp lệ."],
    ["Invalid request version","Phiên bản yêu cầu không hợp lệ."],
    ["Invalid page count","Số trang đối chiếu không hợp lệ."],
    ["Missing summary elements","Thiếu nội dung cần thiết để phê duyệt."],
    ["Inspection missing or mismatched","Nội dung đối chiếu bị thiếu hoặc không khớp."]
  ]);
  function renderApproval(thread,ctx,exp){
    var r=ctx.state.repair,app=r.approval,h=ctx.h,card=h("div","conv-card approval");
    var header=add(h("div","conv-actions"),[h("strong",null,"Phê duyệt và điều khiển"),btn(ctx,null,"Tải lại trạng thái",r.admitting||(r.busy&&!ctx.state.streamBroken),function(){void reloadState(ctx,r.experimentId);})]);
    card.appendChild(header);
    if(r.supersededAlert){var sup=h("div","conv-card error");sup.setAttribute("role","alert");card.appendChild(add(sup,[h("p",null,r.supersededAlert)]));}
    var ctrl=app&&app.control;
    if(ctrl&&exp&&exp.control&&
        (ctrl.mode==="rejected"||(ctrl.version===exp.control.controlVersion&&(exp.status==="waiting-approval"||(exp.status==="waiting-info"&&clarificationAnswered(exp)))&&(ctrl.mode==="runnable"||ctrl.mode==="approved")))){
      var fb=mk("textarea","conv-input");fb.placeholder="Hướng dẫn điều chỉnh (không bắt buộc)";fb.setAttribute("aria-label","Hướng dẫn điều chỉnh");fb.value=r.reviseFeedback||"";fb.addEventListener("input",function(){r.reviseFeedback=fb.value;});
      var dr=h("div","conv-actions");
      (ctrl.mode==="rejected"?[["revise",null,"Điều chỉnh tác vụ"]]:[["resume","primary","Tiếp tục tác vụ"]]).forEach(function(c){dr.appendChild(btn(ctx,c[1],c[2],r.decisionSubmitting||ctx.state.streamBroken,function(){var ec=exp&&exp.control;if(!ec||!Number.isSafeInteger(ec.taskVersion)||ec.taskVersion<1||!Number.isSafeInteger(ec.controlVersion)||ec.controlVersion<0){ctx.state.error="Chưa có phiên bản điều khiển hợp lệ. Hãy tải lại trạng thái.";return void ctx.renderAll();}var b={kind:c[0],expectedTaskVersion:ec.taskVersion,expectedControlVersion:ec.controlVersion,idempotencyKey:key("dir")};if(r.decisionRef&&c[0]==="resume")b.decisionRef=r.decisionRef;if(hasT(fb.value))b.feedback=fb.value.trim();void postAct(ctx,"repairContinueAsync",{id:r.experimentId},b,"decisionSubmitting",false);}));});
      return void thread.appendChild(add(card,[ctrl.mode!=="rejected"?h("p","ok-text",(exp.status==="waiting-info"?"Đã ghi câu trả lời. Bấm Tiếp tục tác vụ để chạy tiếp.":"Đã chấp thuận. Bấm Tiếp tục tác vụ để chạy tiếp.")):h("p","bad-text","Đã từ chối. Tác vụ chờ chỉ dẫn."),fb,dr]));
    }
    var pres=app&&app.presentation;
    if(!pres||!ctrl||ctrl.mode!=="waiting"||(exp&&exp.status!=="waiting-approval"))return void thread.appendChild(add(card,[h("p","muted",(!exp||(exp.status==="waiting-approval"&&(!ctrl||ctrl.mode==="waiting"))?"Chưa có chi tiết phê duyệt. Hãy tải lại trạng thái.":"Không có yêu cầu chờ phê duyệt.")+(ctrl&&ctrl.mode?" Trạng thái điều khiển: "+ctrl.mode:"")),add(h("div","conv-actions"),[btn(ctx,"primary","Chấp thuận",true),btn(ctx,"danger","Từ chối",true)])]));
    var el=pres.elements||{},grid=h("div","conv-kv"),ins=app.inspection;
    var err=consentErr(ctx.state,app,exp),inline=!r.inspectOnly&&!err;
    var targets=Array.isArray(el.targets)?el.targets.join(", "):el.targets;
    var fields=[["Hành động",el.action],["Lý do",el.necessity],["Phạm vi",targets],["Hệ quả và rủi ro",el.consequences],["Xác minh",el.verificationStatus]];
    var metadata=[["Mã kiểm tra nội dung",pres.presentationDigest],["Phiên bản yêu cầu / điều khiển",String(pres.requestVersion||"?")+" / "+String(ctrl.version)]];
    var det;
    if(inline){
      card.removeChild(header);
      card.className="approval inline-approval";
      add(card,[h("strong",null,el.action),h("code",null,targets),h("p",null,el.consequences),h("p","muted",el.verificationStatus)]);
      det=mk("details","approval-review");
      var plan=Array.isArray(exp.milestones)&&exp.milestones.at(-1)?.kind==="plan_proposed";
      add(det,[h("summary",null,plan?"Xem kế hoạch":"Xem hành động chính xác ("+ins.pages.length+" trang)"),h("p",null,el.necessity)]);
      var tech=mk("details","approval-meta");
      add(tech,[h("summary",null,"Chi tiết kỹ thuật"),grid]);
      add(det,[tech,h("p","muted","Sau khi chấp thuận, bạn cần bấm Tiếp tục tác vụ để chạy tiếp.")]);
      card.appendChild(det);
      tech.appendChild(header);
    }else card.appendChild(grid);
    (inline?metadata:fields.concat(metadata)).forEach(function(p){kv(grid,ctx,p[0],String(p[1]||"Chưa có"));});
    if(ins&&Array.isArray(ins.pages)&&ins.pages.length){
      var pages=mk(inline?"div":"details","conv-artifact");
      if(!inline||plan)pages.appendChild(h(inline?"strong":"summary","conv-artifact-head","Xem hành động chính xác ("+ins.pages.length+" trang)"));
      ins.pages.forEach(function(pg,i){add(pages,[h("div","conv-artifact-head","Trang "+(i+1)+" / "+ins.pages.length),h("pre",null,String(pg))]);});
      if(inline)det.appendChild(pages);
      else {det=pages;card.appendChild(det);}
    }else card.appendChild(h("p","bad-text","Không có nội dung hành động để đối chiếu."));
    if(err)card.appendChild(h("p","bad-text","Chưa thể phê duyệt: "+(approvalMessages.get(err)||"Hãy tải lại trạng thái.")));
    var acts=h("div","conv-actions");
    [["Chấp thuận","primary","approve"],["Từ chối","danger","reject"]].forEach(function(c){acts.appendChild(btn(ctx,c[1],c[0],Boolean(err),function(){if(ctx.state.workflow==="repair"&&r.approval===app&&r.experiment===exp&&!consentErr(ctx.state,app,exp))void postAct(ctx,"repairDecisionAsync",{id:r.experimentId},{presentationDigest:pres.presentationDigest,expectedVersion:pres.requestVersion,decision:c[2],idempotencyKey:key("dec")},"decisionSubmitting",true);}));});
    if(picker&&!err&&det){
      for(var action of acts.children)action.disabled=true;
      det.addEventListener("toggle",function(){if(det.open)for(var action of acts.children)action.disabled=false;});
    }
    (inline?det:card).appendChild(acts);
    thread.appendChild(card);
  }
  sliceHandlers.repair={
    cancelDescription:function(ctx){
      cancelDescription(ctx);
      if(ctx.state.workflow==="repair")resetRepairFields(ctx);
    },
    inspect:reloadState,
    initFromQuery:function(ctx){initMeta(ctx.state.repair);var qId=qExpId();if(!qId)recoverDescription(ctx);if(qId){ctx.state.repair.experimentId=qId;void reloadState(ctx,qId);}void loadCatalog(ctx);},
    render:function(thread,ctx){
      initMeta(ctx.state.repair);if(!ctx.state.repair.inspectOnly){ensureFields(ctx);void loadCatalog(ctx);}
      var r=ctx.state.repair,exp=r.experiment,h=ctx.h;
      intakeControls(ctx,thread);
      if(r.hostMissing){var hc=h("div","conv-card error");hc.setAttribute("role","alert");thread.appendChild(add(hc,[h("strong",null,"REAL_REPAIR_HOST_REQUIRED"),h("p",null,"Khởi động Studio với --host hoặc --target.")]));}
      if(r.submittedBug||r.experimentId){var b=r.submittedBug;thread.appendChild(b?add(h("div","conv-bubble"),[h("strong",null,"Phạm vi sửa: "+b.repositoryId+(b.checkSetId?" ("+b.checkSetId+")":"")),h("p",null,b.goal),h("p","muted","Thực tế: "+b.observedBehavior+" | Mong đợi: "+b.expectedBehavior),b.reproduction?h("p","mono","Kiểm thử: "+b.reproduction):null]):add(h("div","conv-bubble"),[h("strong",null,"Lượt sửa "+r.experimentId),h("p","muted","Lượt sửa lỗi")]));}
      else if(!r.hostMissing){
        var repositories=r.catalog&&r.catalog.repositoryIds;
        var project=!picker&&Array.isArray(repositories)&&repositories.length===1?repositories[0]:null;
        thread.appendChild(add(h("div","conv-card rag-welcome"),[h("strong",null,"Sửa lỗi"),project?h("p","muted","Kho mã nguồn: "+project):null]));
      }
      if(r.experimentId&&r.submittedBug){var link=h("a","muted","Mở lại lượt sửa "+r.experimentId);link.href="/conversation/repair?experimentId="+encodeURIComponent(r.experimentId);thread.appendChild(link);}
      r.commentarySeen={};r.activityIds.forEach(function(aid){ctx.renderActivityDetails(thread,aid,aid===r.pendingActivityId);});
      if(r.readUncertain)thread.appendChild(h("p","bad-text","Chưa rõ kết quả. Tải lại trạng thái trước khi bắt đầu lượt sửa khác."));
      if(exp){
        var st=stageState(exp);
        var answer=h("div","conv-card rag-answer");
        answer.appendChild(h("div","rag-name","slop-loop"));
        renderResult(answer,ctx,exp,st);
        var tools=h("div","rag-tools");
        tools.appendChild(ragCopy("Sao chép mã lượt sửa",exp.id));
        answer.appendChild(tools);
        var fold=exp.status==="waiting-approval"&&!r.inspectOnly&&!consentErr(ctx.state,r.approval,exp)&&
          !exp.diff&&!exp.workflowReport?.diff&&!st.d[3]&&!st.f[3]&&!st.f[4]&&!st.f[5]&&!exp.workflowReport?.limitations?.length&&!exp.workflowReport?.safeNextAction;
        thread.appendChild(fold?add(mk("details","conv-activity"),[h("summary",null,"Tiến trình sửa lỗi"),answer]):answer);
        if(st.ms.length){var md=mk("details","conv-activity");md.appendChild(h("summary",null,"Các mốc đã ghi ("+st.ms.length+")"));st.ms.forEach(function(m){if(m)md.appendChild(h("div","conv-event",(m.kind||"event")+": "+(m.summary||m.outcome||"")));});thread.appendChild(md);}
        if(exp.status==="waiting-info")renderClarification(thread,ctx,exp);
      }
      if(tasklessIntake(exp)){if(exp.status==="waiting-info")renderIntake(thread,ctx,exp);}
      else if(r.experimentId&&(!r.busy||ctx.state.streamBroken||exp))renderApproval(thread,ctx,exp);

    },
    submit:async function(ctx){
      if(ctx.state.pendingSubmit||ctx.state.streamBroken||ctx.state.repair.busy||intakePending(ctx.state.repair))return;initMeta(ctx.state.repair);
      var r=ctx.state.repair,byId=ctx.byId,pEl=byId("conv-prompt-input"),oEl=byId("conv-repair-observed"),eEl=byId("conv-repair-expected");
      var val=function(el,fb){return(el?el.value:fb||"").trim();},goal=val(pEl,""),obs=val(oEl,r.observedText),ex=val(eEl,r.expectedText);
      if(picker){
        if(!ctx.state.target?.repair||repairActive(r)||r.intake&&r.intake.state!=="clarify")return;
        if(!goal){pEl.focus();return;}return submitDescription(ctx,null,goal);
      }
      if(goal&&!r.manualDetails&&(!obs||!ex)){
        r.manualDetails=true;ctx.state.error="";ctx.renderAll();var next=!obs?oEl:eEl;if(next)next.focus();return;
      }
      var bad=[[!goal,pEl,"Bạn muốn sửa lỗi gì?"],[!obs,oEl,"Đã xảy ra điều gì?"],[!ex,eEl,"Bạn mong đợi điều gì?"]].find(function(x){return x[0];});
      if(bad){ctx.state.error=bad[2];if(bad[1]&&bad[1].focus)bad[1].focus();return void ctx.renderAll();}
      var repoEl=byId("conv-repair-repo"),checkEl=byId("conv-repair-checkset");
      var repo=val(repoEl),cs=val(checkEl),catalog=r.catalog;
      if(!catalog){
        ctx.state.error="Chưa có danh mục sửa lỗi. Kiểm tra quyền vận hành và máy chủ sửa lỗi.";
        return void ctx.renderAll();
      }
      if(!repo||!Array.isArray(catalog.repositoryIds)||!catalog.repositoryIds.includes(repo)){
        r.manualDetails=true;ctx.state.error="Chọn kho mã nguồn trong danh mục.";
        repoEl.focus();
        return void ctx.renderAll();
      }
      if(!cs||!Array.isArray(catalog.checkSetIds)||!catalog.checkSetIds.includes(cs)){
        r.manualDetails=true;ctx.state.error="Chọn bộ kiểm thử trong danh mục.";
        checkEl.focus();
        return void ctx.renderAll();
      }
      var repro=val(byId("conv-repair-check"),r.failingCheck),acc=val(byId("conv-repair-acceptance"),r.acceptanceText),ref=val(byId("conv-repair-ref"),r.referenceText);
      var bug={goal:goal,observedBehavior:obs,expectedBehavior:ex,reproduction:repro,acceptanceCriteria:acc?acc.split(/[;\r\n]+/).map(function(s){return s.trim();}).filter(Boolean):[]};
      if(ref)bug.constraints=["User reference (context only): "+ref];
      ctx.state.pendingSubmit=true;
      var submittedBug={repositoryId:repo,checkSetId:cs,goal:goal,observedBehavior:obs,expectedBehavior:ex,reproduction:repro};
      var payload={source:{kind:"bug",repositoryId:repo,checkSetId:cs,bugInput:bug},idempotencyKey:key("start")};
      if(r.catalog&&r.catalog.profileId)payload.profileId=r.catalog.profileId;
      var ok=await postAct(ctx,"repairStartAsync",{},payload,"startSubmitting",false,submittedBug);r.startSubmitting=false;
      if(ok&&ctx.state.workflow==="repair"&&pEl&&pEl.value.trim()===goal)pEl.value="";
    }
  };
})();`;
