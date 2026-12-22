/**
 * English labels, project-name lookup, and assessment rendering helpers for UI-04 triage.
 * Embedded directly into CONVERSATION_TRIAGE_SCRIPT so standalone shells keep full behavior.
 */
export const TRIAGE_VIEW_HELPERS = String.raw`
    function fixedProjectName() {
      var attr = document.body && document.body.getAttribute && document.body.getAttribute('data-repository-name');
      if (typeof attr === 'string' && attr.trim()) return attr.trim();
      var note = document.querySelector && document.querySelector('.conv-sidebar .muted');
      var txt = note && typeof note.textContent === 'string' ? note.textContent.trim() : '';
      return txt.replace(/^(?:Triage repository|Repository)\s*:\s*/u, '').trim();
    }
    function mapClass(val) {
      var map = { defect: 'Defect', bug: 'Defect', enhancement: 'Enhancement', feature: 'Feature', question: 'Question', docs: 'Documentation', documentation: 'Documentation', undetermined: 'Unknown' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] : String(val || 'Unknown');
    }
    function mapDest(val) {
      var map = { 'uc03-repair': 'Recommend repair', repair: 'Recommend repair', 'uc02-question': 'Ask codebase', 'needs-info': 'Needs information', 'human-review': 'Human review', undetermined: 'Unknown' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] : String(val || 'Unknown');
    }
    function mapBasis(val) {
      var map = { observation: 'Observation', inference: 'Inference', hypothesis: 'Hypothesis', fact: 'Verified fact' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] : 'Assessment';
    }
    function hasRepoLocation(c) {
      return !!(c && c.kind === 'repository' && c.repository && typeof c.repository.path === 'string' && c.repository.path.trim() &&
        Number.isSafeInteger(c.repository.startLine) && c.repository.startLine >= 1 &&
        Number.isSafeInteger(c.repository.endLine) && c.repository.endLine >= c.repository.startLine);
    }
    function renderTriageThread(ctx,thread,t,assessment) {
      var h=ctx.h;
      if(!t.entries.length && !t.blocked){
        var intro=h('div','tri-intro');
        intro.appendChild(h('h1',null,t.fetching?'Opening issue…':'What issue are you facing?'));
        if(!t.fetching)intro.appendChild(h('p','muted','Describe a problem and I’ll investigate its cause, impact and next steps.'));
        thread.appendChild(intro);
      }
      t.entries.forEach(function(entry){
        var bubble=h('div','conv-bubble');
        if(entry.body && entry===t.entries[0]){
          bubble.appendChild(h('strong','tri-title',t.title));
          bubble.appendChild(h('span',null,entry.body));
        }else bubble.textContent=entry.text;
        thread.appendChild(bubble);
        if(!entry.result && t.attempt!==entry)return;
        var reply=h('article','tri-reply rag-answer');
        reply.appendChild(h('div','rag-name','Slop Loop'));
        thread.appendChild(reply);
        if(t.pending && t.attempt===entry && !t.blocked && !t.detached && !ctx.state.streamBroken){
          var progress=h('div','tri-progress',entry.activityId?'Analyzing issue…':t.current?'Submitting answer':'Submitting report');
          var time=h('span','mono');
          time.setAttribute('aria-hidden','true');
          progress.appendChild(time);
          reply.appendChild(progress);
          function tick(){
            time.textContent=Math.floor((Date.now()-entry.started)/1000)+'s';
            if(time.isConnected)setTimeout(tick,1000);
          }
          tick();
        }
        if(entry.activityId){
          var rec=ctx.state.activities[entry.activityId];
          if(rec && rec.expanded==null)rec.expanded=false;
          ctx.renderActivityDetails(reply,entry.activityId,false);
        }
        if(entry.result)assessment(ctx,reply,entry.result);
      });
      if(t.pending || t.blocked || t.fetching || ctx.state.streamBroken || t.current && t.current.status!=='needs-info')thread.appendChild(h('div','tri-locked'));
    }
    function appendTriageText(h,node,value){
      value.split(/(\x60[^\x60\n]+\x60|\b(?:[\w.-]+\/)+[\w-]+\.\w+\b|\b[A-Za-z]\w*_\w+\b|\*\*[^*\n]+\*\*)/gu).forEach(function(part,i){
        if(!part)return;
        if(i%2===0){node.appendChild(h('span',null,part));return;}
        var bold=part.startsWith('**');
        node.appendChild(h(bold?'strong':'code',null,bold?part.slice(2,-2):part.charCodeAt(0)===96?part.slice(1,-1):part));
      });
    }
    function sourceButton(ctx,result,index,text,cls){
      var button=ctx.h('button',cls,text);
      button.type='button';
      button.setAttribute('aria-label',cls==='rag-ref'?'Citation '+(index+1):'Open sources');
      button.onclick=function(){showTriageSource(ctx,result,index,button);};
      return button;
    }
    function lineSearch(h,panel,pre,loc){
      var form=h('form','tri-jump');
      var number=h('input','conv-input');
      number.type='number';
      number.required=true;
      number.min=String(loc.startLine);
      number.max=String(loc.endLine);
      number.placeholder=number.min+'–'+number.max;
      number.setAttribute('aria-label','Line number');
      form.appendChild(number);
      var jump=h('button',null,'Go to line');
      jump.type='submit';
      form.appendChild(jump);
      form.onsubmit=function(event){
        event.preventDefault();
        var target=pre.children[number.valueAsNumber-loc.startLine];
        if(!target)return;
        pre.querySelector('.tri-current')?.classList.remove('tri-current');
        target.classList.add('tri-current');
        pre.scrollTop=target.offsetTop-(pre.clientHeight-target.offsetHeight)/2;
        pre.scrollLeft=0;
        pre.focus({preventScroll:true});
      };
      panel.appendChild(form);
    }
    function showTriageSource(ctx,result,index,trigger){
      var h=ctx.h,c=result.citations[index];
      var tabs=result.citations.map(function(item){
        if(!hasRepoLocation(item)){
          var label=item.kind==='repository'?'Location unavailable':'Reporter evidence';
          return {text:label,label:label+' · '+item.id};
        }
        var loc=item.repository;
        return {text:'Line '+loc.startLine+'–'+loc.endLine,label:loc.path+':'+loc.startLine+'-'+loc.endLine};
      });
      var panel=openSourcePanel(trigger,tabs,index,function(i){showTriageSource(ctx,result,i,trigger);});
      if(!panel)return;
      var title=h('div','rag-bar',tabs[index].label);
      panel.appendChild(title);
      if(hasRepoLocation(c)){
        if(c.preview){
          title.appendChild(ragCopy('Copy code',c.preview));
          var pre=h('pre','tri-code');pre.tabIndex=0;
          var loc=c.repository;
          var lines=c.preview.split(/\r?\n/);
          if(lines.length===loc.endLine-loc.startLine+2 && lines.at(-1)==='')lines.pop();
          if(lines.length===loc.endLine-loc.startLine+1){
            if(lines.length>1)lineSearch(h,panel,pre,loc);
            lines.forEach(function(line,i){
              var row=h('span','rag-line');
              row.appendChild(h('i',null,loc.startLine+i));
              row.appendChild(h('span',null,line));
              pre.appendChild(row);
            });
          }else{
            panel.appendChild(h('p','muted','Preview formatting differs from the original. See the file range above.'));
            pre.classList.add('tri-wrap');
            pre.textContent=c.preview;
          }
          panel.appendChild(pre);
        }else panel.appendChild(h('p','muted','Excerpt withheld'));
      }
      var related=result.assertions.filter(function(a){return a.evidenceIds.includes(c.id);});
      if(related.length){
        var notes=h('details','tri-impact');
        notes.appendChild(h('summary',null,'Related findings ('+related.length+')'));
        related.forEach(function(a){notes.appendChild(h('p',null,a.text));});
        panel.appendChild(notes);
      }
    }

    function renderAssessmentCards(ctx,thread,result,card) {
      var h=ctx.h;
      if(result.controlled)thread.appendChild(h('small','muted','Local controlled data · Live model quality was not evaluated.'));
      if(result.status!=='assessed' && result.status!=='needs-info'){
        var recovery=ctx.state.triage.current;
        thread.appendChild(h('p','tri-failure',recovery?'I couldn’t confirm the assessment. Reload the task to check for updates.':'I couldn’t confirm the assessment. Your report is saved in this tab. Editing it won’t send another request.'));
        return;
      }
      var report=h('div','tri-report');
      var main=h('div','tri-findings');
      var badges=h('div','tri-badges');
      var severity=result.severity;
      var sev=severity.value==='undetermined'?'Unknown':severity.value;
      var classification=h('div','tri-class');
      classification.appendChild(h('span',null,result.status==='needs-info'?'Needs information':'Assessment recommendation'));
      classification.appendChild(h('strong',null,mapClass(result.classification.value)));
      badges.appendChild(classification);
      badges.appendChild(h('span',null,'Severity: '+sev));
      main.appendChild(badges);
      if(result.questions.length)main.appendChild(h('p',null,'I need a little more information to investigate this issue.'));
      result.questions.forEach(function(q){
        main.appendChild(h('h3',null,q.text));
        if(q.reason)main.appendChild(h('p','muted',q.reason));
      });

      var refs=new Map(result.citations.map(function(c,i){return [c.id,i];}));
      var more=h('details','tri-impact');
      more.appendChild(h('summary',null,'Severity and impact'));
      var primary=result.assertions.find(function(a){
        return a.evidenceIds.some(function(id){return hasRepoLocation(result.citations[refs.get(id)]);});
      }) || result.assertions[0];
      var shown=new Set();
      result.assertions.forEach(function(a){
        var key=JSON.stringify([a.text,a.basis,a.evidenceIds]);
        if(shown.has(key))return;
        shown.add(key);
        var finding=h('section','tri-finding');
        var text=h('p');
        if(a.basis!=='fact')text.appendChild(h('strong','tri-basis',mapBasis(a.basis)+' · '));
        appendTriageText(h,text,a.text);
        a.evidenceIds.forEach(function(id){
          var n=refs.get(id);
          if(n!==undefined)text.appendChild(sourceButton(ctx,result,n,'['+(n+1)+']','rag-ref'));
        });
        finding.appendChild(text);
        if(!a.evidenceIds.length)finding.appendChild(h('small','muted','No evidence attached'));
        (a===primary?main:more).appendChild(finding);
      });
      if(result.uncertainties.length)card(ctx,main,'Uncertainties',result.uncertainties);
      function describe(item){return (item.known||item.summary==='Unknown'?'':'Unknown · ')+item.summary;}
      function paragraph(parent,label,body){
        var text=h('p','tri-line');
        text.appendChild(h('strong',null,label));
        appendTriageText(h,text,body);
        parent.appendChild(text);
      }
      if(!primary || primary.text!==severity.functionality.summary)
        paragraph(more,'Impact',describe(severity.functionality));
      paragraph(more,'Affected users',describe(severity.affectedUsers));
      var destination=mapDest(result.destination.value);
      var reasons=Array.from(new Set(result.destination.rationale||[]));
      reasons.forEach(function(line){
        if(!result.assertions.some(function(a){return a.text===line;}))paragraph(more,'Reason',line);
      });
      if(result.status==='assessed'){
        var workaround=severity.workaround;
        if(!primary || primary.text!==workaround.summary)
          paragraph(workaround.known?main:more,'Workaround',describe(workaround));
        paragraph(main,'Recommended next step',destination==='Recommend repair'?'Recommend repair via Fix bug.':destination);
      }
      var tools=h('div','rag-tools');
      var count=result.citations.length;
      if(count)tools.appendChild(sourceButton(ctx,result,0,count+(count===1?' source ›':' sources ›'),'rag-sources'));
      if(result.status==='assessed'){
        tools.appendChild(ragCopy('Copy recommendation',[destination].concat(reasons).join('\n')));
      }
      main.appendChild(more);

      main.appendChild(tools);
      report.appendChild(main);
      thread.appendChild(report);
    }

`;
