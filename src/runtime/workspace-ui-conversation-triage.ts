/** Browser slice hook for Prototype A. Only owner result reads enable clarification; activity never grants authority. */
export const CONVERSATION_TRIAGE_SCRIPT = String.raw`
  (function () {
    var admittedRepositoryId = '';
    function model(ctx) {
      if (!ctx.state.triage) ctx.state.triage = { repositoryId: admittedRepositoryId, title: '', draft: '', answer: '', questionId: '', entries: [], current: null, pending: null, attempt: null, blocked: false, fetching: false };
      return ctx.state.triage;
    }
    function isActive(ctx,t) { return ctx.state.workflow==='triage'&&ctx.state.triage===t; }
    function card(ctx, parent, title, lines) {
      var node = ctx.h('article', 'conv-card');
      node.style.overflowWrap = 'anywhere';
      node.appendChild(ctx.h('strong', null, title));
      (lines || []).forEach(function(line) { node.appendChild(ctx.h('p', null, line)); });
      parent.appendChild(node); return node;
    }
    function fields(ctx, t) {
      var host = ctx.byId('conv-slice-fields'); if (!host) return;
      host.classList.remove('hidden');
      var mode = t.current && t.current.status === 'needs-info' ? 'answer' : 'start';
      var assessmentKey = mode === 'answer' ? JSON.stringify([t.current.triageId,t.current.version,t.current.questions]) : '';
      var focusedId = document.activeElement && document.activeElement.id;
      var rebuild = t.assessmentKey !== assessmentKey || host.getAttribute('data-triage-mode') !== mode || !ctx.byId(mode === 'start' ? 'triage-title' : 'triage-question');
      if (rebuild) {
        ctx.clearEl(host); host.setAttribute('data-triage-mode',mode);t.assessmentKey=assessmentKey;
        if (mode === 'start') {
          [['triage-repository','Admitted repository ID','repositoryId'],['triage-title','Issue title','title']].forEach(function(spec) {
            var label=ctx.h('label', 'muted', spec[1]); var input=ctx.h('input','conv-input'); input.id=spec[0];input.value=t[spec[2]];input.required=true;
            if(spec[2]==='repositoryId'&&admittedRepositoryId)input.readOnly=true;
            input.addEventListener('input',function(){t[spec[2]]=input.value;}); label.appendChild(input);host.appendChild(label);
          });
        } else {
          var label=ctx.h('label','muted','Clarification question');var select=ctx.h('select','conv-input');select.id='triage-question';
          t.current.questions.forEach(function(q) { var option=ctx.h('option',null,q.text);option.value=q.id;select.appendChild(option); });
          if (!t.current.questions.some(function(q){return q.id===t.questionId;})) t.questionId=t.current.questions[0].id;
          select.value=t.questionId;select.addEventListener('change',function(){t.questionId=select.value;});label.appendChild(select);host.appendChild(label);
        }
      }
      var prompt=ctx.byId('conv-prompt-input');var button=ctx.byId('conv-submit-btn');
      if(prompt){prompt.setAttribute('aria-label',mode==='answer'?'Clarification answer':'Issue description');prompt.placeholder=mode==='answer'?'Answer the current question':'Describe the reported behavior';prompt.required=true;
        if(rebuild||prompt.getAttribute('data-triage-mode')!==mode){prompt.value=mode==='answer'?t.answer:t.draft;prompt.setAttribute('data-triage-mode',mode);}
        prompt.oninput=function(){if(mode==='answer')t.answer=prompt.value;else t.draft=prompt.value;};
        prompt.disabled=!!t.pending || t.fetching || t.blocked || !!(t.current && mode==='start');
      }
      if(button){button.textContent=mode==='answer'?'Send answer':'Assess issue';button.disabled=!!t.pending || t.fetching || t.blocked || !!(t.current && mode==='start');}
      Array.prototype.forEach.call(host.querySelectorAll('input,select'),function(input){input.disabled=!!t.pending||t.fetching||t.blocked||!!(t.current&&mode==='start');});
      if(!t.pending&&(rebuild||t.focusId)){var focused=ctx.byId(t.focusId||focusedId);if(focused&&!focused.disabled)focused.focus();t.focusId=null;}
    }
    function assessment(ctx, thread, result) {
      if(result.controlled) card(ctx,thread,'Controlled assessment',['Controlled owner data; this does not establish live model quality.']);
      if(result.status!=='assessed'&&result.status!=='needs-info'){card(ctx,thread,'Assessment unavailable',[result.message || 'Outcome unknown. Reload current task before acting. No automatic retry.']);return;}
      var summary=card(ctx,thread,result.status==='needs-info'?'Information needed':'Assessment recommendation',[
        'Classification: '+result.classification.value,'Severity: '+result.severity.value,'Recommended destination: '+result.destination.value,
        'Recommendation only. Choose any later workflow explicitly.'
      ]);
      result.destination.rationale.forEach(function(line){summary.appendChild(ctx.h('p',null,line));});
      card(ctx,thread,'Impact assessment',['Functionality: '+(result.severity.functionality.known?'':'Unknown - ')+result.severity.functionality.summary,'Affected users: '+(result.severity.affectedUsers.known?'':'Unknown - ')+result.severity.affectedUsers.summary,'Workaround: '+(result.severity.workaround.known?'':'Unknown - ')+result.severity.workaround.summary]);
      result.assertions.forEach(function(a){card(ctx,thread,a.basis,[a.text,a.evidenceIds.length?'Evidence: '+a.evidenceIds.join(', '):'No evidence supplied']);});
      if(result.uncertainties.length)card(ctx,thread,'Remaining uncertainty',result.uncertainties);
      result.questions.forEach(function(q){card(ctx,thread,'Clarification',[q.text,q.reason]);});
      result.citations.forEach(function(c){
        var source=card(ctx,thread,c.kind==='repository'?'Verified repository reference':'Reporter supplied evidence',[c.id]);
        if(c.repository){source.appendChild(ctx.h('p','mono',c.repository.path+':'+c.repository.startLine+'-'+c.repository.endLine));
          var details=ctx.h('details','conv-artifact');details.appendChild(ctx.h('summary','conv-artifact-head',c.preview?'Inspect excerpt':'Excerpt withheld'));
          if(c.preview)details.appendChild(ctx.h('pre',null,c.preview));else details.appendChild(ctx.h('p',null,'The owner withheld this excerpt. No content is inferred.'));
          source.appendChild(details);
        }
      });
    }
    async function finish(ctx,t,entry) {
      if(!isActive(ctx,t) || t.attempt!==entry || t.pending!==entry.activityId)return;
      // A terminal observed during inspection still needs its one authoritative result read.
      if(t.fetching){if(t.inspecting)t.deferredResult=entry;return;}
      t.fetching=true;
      try {
        var response=await ctx.apiCall('conversationTriageOperation',{id:entry.activityId});
        if(!isActive(ctx,t)||t.attempt!==entry||t.pending!==entry.activityId)return;
        if(response.state!=='completed'){t.blocked=true;ctx.state.error='Outcome is pending. Explicitly reload after inspecting activity.';return;}
        entry.result=response.result;
        if(response.result.triageId)t.current=response.result;
        t.blocked=response.result.status!=='assessed'&&response.result.status!=='needs-info';
        t.pending=null;t.attempt=null;ctx.state.pendingSubmit=false;ctx.setStatus(response.result.status==='needs-info'?'Needs information':response.result.status==='assessed'?'Assessed':'Outcome unknown');
        ctx.state.streamBroken=false;
        if(response.result.status==='needs-info')t.questionId='';
      } catch (_) {
        if(isActive(ctx,t)&&t.attempt===entry&&t.pending===entry.activityId){t.blocked=true;ctx.state.error='Current assessment could not be read. Reload before answering. No automatic retry.';}
      } finally {t.fetching=false;if(isActive(ctx,t))ctx.renderAll();}
    }
    function connect(ctx,t,entry) {
      ctx.connectActivityStream(entry.activityId,{
        onEvent:function(ev){if(!isActive(ctx,t)||t.attempt!==entry||t.pending!==entry.activityId)return;if(ev.workflow!=='triage'){t.blocked=true;ctx.state.streamBroken=true;ctx.state.error='Foreign activity rejected. Reload current task.';return;}if(ev.kind==='completed'||ev.kind==='waiting'||ev.kind==='failed')void finish(ctx,t,entry);},
        onFailure:function(){if(isActive(ctx,t)&&t.attempt===entry&&t.pending===entry.activityId)t.blocked=true;}
      });
    }
    async function selectIssue(ctx, item) {
      var state=ctx.state;
      state.triage=null;
      var t=model(ctx);
      state.error=null;
      state.streamBroken=state.pendingSubmit=false;
      ctx.clearEl(ctx.byId('conv-slice-fields'));
      ctx.setStatus('Ready');
      if(!item){
        ctx.renderAll();
        ctx.byId('triage-title').focus();
        return;
      }
      t.repositoryId=item.repositoryId;
      t.title=item.title;
      t.fetching=true;
      ctx.renderAll();
      try {
        var result=await ctx.apiCall('conversationTriageSession',{id:item.id});
        if(!isActive(ctx,t))return;
        t.current=result;
        t.entries.push({text:item.title,result:result});
        t.blocked=result.status!=='needs-info'&&result.status!=='assessed';
      } catch {
        if(isActive(ctx,t)){t.blocked=true;state.error='Current assessment unavailable. Reopen the issue to try again.';}
      } finally {
        t.fetching=false;
        if(isActive(ctx,t))ctx.renderAll();
      }
    }
    function history(ctx,host,fresh){
      var t=model(ctx),state=ctx.state;
      var list=state.issues ||= [];
      var current=t.current?.triageId;
      if(current&&!list.some(item=>item.id===current)){
        list.unshift({id:current,title:t.title,repositoryId:t.repositoryId});
        if(list.length>20)list.pop();
      }
      ctx.byId('rag-title').textContent='Triage issue';
      var busy=Boolean(t.pending||t.fetching||t.blocked&&t.current||state.streamBroken);
      fresh.disabled=busy;
      fresh.onclick=function(){if(isActive(ctx,t)&&!busy)void selectIssue(ctx);};
      if(list.length)host.appendChild(ctx.h('div','conv-label','Triage issue'));
      list.forEach(function(item){
        var label=item.title+' / '+item.repositoryId+' / '+item.id;
        var button=ragButton(label,label,function(){
          if(isActive(ctx,t)&&!busy)void selectIssue(ctx,item);
        },'rag-recent');
        button.disabled=busy||item.id===current;
        button.setAttribute('aria-current',String(item.id===current));
        host.appendChild(button);
      });
    }
    sliceHandlers.triage={
      history,
      configureRepository:function(id){if(typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id))admittedRepositoryId=id;},
      render:function(thread,ctx){
        var t=model(ctx);fields(ctx,t);
        card(ctx,thread,'Triage issue',['Submit one report for the selected admitted repository. Clarification preserves the same task.']);
        t.entries.forEach(function(entry){thread.appendChild(ctx.h('div','conv-bubble',entry.text));if(entry.activityId)ctx.renderActivityDetails(thread,entry.activityId,false);if(entry.result)assessment(ctx,thread,entry.result);});
        if(t.current || t.pending){
          var actions=card(ctx,thread,'Current task',[t.current?'Task: '+t.current.triageId:t.pending==='submitting'?'Submission outcome unknown; current task is not yet known.':'Accepted operation; current task is not yet known.']);
          var reload=ctx.h('button',null,'Reload current state');reload.type='button';reload.disabled=t.fetching;
          reload.onclick=async function(){
            if(t.fetching)return;ctx.state.error=null;
            if(t.pending==='submitting'&&!t.current){t.blocked=true;ctx.state.error='Submission outcome unknown. No task identity is available for an authorized read. No automatic retry.';ctx.renderAll();return;}
            if(t.pending&&t.pending!=='submitting'){var entry=t.entries.find(function(e){return e.activityId===t.pending;});var rec=ctx.state.activities[t.pending];
              if(!entry){t.blocked=true;ctx.state.error='Operation receipt unavailable. Actions remain disabled.';ctx.renderAll();return;}
              if(rec&&rec.terminal)await finish(ctx,t,entry);else {t.blocked=false;connect(ctx,t,entry);}return;}
            // A read owns only the attempt, admission phase and task snapshot it inspected.
            var readPending=t.pending;var readCurrent=t.current;var readAttempt=t.attempt;
            function ownsRead(){return isActive(ctx,t)&&t.pending===readPending&&t.current===readCurrent&&t.attempt===readAttempt;}
            t.fetching=true;t.inspecting=true;ctx.renderAll();
            try{var current=await ctx.apiCall('conversationTriageSession',{id:readCurrent.triageId});if(!ownsRead())return;
              // The prior task snapshot can remain readable while an answer is still running.
              if(t.pending==='submitting'&&!(current.version>t.current.version)){t.blocked=true;ctx.state.error='Submission outcome unknown. The owner has not advanced the task. Reload explicitly after inspecting the owner; no automatic retry.';return;}
              t.current=current;t.pending=null;t.attempt=null;ctx.state.pendingSubmit=false;var latest=t.entries[t.entries.length-1];if(latest&&!latest.result)latest.result=current;t.blocked=current.status!=='needs-info'&&current.status!=='assessed';ctx.state.streamBroken=false;ctx.byId('conv-slice-fields').removeAttribute('data-triage-mode');}
            catch(_){if(ownsRead()){t.blocked=true;ctx.state.error='Current task unavailable; actions remain disabled.';}}
            finally{t.fetching=false;t.inspecting=false;var deferred=t.deferredResult;t.deferredResult=null;if(deferred)void finish(ctx,t,deferred);if(isActive(ctx,t))ctx.renderAll();}
          };actions.appendChild(reload);
        }
      },
      submit:async function(ctx){
        var t=model(ctx);if(t.pending||t.fetching||t.blocked||ctx.state.streamBroken)return;
        var answering=!!(t.current&&t.current.status==='needs-info');var prompt=ctx.byId('conv-prompt-input');var value=prompt?prompt.value.trim():'';
        if(!value||(!answering&&(!t.repositoryId.trim()||!t.title.trim()))){ctx.state.error='Repository, title and issue description are required.';ctx.renderAll();return;}
        if(t.current&&!answering)return;
        var entry={text:answering?'Answer: '+value:t.title+'\n'+value,activityId:null,result:null};
        t.focusId=document.activeElement&&document.activeElement.id;t.attempt=entry;t.entries.push(entry);t.pending='submitting';t.blocked=false;ctx.state.pendingSubmit=true;ctx.state.error=null;ctx.renderAll();
        var payload=answering?{idempotencyKey:'triage-answer-'+crypto.randomUUID(),expectedVersion:t.current.version,questionId:t.questionId,answers:[value]}:{idempotencyKey:'triage-start-'+crypto.randomUUID(),repositoryId:t.repositoryId.trim(),issue:{title:t.title.trim(),body:value}};
        try {
          var receipt=await ctx.apiCall(answering?'conversationTriageAnswers':'conversationTriage',answering?{id:t.current.triageId}:{},payload);
          // Explicit reconciliation can retire this attempt before its receipt arrives.
          if(ctx.state.triage!==t||t.attempt!==entry)return;
          entry.activityId=receipt.activityId;t.pending=receipt.activityId;
          if(answering)t.answer='';else t.draft='';
          if(!isActive(ctx,t))return;
          prompt.value='';ctx.setStatus('Assessing');connect(ctx,t,entry);
        } catch(error){
          if(ctx.state.triage!==t||t.attempt!==entry)return;
          // This route returns admission 4xx before dispatch; an unreadable receipt remains uncertain.
          var refused=error&&error.status>=400&&error.status<500;
          if(refused){t.pending=null;t.attempt=null;}
          t.blocked=refused?!!t.current:true;
          if(isActive(ctx,t)){ctx.state.pendingSubmit=false;ctx.state.error=refused?'Submission refused. Inspect the current task before a fresh action.':'Submission outcome unknown. No automatic retry; inspect the owner before a fresh action.';}
        }
        finally{if(isActive(ctx,t))ctx.renderAll();}
      }
    };
  })();
`;
