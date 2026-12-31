import { HANDOFF_UI } from './task-pr-handoff-ui.ts';
/** Unified Chat offers one combined push and draft decision. Never infer publication approval from prose. */
import { CORRECTION_UI } from './task-pr-repair-ui.ts';
export const PUBLICATION_UI = String.raw`
function draftIntent(text){
  if(!/\b(?:pr|pull request)\b/iu.test(text))return;
  if(/[?"'\x60]|\b(?:never|not|don't|dont|without|no|before|if|maybe|avoid|only|instead|unless|whether|example|example[s]|later|skip|local|cannot|can't)\b/iu.test(text))return null;
  const draft=/(?:^|[,;.]\s*|\b(?:and|then)\s+)(?:please\s+)?(?:open|create|submit|make|raise)\s+(?:a\s+|the\s+)?(?:draft\s+)?(?:PR|pull request)(?:\s+(?:against|into|to)\s+([a-z0-9_/-][a-z0-9_./-]*?))?[.!]?\s*$/iu.exec(text);
  return draft?(draft[1]?{base:draft[1]}:{}):null;
}
function publicationQuestion(panel,taskId,instruction,post,current){
  const intent=draftIntent(instruction);
  const needsBase=intent===null&&/\b(?:pr|pull request)\b.*\b(?:against|into|to|targeting|base)\b/iu.test(instruction);
  const summary=panel.querySelector('article');
  const question=el('div');
  panel.append(question);
  let busy=false;
  function button(en,vi,fn){
    const node=el('button',tr(en,vi));
    node.type='button';
    node.onclick=()=>{if(!busy&&node.isConnected&&current())fn();};
    return node;
  }
  function monitor(line){
        const watch=el('section');
        watch.setAttribute('aria-live','polite');
        line.after(watch);
        watch.textContent=tr('Watching draft checks…','Đang theo dõi kiểm tra PR…');
        let timer;
        async function refresh(intent='watch',binding,permissions={}){
          clearTimeout(timer);
          if(!watch.isConnected||!current())return;
          const state=await post('publication',{intent,taskId,binding,...permissions}).catch(()=>({status:'unavailable'}));
          if(!watch.isConnected||!current())return;
          if(state.status==='stale')return refresh();
          const labels={
            'stopped':tr('Monitoring stopped.','Đã dừng theo dõi.'),
            'approval':tr('Monitoring paused for approval.','Đã tạm dừng để phê duyệt.'),
            'rejected':tr('Monitoring paused after rejection.','Tạm dừng sau khi bị từ chối.'),
            'ambiguous':tr('Operation uncertain. Check GitHub before continuing.','Chưa rõ kết quả. Kiểm tra GitHub trước khi tiếp tục.'),
            'handoff':tr('PR is ready. Monitoring ended.','PR đã sẵn sàng. Đã dừng theo dõi.'),
            'checks-passed':tr('Checks passed. Feedback still needs review.','Kiểm tra đạt. Cần xem phản hồi.'),
            'local-only':tr('Local verification only. No CI configured.','Chỉ kiểm tra cục bộ. Không có CI.'),
            'unknown-ci':tr('CI configuration is unconfirmed.','Chưa xác nhận cấu hình CI.'),
            'pending':tr('Checks running','Đang kiểm tra'),
            'blocked':tr('Checks need attention','Cần xem kết quả kiểm tra'),
            'human':tr('Developer action required','Cần nhà phát triển xử lý'),
            'ended':tr('Draft monitoring ended','Đã dừng theo dõi PR nháp'),
            'expired':tr('Monitoring window expired. Readiness unconfirmed.','Hết thời gian theo dõi. Chưa xác nhận sẵn sàng.'),
            'superseded':tr('Revision changed. Waiting for current checks.','Phiên bản đã thay đổi. Đang chờ kiểm tra mới.')
          };
          watch.replaceChildren(el('p',labels[state.status]||tr('Check evidence unavailable.','Chưa có kết quả kiểm tra.')));
          ${HANDOFF_UI}
          if(state.head)watch.append(el('code',state.head));
          if(state.source)watch.append(el('p',tr('Owner policy · ','Chính sách chủ dự án · ')+state.source+' v'+state.version));
          for(const check of state.checks||[])watch.append(el('p',check.name+' · '+check.state+' · '+check.outcome+(check.required?tr(' · required',' · bắt buộc'):tr(' · optional',' · tùy chọn'))));
          function source(row,text){
            const link=el('a',text);
            link.href=row.url;
            link.target='_blank';
            link.rel='noopener noreferrer';
            watch.append(link);
          }
          if(state.investigation==='unavailable'||state.investigation==='uncertain')watch.append(el('p',tr('Investigation incomplete. Manual review required.','Cần xem xét thủ công.')));
          for(const finding of state.findings||[]){
            source(finding,finding.author+' · '+finding.category);
            watch.append(el('p',finding.summary));
            if(finding.reason)watch.append(el('p',finding.reason));
            if(finding.scopeRequired)watch.append(el('p',tr('Correction needs a file. Clarify the request on GitHub.','Cần xác định tệp cần sửa. Hãy làm rõ yêu cầu trên GitHub.')));
            if(finding.disposition)watch.append(el('p',finding.author+' · '+finding.disposition));
            else if(!state.readOnly&&!state.tipChanged&&finding.binding&&!['expired','ambiguous','handoff'].includes(state.status)){
              for(const resolution of ['accept','decline']){
                const action=resolution==='accept'?tr('Accept ','Chấp nhận '):tr('Decline ','Từ chối ');
                const label=action+finding.author+tr(' request',' yêu cầu');
                watch.append(button(label,label,async()=>{
                  busy=true;
                  const result=await post('publication',{taskId,intent:'disposition',binding:finding.binding,resolution}).catch(()=>null);
                  busy=false;
                  if(!watch.isConnected||!current())return;
                  const confirmed=result?.findings?.some(row=>row.binding===finding.binding&&row.disposition===resolution);
                  watch.append(el('p',confirmed?finding.author+' · '+resolution:tr('Decision unconfirmed. Review current feedback.','Chưa xác nhận quyết định.')));
                }));
              }
            }
          }
          for(const row of state.diagnosis||[]){
            source(row,row.name+' · '+row.category);
            watch.append(el('p',row.reason||tr('Cause unconfirmed','Chưa rõ nguyên nhân')));
            if(row.rerun)watch.append(el('p',tr('One manual rerun at most for attempt ','Tối đa một lần chạy lại thủ công cho lượt ')+row.attempt));
          }
          if(state.proposal){
            watch.append(el('strong',tr('Proposed correction','Đề xuất sửa')));
            for(const group of state.proposal.groups)watch.append(el('p',group.file+' · '+group.reason+' · '+group.sources.length));
            if(state.proposal.reportOnly)watch.append(el('p',tr('Report only','Chỉ báo cáo')));
          }
          for(const item of state.conversations||[]){
            const action=item.kind==='reply'?tr('Reply','Trả lời'):tr('Resolution','Đóng thảo luận');
            const outcome=item.status==='confirmed'?tr(' confirmed for ',' đã xác nhận cho '):tr(' unconfirmed for ',' chưa xác nhận cho ');
            watch.append(el('p',action+outcome+item.finding+'.'));
          }
          if(state.conversationStatus==='settled')watch.append(el('p',tr('Approved conversations settled.','Đã xử lý các thảo luận được cho phép.')));
          if(state.conversationStatus==='held')watch.append(el('p',tr('Conversation requires manual review.','Cần xem xét thảo luận thủ công.')));
          if(state.operation==='confirmed'&&state.conversationStatus!=='ambiguous')watch.append(el('p',tr('Operation confirmed.','Đã xác nhận thao tác.')));
          if(state.rounds)watch.append(el('p',tr('Repair rounds used · ','Số lượt sửa đã dùng · ')+state.rounds));
          if(['ended','ambiguous'].includes(state.status))return;
          if(!state.binding){
            if(['held','unavailable'].includes(state.status))watch.append(button('Retry monitoring','Thử theo dõi lại',()=>{
              watch.replaceChildren(el('p',tr('Watching draft checks…','Đang theo dõi kiểm tra PR…')));
              void refresh();
            }));
            return;
          }
          function control(en,vi,intent){
            watch.append(button(en,vi,()=>{
              watch.replaceChildren(el('p',tr('Updating monitoring…','Đang cập nhật theo dõi…')));
              void refresh(intent,state.binding);
            }));
          }
          ${CORRECTION_UI}
 if(state.status==='handoff')control('Follow up on PR','Theo dõi lại PR','watch-follow-up');
          else if(['stopped','expired','approval','rejected'].includes(state.status))control('Resume monitoring','Tiếp tục theo dõi','watch-resume');
          else {
            if(state.readOnly||state.tipChanged){
              watch.append(el('p',state.tipChanged?tr('The revision changed. Monitoring is read-only.','Phiên bản đã thay đổi. Chỉ theo dõi.'):tr('Monitoring is read-only after restart.','Chỉ theo dõi sau khi khởi động lại.')));
              control('Resume supervised follow-up','Tiếp tục theo dõi có giám sát','watch-resume');
            }
            control('Stop monitoring','Dừng theo dõi','watch-stop');
            timer=setTimeout(refresh,state.intervalMs);
          }
        }
        void refresh();
  }
  function ask(){
    question.replaceChildren();
    if(intent===null)question.append(el('p',tr('Would you like to prepare a draft PR for this repair?','Bạn có muốn chuẩn bị PR nháp cho bản sửa này?')));
    question.append(button('Preview draft PR','Xem trước PR nháp',()=>preview({})));
  }
  function details(value,submitted){
    question.replaceChildren();
    if(value.reason==='overlap'||value.reason==='uncertain'){
      const resolve=(intent,resolution)=>preview({...submitted,intent,binding:value.binding,resolution});
      question.append(el('p',tr('The repair overlaps pre-existing work. Nothing has been published.','Bản sửa trùng với thay đổi có sẵn. Chưa có nội dung nào được đăng.')));
      if(value.subset){
        question.append(el('pre',value.subset),el('p',tr('Include this edit and recheck the repair before previewing?','Bao gồm thay đổi này và kiểm tra lại trước khi xem trước?')),button('Include shown edit','Bao gồm thay đổi này',()=>resolve('draft','include')));
      }else question.append(el('p',tr('Cannot safely separate edits in ','Không thể tách an toàn các thay đổi trong ')+value.path));
      question.append(button('Keep local','Giữ ở máy',()=>resolve('local')),button('Take over manually','Tự xử lý',()=>resolve('takeover')));
      return;
    }
    if(value.status==='local'||value.status==='takeover'){
      question.append(el('p',tr('Repair kept locally. No remote changes.','Đã giữ bản sửa ở máy. Không thay đổi remote.')));
      return;
    }
    const ready=value.status==='preview';
    if(ready)question.append(el('p',tr('Prepare a draft PR as ','Chuẩn bị PR nháp với tài khoản ')+value.account+' · '+value.repository+' · '+value.visibility+' · '+value.head+' → '+value.base+'?'));
    else question.append(el('p',value.status==='destination'?tr('Choose a project remote and base branch.','Chọn remote và nhánh đích.'):value.status==='stale'?tr('Preview replaced. Refresh to review again.','Bản xem trước đã thay đổi. Hãy tải lại.'):tr('Preview unavailable. Check GitHub CLI access, destination and the delivered changes. Your repair remains local.','Không thể xem trước. Kiểm tra quyền GitHub CLI, nhánh đích và thay đổi. Bản sửa vẫn ở máy cục bộ.')));
    const review=el('details');
    review.open=!ready;
    review.append(el('summary',tr('Review draft details','Chi tiết PR nháp')));
    if(ready){
      review.append(el('p',tr('One commit · ','Một commit · ')+value.commit),el('pre',value.history));
      review.append(el('p',value.checks.map(c=>c.recipe+' · '+c.selection).join(', ')+' · '+value.passed+tr(' passed · ',' đạt · ')+value.failed+tr(' failed',' lỗi')));
      for(const failure of value.unrelated)review.append(el('p',tr('Unrelated failure · ','Lỗi không liên quan · ')+failure));
      for(const report of value.reviews)review.append(el('p',(report.role==='standards'?'Standards':'Spec')+' · '+report.status));
      review.append(el('p',tr('Inherited changes','Thay đổi có sẵn')),el('pre',value.inherited||tr('None','Không có')),el('p',tr('Outgoing diff','Thay đổi sẽ gửi')),el('pre',value.diff));
    }
    const fields={};
    for(const [key,label] of [['remote',tr('Remote','Remote')],['base',tr('Base branch','Nhánh đích')],['head',tr('Head branch','Nhánh nguồn')],['title',tr('Title','Tiêu đề')],['description',tr('Description','Mô tả')]]){
      const field=el(key==='description'?'textarea':'input');
      field.value=value[key]||submitted[key]||'';
      field.setAttribute('aria-label',label);
      fields[key]=field;
      const row=el('label',label);
      row.append(field);
      review.append(row,el('br'));
    }
    review.append(button('Refresh preview','Cập nhật bản xem trước',()=>{
      const edits={binding:value.binding};
      for(const [key,node] of Object.entries(fields))if(node.value.trim())edits[key]=node.value;
      if((needsBase||submitted.base)&&!edits.base){fields.base.focus();return;}
      preview(edits);
    }));
    question.append(review);
    if(ready){
      if(value.automaticHandoff)question.append(el('p',tr('Studio will mark the draft ready once verification, checks and review pass.','Studio sẽ chuyển PR nháp sang trạng thái sẵn sàng sau khi xác minh, kiểm tra và đánh giá đạt yêu cầu.')));
      const approve=button('Push and open draft PR','Đẩy nhánh và mở PR nháp',()=>publish(value));
      review.oninput=()=>{approve.disabled=true;};
      question.append(approve,button('Keep local','Giữ ở máy',()=>preview({intent:'local',binding:value.binding})));
    }
  }
  async function publish(value){
    busy=true;
    question.textContent=tr('Publishing the approved repair…','Đang đăng bản sửa đã duyệt…');
    const result=await post('publication',{taskId,intent:'approve',binding:value.binding}).catch(()=>({status:'unknown'}));
    busy=false;
    if(!question.isConnected||!current())return;
    const pushed=tr('Pushed ','Đã đẩy ')+value.repository+' · '+value.head+'. ';
    const messages={
      'push-rejected':tr('Push rejected. No draft was requested.','Không đẩy được nhánh. Chưa yêu cầu tạo PR.'),
      'push-unknown':tr('Push outcome unknown. Check GitHub before continuing.','Chưa rõ kết quả đẩy nhánh. Hãy kiểm tra GitHub.'),
      'pushed':pushed+tr('Could not reconfirm the destination. No draft was requested.','Không thể xác nhận lại đích. Chưa yêu cầu tạo PR.'),
      'draft-rejected':pushed+tr('GitHub rejected the draft request.','GitHub đã từ chối tạo PR nháp.'),
      'draft-unknown':pushed+tr('Draft outcome unknown. Check GitHub before continuing.','Chưa rõ kết quả tạo PR nháp. Hãy kiểm tra GitHub.'),
      'stale':tr('This decision is no longer current. Review the latest preview.','Quyết định đã cũ. Hãy xem bản xem trước mới nhất.'),
      'held':tr('Publication stopped. Check the destination and permissions.','Đã dừng. Kiểm tra đích và quyền truy cập.')
    };
    if(result.status==='published'&&typeof result.url==='string'){
      const prefix='https://github.com/'+value.repository+'/pull/';
      const number=result.url.slice(prefix.length);
      if(result.url.startsWith(prefix)&&/^[1-9][0-9]*$/u.test(number)){
        const line=el('p',value.title+' · '+value.passed+tr(' passed · Standards and Spec passed · ',' đạt · Đạt đánh giá Standards và Spec · '));
        const link=el('a',tr('Draft PR #','PR nháp #')+number);
        link.href=result.url;
        link.target='_blank';
        link.rel='noopener noreferrer';
        line.append(link);
        if(summary){question.remove();summary.append(line);}
        else question.replaceChildren(line);
        monitor(line);
        return;
      }
    }
    question.textContent=messages[result.status]||tr('Publication outcome unknown. Check GitHub before continuing.','Chưa rõ kết quả. Hãy kiểm tra GitHub.');
  }
  async function preview(fields){
    busy=true;
    question.textContent=tr('Checking the draft destination…','Đang kiểm tra nhánh đích…');
    const result=await post('publication',{taskId,intent:'draft',...fields}).catch(()=>({status:'held'}));
    busy=false;
    if(question.isConnected&&current())details(result,fields);
  }
  if(needsBase)details({status:'destination'},{});
  else if(intent)void preview(intent);
  else if(!instruction){
    async function loadWatch(){
      question.replaceChildren();
      const state=await post('publication',{intent:'watch',taskId}).catch(()=>undefined);
      if(!question.isConnected||!current())return;
      if(!state){
        question.append(button('Retry monitoring','Thử theo dõi lại',()=>void loadWatch()));
        return;
      }
      if(!state.url||(!state.binding&&state.status!=='held'))return ask();
      const link=el('a','PR #'+state.url.split('/').at(-1));
      link.href=state.url;
      link.target='_blank';
      link.rel='noopener noreferrer';
      question.append(link);
      monitor(link);
    }
    void loadWatch();
  }
  else ask();
}
`;
