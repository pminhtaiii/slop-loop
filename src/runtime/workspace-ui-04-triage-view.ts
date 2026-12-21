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
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] + ' (' + val + ')' : String(val || 'Unknown');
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
        intro.appendChild(h('h1',null,t.fetching?'Opening issue…':'What went wrong?'));
        if(!t.fetching)intro.appendChild(h('p','muted','Describe the issue. Slop Loop will check the code and recommend a next step without editing files.'));
        thread.appendChild(intro);
      }
      t.entries.forEach(function(entry){
        var bubble=h('div','conv-bubble',entry.text);
        thread.appendChild(bubble);
        if(t.pending && t.attempt===entry && !t.blocked){
          var progress=h('div','tri-progress',entry.activityId?'Analyzing issue':t.current?'Submitting answer':'Submitting report');
          var time=h('span','mono');
          time.setAttribute('aria-hidden','true');
          progress.appendChild(time);
          thread.appendChild(progress);
          function tick(){
            time.textContent=Math.floor((Date.now()-entry.started)/1000)+'s';
            if(time.isConnected)setTimeout(tick,1000);
          }
          tick();
        }
        if(entry.activityId){
          var rec=ctx.state.activities[entry.activityId];
          if(rec && rec.expanded==null)rec.expanded=false;
          ctx.renderActivityDetails(thread,entry.activityId,false);
        }
        if(entry.result)assessment(ctx,thread,entry.result);
      });
      if(t.pending || t.current && t.current.status!=='needs-info')thread.appendChild(h('div','tri-locked'));
    }
    function renderSource(ctx,aside,c,ref) {
      var h=ctx.h;
      if(!hasRepoLocation(c)){
        var note=h('p','muted',ref+' · '+(c.kind==='repository'?'Location unavailable':'Reporter evidence'));
        note.title=c.id;
        aside.appendChild(note);
        return;
      }
      var loc=c.repository;
      var file=h('details','conv-artifact');
      var head=h('summary','conv-artifact-head',ref+' · '+loc.path+':'+loc.startLine+'-'+loc.endLine);
      head.appendChild(h('span','muted',c.preview?'View code excerpt':'Excerpt withheld'));
      file.appendChild(head);
      file.appendChild(h('p','muted',c.id));
      if(c.preview){
        var pre=h('pre');
        pre.tabIndex=0;
        var lines=c.preview.replace(/\r?\n$/,'').split(/\r?\n/);
        if(lines.length===loc.endLine-loc.startLine+1){
          lines.forEach(function(line,i){
            var row=h('code',null,line+'\n');
            row.setAttribute('data-line',String(loc.startLine+i));
            pre.appendChild(row);
          });
        }else pre.textContent=c.preview;
        file.appendChild(pre);
      }else file.appendChild(h('p',null,'This code excerpt is withheld.'));
      aside.appendChild(file);
    }
    function renderAssessmentCards(ctx,thread,result,card) {
      var h=ctx.h;
      if(result.controlled)card(ctx,thread,'Local controlled data',['These results come from a controlled host. Live model quality was not evaluated.']);
      if(result.status!=='assessed' && result.status!=='needs-info'){
        card(ctx,thread,'Assessment unavailable',[result.message || 'Outcome unknown. Reload the current task before continuing. The request will not be retried automatically.']);
        return;
      }
      var report=h('article','tri-report');
      var main=h('div','tri-findings');
      var badges=h('div','tri-badges');
      var severity=result.severity;
      var sev=severity.value==='undetermined'?'Unknown':severity.value;
      badges.appendChild(h('strong',null,result.status==='needs-info'?'Needs information':'Assessment recommendation'));
      badges.appendChild(h('span',null,mapClass(result.classification.value)));
      badges.appendChild(h('span',null,'Severity: '+sev));
      main.appendChild(badges);
      result.questions.forEach(function(q){
        main.appendChild(h('h3',null,q.text));
        if(q.reason)main.appendChild(h('p','muted',q.reason));
      });
      if(result.questions.length)main.appendChild(h('p',null,'Answer below to continue with the same task.'));
      var refs=new Map(result.citations.map(function(c,i){return [c.id,c.id.length>18?'['+(i+1)+']':c.id];}));
      var more=h('details','tri-impact');
      more.appendChild(h('summary',null,'Additional findings ('+Math.max(0,result.assertions.length-2)+')'));
      result.assertions.forEach(function(a,index){
        var finding=h('section','tri-finding');
        finding.appendChild(h('strong',null,mapBasis(a.basis)));
        finding.appendChild(h('p',null,a.text));
        finding.appendChild(h('small','muted',a.evidenceIds.length?'Evidence: '+a.evidenceIds.map(function(id){return refs.get(id)||id;}).join(', '):'No evidence attached'));
        (index<2?main:more).appendChild(finding);
      });
      if(result.assertions.length>2)main.appendChild(more);
      if(result.uncertainties.length)card(ctx,main,'Uncertainties',result.uncertainties);
      function dimension(label,item){return label+': '+(item.known||item.summary==='Unknown'?'':'Unknown · ')+item.summary;}
      main.appendChild(h('p',null,dimension('Workaround',severity.workaround)));
      var impact=h('details','tri-impact');
      impact.appendChild(h('summary',null,'Severity and impact'));
      impact.appendChild(h('p',null,dimension('Functionality',severity.functionality)));
      impact.appendChild(h('p',null,dimension('Affected users',severity.affectedUsers)));
      main.appendChild(impact);
      var next=h('section','tri-next');
      next.appendChild(h('strong',null,'Next step · '+mapDest(result.destination.value)));
      (result.destination.rationale||[]).forEach(function(line){
        if(!result.assertions.slice(0,2).some(function(a){return a.text===line;}))next.appendChild(h('p',null,line));
      });
      if(result.status==='assessed')next.appendChild(h('p','muted','This is a recommendation. Select the next workflow to proceed.'));
      if(result.status==='assessed'){
        var copy=h('button','tri-copy','Copy recommendation');
        copy.type='button';
        copy.onclick=async function(){
          try{
            await navigator.clipboard.writeText([mapDest(result.destination.value)].concat(result.destination.rationale||[]).join('\n'));
            copy.textContent='Copied';
          }catch{copy.textContent='Copy failed · select the text manually';}
        };
        next.appendChild(copy);
      }
      main.appendChild(next);
      report.appendChild(main);
      if(result.citations.length){
        var aside=h('aside','tri-sources');
        aside.appendChild(h('h3',null,'Evidence'));
        result.citations.forEach(function(c){renderSource(ctx,aside,c,refs.get(c.id));});
        report.appendChild(aside);
      }
      thread.appendChild(report);
    }

`;
