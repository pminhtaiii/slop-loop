/** Display only the repair owner's bounded milestones and report for this experiment. */
export const REPAIR_OUTCOME = String.raw`
  function repairStatusText(status){
    var labels={
      running:"Running","waiting-approval":"Waiting for approval","waiting-info":"Waiting for clarification",
      completed:"Completed",failed:"Failed",incomplete:"Incomplete","implemented-unverified":"Implemented, awaiting verification"
    };
    return Object.hasOwn(labels,status)?labels[status]:status;
  }
  function baselineLabel(ms){
    var item=ms.findLast(function(m){return m?.kind==="investigation_completed";});
    var summary=item?.summary||"";
    if(/^(no failing check observed|baseline (passed|succeeded))\b/i.test(summary))return "Baseline passed";
    if(/^(baseline (reproduced|failed|failure)|failing check observed|failed check)\b/i.test(summary))return "Baseline failed · "+summary;
    return "Baseline evidence unavailable";
  }
  function renderResult(thread,ctx,exp,st){
    var h=ctx.h,rep=exp.workflowReport||{},diff=rep.diff||exp.diff;
    if(ctx.state.repair.readUncertain&&exp.pilotEvidence) return void thread.appendChild(h("p","bad-text","Receipt unavailable. Reload owner state."));
    var terminal=["completed","failed","incomplete","implemented-unverified"].includes(exp.status);
    var result=h("div","conv-card repair-result");
    result.appendChild(h("strong",null,(terminal?"Result: ":"Repair progress: ")+repairStatusText(exp.status)));
    if(exp.pilotEvidence)result.appendChild(h("p",null,exp.pilotEvidence));
    result.appendChild(h("p",null,baselineLabel(st.ms)));
    var failure=st.f[4]&&st.ms.findLast(function(m){return m?.kind==="verification_completed";});
    if(failure)result.appendChild(h("p","bad-text","Failing check: "+(failure.summary||"Verification failed. Details unavailable.")));
    var stopped=st.ms.findLast(function(m){return m?.kind==="task_failed";});
    if(terminal&&exp.status!=="completed"&&stopped?.summary)result.appendChild(h("p","bad-text",stopped.summary));
    var plan=st.ms.findLast(function(m){return m?.kind==="plan_proposed";});
    if(exp.status!=="completed"&&plan)result.appendChild(h("p",null,"Proposed plan: "+(plan.summary||"Details unavailable.")));
    var files=Array.isArray(diff?.changedFiles)?diff.changedFiles.join(", "):"";
    if(files||diff?.patch){
      var detail=h("details","conv-artifact");
      detail.open=!terminal;
      detail.appendChild(h("summary",null,(st.d[3]?"Applied patch":"Proposed patch")+(files?" · "+files:"")));
      detail.appendChild(h("pre",null,diff.patch||"Diff unavailable"));
      result.appendChild(detail);
    }else{
      if(st.d[3])result.appendChild(h("p",null,"Patch applied."));
      result.appendChild(h("p","muted","Diff unavailable"));
    }
    result.appendChild(h("strong",null,"Current checks and review"));
    result.appendChild(h("p",st.f[4]?"bad-text":st.d[4]?"ok-text":"muted","Checks: "+(st.vc?"Cleared by newer patch":st.f[4]?"Verification failed":st.d[4]?"Verification passed":terminal?"Not recorded":"Pending")));
    result.appendChild(h("p",st.f[5]?"bad-text":st.d[5]?"ok-text":"muted","Review: "+(st.rc?"Cleared by newer patch":st.f[5]?"Review failed":st.d[5]?"Review completed":"Withheld or unavailable")));
    if(Array.isArray(rep.limitations)&&rep.limitations.length)result.appendChild(h("p","muted","Withheld: "+rep.limitations.join("; ")));
    if(rep.safeNextAction)result.appendChild(h("p","muted","Next step: "+rep.safeNextAction));
    thread.appendChild(result);
  }
`;
