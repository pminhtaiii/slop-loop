/** Opt-in Studio document. No report or operator credential is embedded in the page. */
export const previewPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Intent preview · Studio</title>
<style>
body{font:16px/1.55 system-ui;color:#1e293b;background:#f6f8fb;margin:0}
main{max-width:38rem;margin:6vh auto;padding:1.5rem}
header{color:#08685c;font-weight:650}h1{line-height:1.2}
input,button{font:inherit;border:1px solid #94a3b8;border-radius:8px;padding:.6rem .9rem}
input{display:block;width:100%;box-sizing:border-box;margin:.4rem 0 1rem}
button{cursor:pointer;background:#075a50;color:white}button:disabled{opacity:.5}
article{margin:1rem 0;white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:1rem;border-left:4px solid #10776b}
output{display:block;font-weight:600;margin:1rem 0}a{color:#075a50}
</style>
<main>
<header>Studio · Controlled pilot</header>
<h1>Issue intent preview</h1>
<p>Inspect a synthetic report. This preview never starts work or changes files.</p>
<label>Operator token<input type="password" autocomplete="off"></label>
<button id="preview">Preview intent</button> <button id="cancel" hidden>Cancel</button>
<article hidden></article><output aria-live="polite"></output>
<a href="/conversation">Open manual intake</a>
</main>
<script>
const input=document.querySelector('input'), start=document.querySelector('#preview'), stop=document.querySelector('#cancel'), result=document.querySelector('output'), details=document.querySelector('article');
const messages={
question:'Read-only question · Ready for repository investigation.',
'repair-candidate':'Repair candidate · Requires assessment and approval.',
assessment:'Needs bounded assessment · Check intent and missing evidence.',
unsupported:'Unsupported request · Outside the pilot scope.',
invalid:'Blocked · Invalid or unavailable decision response.',
denied:'Blocked · Disclosure denied.',
budget:'Blocked · Provider limit reached.',
timeout:'Blocked · Decision timed out.',
cancelled:'Cancelled · No work started.'
};
const idempotencyKey=crypto.randomUUID();
start.onclick=async()=>{
start.disabled=input.disabled=true;
details.hidden=true;details.textContent='';result.textContent='Checking report…';
const headers={'x-operator-token':input.value,'content-type':'application/json'};
async function request(body){
const response=await fetch('/api/conversations/preview',{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})});
if(!response.ok)throw Error('unavailable');
return response.json();
}
try{
const {binding,report}=await request();
details.textContent=[report.project+' #'+report.issueId+' · '+report.revision,report.text,...report.comments.map(c=>'Comment · '+c)].join('\\n\\n');
details.hidden=false;
stop.hidden=false;stop.disabled=false;
stop.onclick=()=>{stop.disabled=true;request({binding,idempotencyKey,cancel:true}).catch(()=>{result.textContent='Cancellation unconfirmed.'})};
const {recommendation}=await request({binding,idempotencyKey});
result.textContent=messages[recommendation]||messages.invalid;
}catch{result.textContent='Preview unavailable. Check access or use manual intake.'}
finally{start.disabled=input.disabled=false;stop.hidden=true}
};
</script></html>`;
