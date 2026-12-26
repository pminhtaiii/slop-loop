import type { CheckPolicy, Recipe, VerificationHost, Inputs, Phase, Failure } from './task-verify-host.ts';
import type { TaskContext,Progress } from './task-save.ts';
import type { Workflow } from './task-host.ts';
import { isObj,only } from './workspace-ui-repair-request.ts';
import { containsCredential } from './project-source.ts';
import { savedFiles } from './project-snapshot.ts';
import { digest,ensure } from './task-state.ts';

function id(value:unknown):value is string {
 return typeof value==='string'&&/^[a-z0-9_.:/-]{1,160}$/iu.test(value)&&!containsCredential(value);
}
export function checkedPolicy(host:VerificationHost):CheckPolicy{
 const policy=structuredClone(host.policy);
 const {id:name,target,checks,allowUnrelated,retries,timeoutMs}=policy;
 ensure(id(name)&&id(target)&&typeof allowUnrelated==='boolean'&&Number.isSafeInteger(retries)&&retries>=0&&retries<=5&&Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=600000);
 ensure(Array.isArray(checks)&&checks.length>0&&checks.length<=16);
 for(const check of checks)ensure(isObj(check)&&only(check,['recipe','environment','dependencies','selection'])&&id(check.recipe)&&id(check.environment)&&id(check.dependencies)&&id(check.selection));
 ensure(new Set(checks.map(digest)).size===checks.length);
 return policy;
}

export function inputsFor(ctx:TaskContext,progress:Progress,state:Workflow):Inputs{
 const before=savedFiles(ctx.setup.intent.input),after=savedFiles(progress.input);
 const paths=[...new Set([...Object.keys(before),...Object.keys(after)])].sort();
 const delta=Object.fromEntries(paths.filter(path=>before[path]!==after[path]).map(path=>[path,Object.hasOwn(after,path)?after[path]:null]));
 return {taskId:ctx.location.taskId,binding:ctx.setup.intent.binding,tree:progress.tree,delta,state};
}

export interface Evidence{
 readonly phase:Phase;
 readonly identity:string;
 readonly passed:readonly string[];
 readonly failed:readonly Failure[];
}
function isFailure(value:unknown): value is Failure{
 return isObj(value)&&only(value,['test','cause'])&&id(value.test)&&id(value.cause);
}
export async function check(ctx:TaskContext,host:VerificationHost,policy:CheckPolicy,progress:Progress,inputs:Inputs,phase:Phase,recipe:Recipe):Promise<Evidence>{
 const files=savedFiles(phase==='candidate'?progress.input:ctx.setup.intent.input);
 const identity=digest([inputs,progress.commit,policy,phase,recipe]);
 ensure(await ctx.current()&&ctx.host.released===true&&host.released===true&&digest(host.policy)===digest(policy)&&host.permitted(structuredClone(inputs),phase,identity)===true);
 const signal=AbortSignal.timeout(policy.timeoutMs);
 const expiry=new Promise<undefined>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));
 const raw=structuredClone(await Promise.race([host.check({phase,identity,files,recipe:structuredClone(recipe),signal}),expiry]));
 ensure(!signal.aborted&&isObj(raw)&&only(raw,['identity','recipe','passed','failed','stable'])&&raw.identity===identity&&digest(raw.recipe)===digest(recipe)&&raw.stable===true);
 const {passed,failed}=raw;
 ensure(Array.isArray(passed)&&Array.isArray(failed)&&passed.length+failed.length>0&&passed.length+failed.length<=10000&&Array.from(passed).every(id)&&Array.from(failed).every(isFailure));
 ensure(new Set([...passed,...failed.map(item=>item.test)]).size===passed.length+failed.length);
 return {phase,identity,passed,failed};
}
