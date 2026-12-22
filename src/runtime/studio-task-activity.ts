export const taskActivityScript = String.raw`
const invalid='Invalid activity. Inspect current state again.';
async function readActivity(url,id,flow,headers,signal,report){
 let last=0;
 for(let attempt=0;attempt<=3;attempt++){
  if(attempt)await new Promise(resolve=>setTimeout(resolve,1000*2**(attempt-1)));
  signal.throwIfAborted();
  const connection=new AbortController();
  let timer;
  function arm(){clearTimeout(timer);timer=setTimeout(()=>connection.abort(),45000)}
  try{
   arm();
   const response=await fetch(url,{headers:{...headers,'Last-Event-ID':String(last)},signal:AbortSignal.any([signal,connection.signal])});
   if(!response.ok)throw 'Unable to read the history. Check access and try again.';
   if(!response.headers.get('content-type')?.startsWith('text/event-stream'))throw invalid;
   const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
   let buffer='';
   frames:while(true){
    const {done,value}=await reader.read();if(done)break;
    arm();buffer+=value;
    let end;
    while((end=buffer.indexOf('\n\n'))>=0){
     const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);
     if(frame.startsWith(':')&&!frame.includes('\n'))continue;
     const match=/^id: ([1-9]\d*)\ndata: (.+)$/.exec(frame);
     if(!match||frame.length>4096)throw invalid;
     let data;
     try{data=JSON.parse(match[2])}catch{throw invalid}
     if(!data||data.activityId!==id||data.workflow!==flow||data.sequence!==Number(match[1])||!Number.isSafeInteger(data.sequence)||Object.keys(data).length!==4||!['started','progress','completed','failed'].includes(data.kind))throw invalid;
     if(data.sequence<=last)continue;
     if(data.sequence!==last+1)break frames;
     last=data.sequence;signal.throwIfAborted();report(data.kind);
     if(data.kind==='completed'||data.kind==='failed')return;
    }
    if(buffer.length>4096)throw invalid;
   }
  }catch(error){if(typeof error==='string')throw error;signal.throwIfAborted()}
  finally{clearTimeout(timer);connection.abort()}
 }
 throw 'Connection interrupted. Inspect current state before trying again.';
}
`;
