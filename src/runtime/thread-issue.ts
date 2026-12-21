// A link selects the registered issue reader. The host alone owns start and action authority.
export const threadIssue = String.raw`
async function issuePost(t, body) {
 const response=await fetch('/api/conversations/issues',{
 method:'POST',headers:{'x-operator-token':token,'content-type':'application/json','x-studio-thread':'1','x-studio-selection':t.project.selection||''},
 body:JSON.stringify(body),signal:t.controller.signal,redirect:'error',cache:'no-store'
 });
 const data=await response.json();
 if(!response.ok||data.status!=='ready'){
 append(t,el('p',data.reason||tr('Issue unavailable. Check access.','Không thể mở vấn đề. Hãy kiểm tra quyền.')));
 return;
 }
 return data;
}
async function issueAction(t,action){
 const issue=t.issue;
 const reply=await issuePost(t,{url:issue.url,digest:issue.digest,action});
 if(!reply){
 t.locked=t.pending=true;
 return;
 }
 const result=reply.result;
 const card=append(t,el('section'));
 card.append(el('strong',tr('Assistant','Trợ lý')),el('p',result?.message||tr('No owner response.','Không nhận được phản hồi.')));
 if(result?.details)card.append(el('p',result.details,'talk'));
 for(const source of result?.sources||[]){
 const d=el('details');
 d.append(el('summary',source.label),el('small',issue.commit),el('pre',source.excerpt));
 card.append(d);
 }
 issue.result=result;
 t.pending=!!(result?.question||result?.actions?.length||result?.uncertain||!result);
 t.locked=t.pending&&!result?.question;
 if(result?.question)card.append(el('p',result.question));
 if(result?.outcome==='repair-offer'){
 const buttons=el('div');
 for(const option of result.actions){
 if(!['consent','cancel'].includes(option.action.choice))continue;
 const button=el('button',option.label);
 button.onclick=async()=>{
 if(t.busy||issue.result!==result||t.controller.signal.aborted)return;
 t.busy=true;
 buttons.remove();
 try{await issueAction(t,option.action)}
 catch{if(!t.controller.signal.aborted)append(t,el('p',tr('Check owner status before retrying.','Kiểm tra trạng thái trước khi thử lại.')))}
 finally{t.busy=false;if(t===current)render()}
 };
 buttons.append(button);
 }
 card.append(buttons);
 }
 if(t===current)$('feed').scrollTop=$('feed').scrollHeight;
}
async function issueSubmission(t,text){
 const project=t.project.issueProject;
 if(t.issue?.result?.question){
 await issueAction(t,{kind:'clarify',key:t.issue.key,activityId:t.issue.result.activityId,text});
 return true;
 }
 if(t.project.selection&&!/(?:https?:\/\/|github\.com\/)/i.test(text))return false;
 const match=text.match(/^(?:(please\s+)?(triage|explain|fix|phân loại|giải thích|sửa)(?:\s+only)?(?:\s+(?:this\s+)?issue)?[:\s]+)?(https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/issues\/[1-9]\d*)$/iu);
 if(!project||!match||!match[3].startsWith('https://github.com/'+project+'/issues/')){
 append(t,el('p',tr('Select the registered GitHub project and paste its exact issue link.','Chọn dự án GitHub đã đăng ký và dán đúng liên kết vấn đề.')));
 return true;
 }
 const url=match[3];
 const intent=match[2]?.toLowerCase();
 const kind=['triage','phân loại'].includes(intent)?'triage':['explain','giải thích'].includes(intent)?'explain':'start';
 const status=append(t,el('p',tr('Reading issue and comments…','Đang đọc vấn đề và bình luận…')));
 try{
 const data=await issuePost(t,{url});
 if(!data)return true;
 const report=data.report;
 if(report.project!==project||report.commit!==t.project.issueCommit||report.url!==url)throw Error();
 const d=append(t,el('details'));
 d.append(el('summary',report.title),el('p',report.body,'talk'));
 for(const comment of report.comments)d.append(el('p',comment,'talk'));
 append(t,el('small',tr('Revision ','Phiên bản ')+report.commit));
 if(!data.automatic){
 append(t,el('p',tr('No issue handler configured.','Chưa cấu hình xử lý vấn đề.')));
 return true;
 }
 delete t.question;
 const key=crypto.randomUUID();
 t.issue={key,url,digest:report.digest,commit:report.commit};
 status.textContent=tr('Checking issue evidence…','Đang kiểm tra bằng chứng…');
 await issueAction(t,{kind,key});
 return true;
 }finally{status.remove()}
}
`;
