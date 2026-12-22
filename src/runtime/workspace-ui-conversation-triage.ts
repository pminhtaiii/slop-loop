import { TRIAGE_VIEW_HELPERS } from './workspace-ui-04-triage-view.ts';

/** Browser slice hook for Prototype A. Only owner result reads enable clarification; activity never grants authority. */
export const CONVERSATION_TRIAGE_SCRIPT = String.raw`
  (function () {
    var admittedRepositoryId = '';
${TRIAGE_VIEW_HELPERS}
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
          if (admittedRepositoryId) {
            var projectName = fixedProjectName() || admittedRepositoryId;

            var repoDet = ctx.h('details', 'tri-project');
            repoDet.appendChild(ctx.h('summary', null, 'Project: ' + projectName));
            var repoLbl = ctx.h('label', 'muted', 'Internal repository ID ');
            repoLbl.htmlFor = 'triage-repository';
            var repoInput = ctx.h('input', 'conv-input');
            repoInput.id = 'triage-repository';
            repoInput.value = t.repositoryId;
            repoInput.required = true;
            repoInput.readOnly = true;
            repoInput.addEventListener('input', function () { t.repositoryId = repoInput.value; });
            repoLbl.appendChild(repoInput);
            repoDet.appendChild(repoLbl);
            host.appendChild(repoDet);
          } else {
            var rLbl = ctx.h('label', 'muted', 'Admitted repository ID ');
            rLbl.htmlFor = 'triage-repository';
            var rIn = ctx.h('input', 'conv-input');
            rIn.id = 'triage-repository';
            rIn.value = t.repositoryId;
            rIn.required = true;
            rIn.placeholder = 'Example: booking';
            rIn.addEventListener('input', function () { t.repositoryId = rIn.value; });
            rLbl.appendChild(rIn);
            host.appendChild(rLbl);
          }
          var tLbl = ctx.h('label', 'muted', 'Issue title ');
          tLbl.htmlFor = 'triage-title';
          var tIn = ctx.h('input', 'conv-input');
          tIn.id = 'triage-title';
          tIn.value = t.title;
          tIn.required = true;
          tIn.placeholder = 'Example: Lowercase airport codes return no flights';
          tIn.addEventListener('input', function () { t.title = tIn.value; });
          tLbl.appendChild(tIn);
          var example = ctx.h('button','tri-example','Use example');
          example.type='button';
          example.onclick=function(){
            if(tIn.disabled || tIn.value || prompt.value)return;
            tIn.value=t.title='Lowercase airport codes return no flights';
            prompt.value=t.draft='Searching for sgn to dad returns no results. I expected the same flights as SGN to DAD on the same date.';
            example.disabled=true;prompt.focus();
          };
          function syncExample(){example.disabled=tIn.disabled || !!(tIn.value || prompt.value);}
          tIn.addEventListener('input',syncExample);
          example.id='tri-example';
          host.appendChild(example);
          host.appendChild(tLbl);
        } else {
          var label=ctx.h('label','muted','Clarification question ');label.htmlFor='triage-question';var select=ctx.h('select','conv-input');select.id='triage-question';
          t.current.questions.forEach(function(q) { var option=ctx.h('option',null,q.text);option.value=q.id;select.appendChild(option); });
          if (!t.current.questions.some(function(q){return q.id===t.questionId;})) t.questionId=t.current.questions[0].id;
          select.value=t.questionId;select.addEventListener('change',function(){t.questionId=select.value;});label.appendChild(select);host.appendChild(label);
        }
      }
      var prompt=ctx.byId('conv-prompt-input');var button=ctx.byId('conv-submit-btn');
      if(prompt){prompt.setAttribute('aria-label',mode==='answer'?'Clarification answer':'Issue description');prompt.placeholder=mode==='answer'?'Type your answer…':'What did you do? What happened, and what did you expect instead?';prompt.required=true;
        if(rebuild||prompt.getAttribute('data-triage-mode')!==mode){prompt.value=mode==='answer'?t.answer:t.draft;prompt.setAttribute('data-triage-mode',mode);}
        prompt.oninput=function(){if(mode==='answer')t.answer=prompt.value;else {t.draft=prompt.value;ctx.byId('tri-example').disabled=!!(t.title || t.draft);}};
        prompt.disabled=!!t.pending || t.fetching || t.blocked || !!(t.current && mode==='start');
      }
      if(button){button.textContent=mode==='answer'?'Submit answer':'Analyze issue';button.disabled=!!t.pending || t.fetching || t.blocked || !!(t.current && mode==='start');}
      Array.prototype.forEach.call(host.querySelectorAll('input,select'),function(input){input.disabled=!!t.pending||t.fetching||t.blocked||!!(t.current&&mode==='start');});
      if(mode==='start')ctx.byId('tri-example').disabled=prompt.disabled||!!(t.title||t.draft);
      if(!t.pending&&(rebuild||t.focusId)){var focused=ctx.byId(t.focusId||focusedId);if(focused&&!focused.disabled)focused.focus();t.focusId=null;}
    }
    function assessment(ctx, thread, result) {
      renderAssessmentCards(ctx, thread, result, card);
    }
    async function finish(ctx,t,entry) {
      if(!isActive(ctx,t) || t.attempt!==entry || t.pending!==entry.activityId)return;
      // A terminal observed during inspection still needs its one authoritative result read.
      if(t.fetching){if(t.inspecting)t.deferredResult=entry;return;}
      t.fetching=true;
      try {
        var response=await ctx.apiCall('conversationTriageOperation',{id:entry.activityId});
        if(!isActive(ctx,t)||t.attempt!==entry||t.pending!==entry.activityId)return;
        if(response.state!=='completed'){t.blocked=true;ctx.state.error='The result is still pending. Check the activity, then reload the state.';return;}
        entry.result=response.result;
        if(response.result.triageId)t.current=response.result;
        t.blocked=response.result.status!=='assessed'&&response.result.status!=='needs-info';
        t.pending=null;t.attempt=null;ctx.state.pendingSubmit=false;ctx.setStatus(response.result.status==='needs-info'?'Needs information':response.result.status==='assessed'?'Assessed':'Outcome unknown');
        ctx.state.streamBroken=false;
        if(response.result.status==='needs-info')t.questionId='';
      } catch (_) {
        if(isActive(ctx,t)&&t.attempt===entry&&t.pending===entry.activityId){t.blocked=true;ctx.state.error='Unable to read the current assessment. Reload before answering. The request will not be retried automatically.';}
      } finally {t.fetching=false;if(isActive(ctx,t))ctx.renderAll();}
    }
    function connect(ctx,t,entry) {
      t.detached=false;
      ctx.connectActivityStream(entry.activityId,{
        onEvent:function(ev){if(!isActive(ctx,t)||t.attempt!==entry||t.pending!==entry.activityId)return;if(ev.workflow!=='triage'){t.blocked=true;ctx.state.streamBroken=true;ctx.state.error='An event for a different workflow was rejected. Reload the task.';return;}if(ev.kind==='completed'||ev.kind==='waiting'||ev.kind==='failed')void finish(ctx,t,entry);},
        onFailure:function(){if(isActive(ctx,t)&&t.attempt===entry&&t.pending===entry.activityId)t.blocked=true;}
      });
    }
    async function selectIssue(ctx, item, draft) {
      var state=ctx.state;
      state.triage=null;
      var t=model(ctx);
      state.error=null;
      state.streamBroken=state.pendingSubmit=false;
      ctx.clearEl(ctx.byId('conv-slice-fields'));
      ctx.setStatus('Ready');
      if(!item){
        if(draft){t.title=draft.title;t.repositoryId=draft.repositoryId;t.draft=draft.body;}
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
        ctx.setStatus(result.status==='assessed'?'Assessed':result.status==='needs-info'?'Needs information':'Outcome unknown');
        t.entries.push({text:item.title,result:result});
        t.blocked=result.status!=='needs-info'&&result.status!=='assessed';
      } catch {
        if(isActive(ctx,t)){t.blocked=true;state.error='Unable to read the current assessment. Reopen the issue to try again.';}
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
      ctx.byId('rag-title').textContent='Triage issue'+(fixedProjectName()?' / '+fixedProjectName():'');
      var busy=Boolean(t.pending||t.fetching||t.blocked&&t.current||state.streamBroken);
      fresh.disabled=busy;
      fresh.onclick=function(){if(isActive(ctx,t)&&!busy)void selectIssue(ctx);};
      if(list.length)host.appendChild(ctx.h('div','conv-label','Triage issue'));
      list.forEach(function(item){
        var label=item.title;
        var button=ragButton(label+' / '+item.repositoryId+' / '+item.id,label,function(){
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
        renderTriageThread(ctx,thread,t,assessment);
        if(t.blocked && !t.current && !t.pending){
          var original=t.entries[0];
          var edit=ctx.h('button','tri-fresh',original?.body?'Edit report':'Start a new report');
          edit.type='button';
          edit.onclick=function(){
            if(!isActive(ctx,t)||t.fetching||t.pending||t.current)return;
            void selectIssue(ctx,null,original?.body?{body:original.body,title:t.title,repositoryId:t.repositoryId}:null);
          };
          thread.appendChild(edit);
        }
        if(t.current || t.pending){
          var complete=t.current && t.current.status==='assessed' && !t.pending && !t.blocked;
          var actions=card(ctx,thread,t.current?'Task ID: '+t.current.triageId:'Check progress',[]);
          if(t.pending&&!t.blocked&&!t.detached&&!ctx.state.streamBroken)actions.classList.add('hidden');
          if(t.blocked&&t.pending==='submitting'&&!t.current){
            actions.classList.add('hidden');
            thread.appendChild(ragCopy('Copy report',t.entries[0].text));
          }
          if(complete){
            var disclosures=thread.querySelectorAll('details.tri-impact');
            var details=disclosures[disclosures.length-1];
            if(details)details.appendChild(actions);
            var fresh=ctx.h('button','tri-fresh','+ Analyze another issue');
            fresh.type='button';
            fresh.disabled=t.fetching||ctx.state.streamBroken;
            fresh.onclick=function(){if(isActive(ctx,t)&&!t.fetching&&!ctx.state.streamBroken)void selectIssue(ctx);};
            thread.appendChild(fresh);
          }
          actions.classList.add('tri-actions');
          var reload=ctx.h('button',null,'Reload current state');reload.type='button';reload.disabled=t.fetching;
          reload.onclick=async function(){
            if(t.fetching)return;ctx.state.error=null;
            if(t.pending==='submitting'&&!t.current){t.blocked=true;ctx.state.error='Submission outcome unknown. No task ID is available to look up. The request will not be retried automatically.';ctx.renderAll();return;}
            if(t.pending&&t.pending!=='submitting'){var entry=t.entries.find(function(e){return e.activityId===t.pending;});var rec=ctx.state.activities[t.pending];
              if(!entry){t.blocked=true;ctx.state.error='Activity receipt unavailable. Further actions are paused.';ctx.renderAll();return;}
              if(rec&&rec.terminal)await finish(ctx,t,entry);else {t.blocked=false;connect(ctx,t,entry);ctx.renderAll();}return;}
            // A read owns only the attempt, admission phase and task snapshot it inspected.
            var readPending=t.pending;var readCurrent=t.current;var readAttempt=t.attempt;
            function ownsRead(){return isActive(ctx,t)&&t.pending===readPending&&t.current===readCurrent&&t.attempt===readAttempt;}
            t.fetching=true;t.inspecting=true;ctx.renderAll();
            try{var current=await ctx.apiCall('conversationTriageSession',{id:readCurrent.triageId});if(!ownsRead())return;
              // The prior task snapshot can remain readable while an answer is still running.
              if(t.pending==='submitting'&&!(current.version>t.current.version)){t.blocked=true;ctx.state.error='Submission outcome unknown. No newer version is recorded. Check the task, then reload its state.';return;}
              t.current=current;t.pending=null;t.attempt=null;ctx.state.pendingSubmit=false;var latest=t.entries[t.entries.length-1];if(latest)latest.result=current;ctx.setStatus(current.status==='assessed'?'Assessed':current.status==='needs-info'?'Needs information':'Outcome unknown');t.blocked=current.status!=='needs-info'&&current.status!=='assessed';ctx.state.streamBroken=false;ctx.byId('conv-slice-fields').removeAttribute('data-triage-mode');}
            catch(_){if(ownsRead()){t.blocked=true;ctx.state.error='Unable to read the current task. Further actions are paused.';}}
            finally{t.fetching=false;t.inspecting=false;var deferred=t.deferredResult;t.deferredResult=null;if(deferred)void finish(ctx,t,deferred);if(isActive(ctx,t))ctx.renderAll();}
          };actions.appendChild(reload);
        }
      },
      submit:async function(ctx){
        var t=model(ctx);if(t.pending||t.fetching||t.blocked||ctx.state.streamBroken)return;
        var answering=!!(t.current&&t.current.status==='needs-info');var prompt=ctx.byId('conv-prompt-input');var value=prompt?prompt.value.trim():'';
        if(!value||(!answering&&(!t.repositoryId.trim()||!t.title.trim()))){ctx.state.error='Repository, title and issue description are required.';ctx.renderAll();return;}
        if(t.current&&!answering)return;
        var entry={body:value,started:Date.now(),text:answering?'Answer: '+value:t.title+'\n'+value,activityId:null,result:null};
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
          if(refused){t.pending=null;t.attempt=null;if(!answering)t.entries.pop();}
          t.blocked=refused?!!t.current:true;
          if(isActive(ctx,t)){ctx.state.pendingSubmit=false;ctx.state.error=refused?'Request refused. Your draft is saved. Check the current task before submitting again.':'Submission outcome unknown. Check the current state before sending another request.';}
        }
        finally{if(isActive(ctx,t))ctx.renderAll();}
      }
    };
  })();
`;
