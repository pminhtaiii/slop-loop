export const CONVERSATION_TARGETS = String.raw`
  var picker=byId("python-target");
  routes.targets={method:"GET",path:"/api/conversations/targets"};
  var addLocal=byId("add-local-project"), picking=false;
  routes.addLocal={method:"POST",path:"/api/conversations/targets"};
  if(addLocal)addLocal.onclick=async function(){
    var active=state;
    picking=true;
    renderTargets();
    try{
      var chosen=await apiCall("addLocal",{},{});
      if(active===state&&chosen)await loadTargets(chosen.projectId);
    }catch(_){
      if(active===state)state.error="Choose an accessible Python Git project with a commit and try again.";
    }finally{
      picking=false;
      renderAll();
    }
  };
  var expiryTimer;
  var prepareButton, preparation, preparing=false, preparedTarget;
  if(addLocal){
    prepareButton=h("button");
    prepareButton.type="button";
    prepareButton.textContent="Prepare repair";
    preparation=h("span");
    preparation.setAttribute("role","status");
    byId("target-controls").append(prepareButton,preparation);
    prepareButton.onclick=async function(){
      var target=state.target;
      if(preparing||!target?.projectId)return;
      preparing=true;
      preparation.textContent="Preparing repair input…";
      renderTargets();
      try{
        var receipt=await apiCall("addLocal",{},{action:"prepare",selection:target.selection,key:crypto.randomUUID()});
        if(target===state.target)preparation.textContent=receipt.status==="prepared"?"Repair input prepared. No checks have run.":
          receipt.reason==="missing"?"Required input unavailable. Provide a safe substitute.":
          "Repair paused. Check for conflicts or changing files and try again.";
      }catch(_){
        if(target===state.target)preparation.textContent="Repair unavailable. Select the project again.";
      }finally{preparing=false;renderTargets();}
    };
  }
  async function loadTargets(projectId){
    clearTimeout(expiryTimer);
    if(!picker)return;
    var active=state;
    state.target=null;
    picker.disabled=true;
    clearEl(picker);
    picker.appendChild(new Option("Choose a project",""));
    renderTargets();
    if(!memToken)return;
    try{
      var rows=await apiCall("targets",{});
      if(active!==state)return;
      ["Local","Demo"].forEach(function(group){
        var opt=h("optgroup");
        opt.label=group==="Local"?"Local projects":"Demo projects";
        rows.forEach(function(row){
          if(row.group===group)opt.appendChild(new Option(row.name,row.selection));
        });
        if(opt.children.length)picker.appendChild(opt);
      });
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
      if(projectId){
        var project=rows.find(function(row){return row.projectId===projectId;});
        if(project){picker.value=project.selection;picker.onchange();}
      }
    }catch(_){
      if(active!==state)return;
      state.error="Unable to load projects. Check operator access.";
    }
    renderAll();
  }

  function renderTargets(){
    if(!picker)return;
    var wf=state.workflow, target=state.target;
    var active=wf==="questions"&&state.questions.sessionId&&!state.questions.expired;
    var hidden=(wf!=="questions"&&wf!=="repair")||Boolean(active);
    byId("target-controls").classList.toggle("hidden",hidden);
    picker.required=!hidden;
    if(prepareButton){
      if(preparedTarget!==target){preparedTarget=target;preparation.textContent="";}
      prepareButton.hidden=preparation.hidden=!target?.projectId;
      prepareButton.disabled=hidden||preparing||picking||!memToken||state.pendingSubmit;
    }
    if(addLocal)addLocal.disabled=hidden||picking||!memToken||state.pendingSubmit;
    picker.disabled=hidden||picker.options.length<2||state.pendingSubmit;
    byId("target-workflows").textContent=target?"Supports: "+[target.questions&&"Ask codebase",target.repair&&"Fix bug"].filter(Boolean).join(", "):
      !memToken?"Apply an operator token to load projects.":picker.options.length<2?"No prepared projects are available.":"Choose a project.";
    if(!hidden&&(!target||!(wf==="questions"&&auto?.checked?target.questions||target.repair:target[wf])))byId("conv-submit-btn").disabled=true;
  }
`;
