/** Shared chat and question evidence helpers, embedded in Studio. All model and source text stays inert. */
export const RAG_CHAT = String.raw`
  function ragButton(label, text, fn, cls) {
    var button=h("button",cls,text);
    button.type="button";
    button.title=label;
    button.setAttribute("aria-label",label);
    button.addEventListener("click",fn);
    return button;
  }

  function ragCopy(label, text) {
    return ragButton(label,"⧉",async function(){
      try {
        await navigator.clipboard.writeText(text);
        this.textContent="✓";
      } catch {
        this.textContent="Unable to copy";
      }
    });
  }

  function dismissSource(restore) {
    var panel=byId("rag-panel");
    if(!panel)return;
    panel.hidden=true;
    clearEl(panel);
    document.body.classList.remove("rag-reading");
    if(restore && panel.trigger?.isConnected !== false)panel.trigger?.focus();
    panel.trigger=null;
  }

  function openSourcePanel(trigger,items,index,select) {
    var panel=byId("rag-panel");
    if(!panel)return null;
    clearEl(panel);
    panel.hidden=false;
    panel.trigger=trigger;
    document.body.classList.add("rag-reading");
    var top=h("div","rag-bar","Source references");
    var close=ragButton("Close source","×",function(){dismissSource(true);});
    top.appendChild(close);
    panel.appendChild(top);
    var tabs=h("div","rag-tabs");
    items.forEach(function(item,i){
      var tab=ragButton(item.label,(i+1)+" · "+item.text,function(){select(i);});
      tab.setAttribute("aria-pressed",String(index===i));
      tabs.appendChild(tab);
    });
    panel.appendChild(tabs);
    panel.scrollTop=0;
    close.focus();
    return panel;
  }

  function showSource(result, index, trigger) {
    var cit=result.citations[index];
    if(!cit)return;
    var tabs=result.citations.map(function(item){
      return {label:item.path+":"+item.startLine+"-"+item.endLine,text:"Line "+item.startLine+"–"+item.endLine};
    });
    var panel=openSourcePanel(trigger,tabs,index,function(i){showSource(result,i,trigger);});
    if(!panel)return;
    var title=h("div","rag-bar",cit.path);
    if(cit.excerpt)title.appendChild(ragCopy("Copy code",cit.excerpt));
    panel.appendChild(title);
    if(cit.symbol)panel.appendChild(h("code",null,cit.symbol));
    if(cit.excerpt){
      var pre=h("pre");pre.tabIndex=0;
      var lines=cit.excerpt.split("\n");
      var indent=Math.min(...lines.filter(function(l){return l.trim();}).map(function(l){return l.search(/\S/u);}));
      lines.forEach(function(line,i){
        var row=h("span","rag-line");
        row.appendChild(h("i",null,cit.startLine+i));
        line.slice(indent).split(/("[^"]*"|'[^']*')/gu).forEach(function(part,k){
          row.appendChild(h(k%2?"mark":"span",null,part));
        });
        pre.appendChild(row);
      });
      panel.appendChild(pre);
    }else panel.appendChild(h("p","muted","The citation location is available. No preview is available for this excerpt."));
    result.claims.forEach(function(cl){
      if(cl.sources?.includes(index))panel.appendChild(h("p",null,cl.text));
    });
  }

  function renderRagClaim(card,cl,result){
    var p=h("p","rag-claim");
    if(cl.kind==="inference")p.appendChild(h("strong",null,"Reasoning · "));
    var parts=cl.text.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\b[A-Za-z]\w*_\w+\b)/gu);
    parts.forEach(function(part,i){
      if(!part)return;
      var bold=part.startsWith("**"), quoted=part.charCodeAt(0)===96;
      p.appendChild(h(i%2 ? bold?"strong":"code":"span",null,i%2&&bold?part.slice(2,-2):i%2&&quoted?part.slice(1,-1):part));
    });
    var links=h("span","rag-links");
    (cl.sources||[]).forEach(function(i){
      if(result.citations[i])links.appendChild(ragButton("Citation "+(i+1),i+1,function(){showSource(result,i,this);},"rag-ref"));
    });
    // A structured list in the answer can be read as a table without inventing parameter meanings.
    var rows=Array.from(cl.text.matchAll(/([A-Za-z_]\w*)\s+\((?:([^(),]{1,60}) )?(?:từ|from)\s+([^()]+(?:\(\))?)\)/gu));
    if(rows.length<2||cl.kind==="inference"){
      p.appendChild(links);
      card.appendChild(p);
      return;
    }
    var raw=h("details","rag-original");
    raw.appendChild(h("summary",null,"View full explanation"));
    raw.appendChild(p);
    var table=h("table");
    var heading=h("tr");
    var meanings = rows.every(function(r){return r[2];});
    (meanings?["Parameter","Description","Data source"]:["Parameter","Data source"]).forEach(function(t){heading.appendChild(h("th",null,t));});
    table.appendChild(heading);
    rows.forEach(function(r){
      var row=h("tr");
      (meanings?[r[1],r[2]||"—",r[3]]:[r[1],r[3]]).forEach(function(t){var cell=h("td");cell.appendChild(h("code",null,t));row.appendChild(cell);});
      table.appendChild(row);
    });
    card.appendChild(table);
    heading.lastChild.appendChild(links);
    card.appendChild(raw);
  }

  function ragActions(card,result,turn){
    var bar=h("div","rag-tools"), refs=(result.kind==="insufficient-evidence"&&!result.citations?.length)?[]:(result.citations||[]);
    if(refs.length){
      bar.appendChild(ragButton("Open source",refs.length+" citations ›",function(){showSource(result,0,this);},"rag-sources"));
    }
    if(result.answer)bar.appendChild(ragCopy("Copy answer",result.answer));
    ["Helpful","Not helpful"].forEach(function(label,i){
      var btn=ragButton(label+" (this tab only)",i?"↓":"↑",function(){
        turn.rating=turn.rating===label?null:label;
        bar.querySelectorAll("[data-vote]").forEach(function(el){el.setAttribute("aria-pressed",String(el.dataset.vote===turn.rating));});
      });
      btn.setAttribute("data-vote",label);
      btn.setAttribute("aria-pressed",String(turn.rating===label));
      bar.appendChild(btn);
    });
    card.appendChild(bar);
    var progress=card.querySelector?.(".rag-progress");
    if(progress)bar.appendChild(progress);
    var list=card;
    if(refs.length>1){
      list=h("details","rag-files");
      list.appendChild(h("summary",null,"Source locations"));
      card.appendChild(list);
    }
    refs.forEach(function(cit,i){
      var det=h("details","conv-artifact rag-location");
      var sum=h("summary","conv-artifact-head mono",cit.path+":"+cit.startLine+"-"+cit.endLine);
      sum.addEventListener("click",function(ev){
        ev.preventDefault();
        showSource(result,i,sum);
      });
      det.appendChild(sum);
      det.appendChild(h("pre",null,Array.from((cit.excerpt||"Preview unavailable").split("\n"),function(line,n){return (cit.startLine+n)+"  "+line;}).join("\n")));
      list.appendChild(det);
    });
  }

  function bindRagKeys(){
    byId("conv-prompt-input")?.addEventListener("keydown",function(e){
      if(state.workflow==="questions"&&e.key==="Enter"&&!e.shiftKey&&!e.isComposing&&!auto?.checked){
        e.preventDefault();
        if(!byId("conv-submit-btn").disabled)this.form.requestSubmit();
      }
    });
    document.addEventListener?.("keydown",function(e){
      if(e.key==="Escape"&&!byId("rag-panel")?.hidden)dismissSource(true);
    });
  }

  function repairHistory(history,fresh){
    var r=state.repair, workflow=state.workflow, inspecting=workflow==="approval"||r.inspectOnly;
    var title=inspecting?"Inspect approval":"Fix bug";
    var list=inspecting?(state.inspections ||= []):(state.repairs ||= []);
    var current=state.workflow==="repair"?r.experimentId:null;
    var target=inspecting?null:picker?r.selectionAtSend||state.target?.selection:r.submittedBug?.repositoryId||r.targetRepo;
    function locked(){
      return r.admitting||r.busy||r.intake||r.blocked&&!r.experimentId||state.streamBroken;
    }
    byId("rag-title").textContent=title;
    if(current&&r.experiment?.id===current&&!list.some(item=>item.id===current)){
      list.unshift({id:current,target:target,label:r.submittedBug?.goal||title+" - "+current});
      if(list.length>20)list.pop();
    }
    function select(id,button){
      if(state.repair!==r||state.workflow!==workflow||!button.isConnected||button.disabled||locked())return;
      if(inspecting){
        if(r.inspectOnly)switchWorkflow("approval");
        byId("experiment").value=id||"";
        if(id)approvalForm.requestSubmit();
        else byId("experiment").focus();
      }else selectRepair(id);
    }
    fresh.disabled=Boolean(locked());
    fresh.onclick=function(){select(null,fresh);};
    if(!inspecting)list=list.filter(item=>item.id===current||item.target===(picker?state.target?.selection:r.targetRepo));
    if(list.length)history.appendChild(h("div","conv-label",title));
    list.forEach(function(item){
      var button=ragButton(item.label,item.label,function(){select(item.id,button);},"rag-recent");
      button.disabled=Boolean(locked()||current===item.id);
      button.setAttribute("aria-current",String(current===item.id));
      history.appendChild(button);
    });
  }

  function syncRagShell(){
    var history=byId("rag-history"),q=state.questions;
    if(!history||!document.body?.classList)return;
    var active=state.workflow==="questions";
    var repair=state.workflow==="repair"||state.workflow==="approval";
    document.body.classList.toggle("rag-chat",!isTask(state.workflow));
    document.body.classList.toggle("repair-chat",repair);
    dismissSource(false);
    clearEl(history);
    var input=byId("conv-prompt-input"),fresh=byId("rag-new");
    if(repair)return repairHistory(history,fresh);
    if(state.workflow==="triage")return sliceHandlers.triage.history(ctx,history,fresh);
    if(!active){
      byId("rag-title").textContent="";
      byId("rag-repo").textContent="";
      fresh.onclick=null;
      return;
    }
    var title=q.turns[0]?.question||"";
    var repo=q.project||state.target?.name||byId("rag-project").textContent;
    if(q.sessionId&&!q.project)q.project=q.autoTarget||repo;
    byId("rag-title").textContent=title;
    byId("rag-repo").textContent=q.project||repo;
    var busy=state.pendingSubmit||state.streamBroken||q.admitting||q.pendingActivityId||q.autoKey||q.routing;
    var recent=state.recent||(state.recent=[]);
    if(q.turns.length&&!recent.includes(q)){
      recent.unshift(q);
      if(recent.length>20)recent.pop();
    }
    function selectChat(next){
      if(state.pendingSubmit||state.streamBroken||state.questions!==q||busy||state.workflow!=="questions")return;
      q.draft=input.value;
      if(!q.turns.length)state.unsent=q.draft;
      state.questions=next;
      input.value=next.draft||"";
      state.error=null;
      next.scroll=true;
      setStatus(next.statusLabel||"Ready");
      renderAll();
      input.focus();
    }
    q.statusLabel=state.statusLabel;
    fresh.disabled=Boolean(busy||!q.turns.length||q.expired);
    fresh.onclick=function(){
      var next=initialState("questions").questions;
      next.draft=state.unsent||"";
      state.unsent="";
      selectChat(next);
    };
    if(recent.length)history.appendChild(h("div","conv-label","In this tab"));
    recent.forEach(function(chat){
      var text=chat.turns[0]?.question;
      if(!text)return;
      var button=ragButton(text,text,function(){selectChat(chat);},"rag-recent");
      button.disabled=Boolean(busy||chat===q);
      button.setAttribute("aria-current",String(q===chat));
      history.appendChild(button);
    });
  }
`;
