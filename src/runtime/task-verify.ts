import {evaluate} from './task-comparison.ts';
import { execute } from './task-events.ts';
import { save, type Progress, type TaskContext } from './task-save.ts';
import type { TaskRun } from './task-host.ts';
import type { VerificationHost } from './task-verify-host.ts';
import {checkedPolicy,inputsFor,check} from './task-evidence.ts';
import { digest,ensure } from './task-state.ts';
import { propose } from './task-commit.ts';



export async function verifyRepair(ctx:TaskContext,run:TaskRun,start:Progress,host:VerificationHost){
 const policy=checkedPolicy(host);
 const first=policy.checks[0];
 ensure(first);
 const reproduced=await check(ctx,host,policy,start,inputsFor(ctx,start,run.state()),'reproduce',first);
 ensure(reproduced.failed.some(f=>f.test===policy.target));
 let attempt=0, last=await execute(ctx,run,start);
 for(;;){
   ensure(!last.paused);
   const inputs=inputsFor(ctx,last,run.state());
   ensure(Object.keys(inputs.delta).length);
   const outcome=await evaluate(ctx,host,policy,last,inputs);
   const {results,passed,failed,unrelated,regressions}=outcome;
   const progress=await save(ctx,run,last,'verification',{});
   ensure(!progress.paused);
   if(regressions.length){
     ensure(attempt++<policy.retries&&host.repair&&host.permitted(structuredClone(inputs),'retry',digest([inputs,policy,results]))===true);
     const retry=await save(ctx,run,progress,'retry',{});
     ensure(!retry.paused&&host.released===true&&ctx.host.released===true&&await ctx.current());
     const repair=await host.repair(structuredClone(inputs),regressions);
     ensure(repair);
     last=await execute(ctx,{scope:run.scope,authorize:run.authorize.bind(run),state:run.state.bind(run),run:repair},retry);
     continue;
   }
   results.unshift(reproduced);
 const verification=await propose(ctx,host,inputs,{evidence:results,policy},{passed,failed,unrelated});
 return {status:'saved' as const,sequence:progress.sequence,verification};
 }
}
