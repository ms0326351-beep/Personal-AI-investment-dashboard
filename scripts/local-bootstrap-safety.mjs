// Harness-only controls. No application/Bootstrap execution imports.
import { spawn,execFile } from 'node:child_process';
import failureFactory from './local-bootstrap-failure-brand.cjs';
export const CLEANUP_MS=15000; // Same scale as the reviewed supervisor cleanup bound.
export const HARNESS_STAGES=new Set(['CONFIGURATION','ARTIFACT','FIXTURE','PREFLIGHT','SUPERVISOR','VERIFICATION','DEFAULT_PRIVILEGES','DUPLICATE','SIGNAL','CLEANUP',
  'DOCKER_TRANSPORT','IMAGE_PRECHECK','CONTAINER_CREATE','CONTAINER_IDENTITY','TLS_SETUP','POSTGRES_READINESS','PG18_VERSION',
  'FIXTURE_PROVISIONING','LOCAL_TARGET_PREFLIGHT','BLANK_STATE_PREFLIGHT','CHILD_ENV_BUILD','SUPERVISOR_START','SUPERVISOR_RESULT','ENTRY_RESULT','ACCEPTANCE_RESULT']);
const stages=HARNESS_STAGES;
export const isHarnessFailure=value=>failureFactory.isHarnessFailure(value);
export function safeCode(error){
  try{const c=error?.code;if(typeof c==='string'&&(/^[0-9A-Z]{5}$/.test(c)||['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(c)))return c;}catch{}
  return 'UNCLASSIFIED';
}
export function failure(stage,error,cleanup='NOT_RUN',transaction=null,evidence={}){
  // Only error.code is read. The singleton validates and snapshots every retained field.
  return failureFactory.createHarnessFailure(stages.has(stage)?stage:'CONFIGURATION',safeCode(error),
    ['OK','FAILED','NOT_RUN'].includes(cleanup)?cleanup:'FAILED',transaction,evidence);
}
export function checkSignal(signal){if(signal?.aborted)throw failure('SIGNAL');}
export async function bounded(work,ms=CLEANUP_MS){
  let timer;try{return await Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Object.assign(new Error(),{code:'ETIMEDOUT'})),ms);
  })]);}finally{clearTimeout(timer);}
}
export function validateTransport(host){
  if(['npipe:////./pipe/docker_engine','npipe:////./pipe/dockerDesktopLinuxEngine'].includes(host))return host;
  if(typeof host==='string'&&(/^unix:\/\/\/(?:var\/run|run)\/docker\.sock$/.test(host)||/^unix:\/\/\/run\/user\/[0-9]+\/docker\.sock$/.test(host)))return host;
  throw failure('FIXTURE');
}
export function execLocal(file,args,env,ms=15000){
  return new Promise((resolve,reject)=>execFile(file,args,{env,encoding:'utf8',timeout:ms,maxBuffer:65536,windowsHide:true},(error,stdout)=>{
    if(error)reject(failure('FIXTURE',error));else resolve(stdout.trim());
  }));
}
// This class is private. An instance can be obtained only by spawning a child
// through spawnOwnedProcess(), never by presenting a numeric PID or old PGID.
class OwnedProcess {
  #child;#pid;#platform;#detached;#spawnSucceeded=false;#exitObserved=false;#closeObserved=false;
  #exitCode=null;#signalCode=null;#errorObserved=false;#attempted=false;#completed=false;#disposed=false;
  #waiters=new Set();
  #onSpawn;#onExit;#onClose;#onError;
  constructor(child,platform,detached){
    this.#child=child;this.#pid=child.pid;this.#platform=platform;this.#detached=detached;
    this.#onSpawn=()=>{this.#spawnSucceeded=Number.isInteger(this.#pid)&&this.#pid>0&&child.pid===this.#pid;};
    this.#onExit=(code,signal)=>{this.#exitObserved=true;this.#exitCode=code;this.#signalCode=signal;};
    this.#onClose=(code,signal)=>{this.#closeObserved=true;this.#exitCode=code;this.#signalCode=signal;};
    this.#onError=()=>{this.#errorObserved=true;};
    child.on('spawn',this.#onSpawn);child.on('exit',this.#onExit);child.on('close',this.#onClose);child.on('error',this.#onError);
  }
  snapshot(){return {spawnedPid:this.#pid,spawnSucceeded:this.#spawnSucceeded,exitObserved:this.#exitObserved,
    closeObserved:this.#closeObserved,exitCode:this.#exitCode,signalCode:this.#signalCode,
    detachedGroupCreated:this.#detached,terminationAttempted:this.#attempted,terminationCompleted:this.#completed,disposed:this.#disposed};}
  gate(platform=this.#platform){
    let reason=null;
    if(this.#disposed)reason='DISPOSED';
    else if(platform!==this.#platform)reason='NOT_OWNED';
    else if(this.#exitObserved)reason='EXITED';
    else if(this.#closeObserved)reason='CLOSED';
    else if(!this.#spawnSucceeded||this.#errorObserved)reason='SPAWN_NOT_PROVEN';
    else if(!Number.isInteger(this.#pid)||this.#pid<=0||this.#child.pid!==this.#pid)reason='PID_CHANGED';
    else if(this.#child.exitCode!==null||this.#child.signalCode!==null)reason='EXIT_STATUS_PRESENT';
    else if(this.#attempted||this.#completed)reason='ALREADY_ATTEMPTED';
    else if(platform!=='win32'&&!this.#detached)reason='GROUP_NOT_OWNED';
    return reason?{allowed:false,status:'REFUSED',reason}:{allowed:true};
  }
  async force({platform=this.#platform,kill=process.kill,exec=execLocal,env={}}={}){
    const initial=this.gate(platform);if(!initial.allowed)return initial;
    // bounded schedules work asynchronously: ALWAYS run the gate again inside
    // that final callback, after any intervening exit event / state change.
    return bounded(async()=>{
      const fresh=this.gate(platform);if(!fresh.allowed)return fresh;
      this.#attempted=true;
      try{
        // No await occurs between the final gate and issuing the action.
        if(platform==='win32')await exec('taskkill',['/PID',String(this.#pid),'/T','/F'],env,CLEANUP_MS);
        else kill(-this.#pid,'SIGKILL');
        this.#completed=true;return {status:'ATTEMPTED'};
      }catch(error){throw failure('CLEANUP',error);}
    });
  }
  async wait(kind,ms){
    if(this.#disposed)throw failure('CLEANUP');
    const observed=()=>kind==='close'?this.#closeObserved:this.#exitObserved||this.#closeObserved;
    if(observed())return;
    let timer,onExit,onClose,cancelWait;
    try{await new Promise((resolve,reject)=>{
      onExit=()=>{if(kind!=='close')resolve();};onClose=()=>resolve();
      this.#child.on('exit',onExit);this.#child.on('close',onClose);
      cancelWait=()=>{clearTimeout(timer);this.#child.removeListener('exit',onExit);this.#child.removeListener('close',onClose);reject(failure('CLEANUP'));};this.#waiters.add(cancelWait);
      timer=setTimeout(()=>reject(Object.assign(new Error(),{code:'ETIMEDOUT'})),ms);
      if(observed())resolve();
    });}finally{clearTimeout(timer);this.#waiters.delete(cancelWait);this.#child.removeListener('exit',onExit);this.#child.removeListener('close',onClose);}
  }
  dispose(){
    this.#disposed=true;
    for(const cancel of this.#waiters)cancel();
    this.#waiters.clear();
    this.#child.removeListener('spawn',this.#onSpawn);this.#child.removeListener('exit',this.#onExit);
    this.#child.removeListener('close',this.#onClose);this.#child.removeListener('error',this.#onError);
  }
}
export function spawnOwnedProcess(file,args,env,{spawnChild=spawn,platform=process.platform}={}){
  const detached=platform!=='win32';
  const child=spawnChild(file,args,{env,stdio:['ignore','pipe','pipe'],detached,windowsHide:true});
  return {child,lifecycle:new OwnedProcess(child,platform,detached)};
}
export async function terminateTree(lifecycle,options={}){
  if(!(lifecycle instanceof OwnedProcess))return {status:'REFUSED',reason:'NOT_OWNED'};
  return lifecycle.force(options);
}
export async function gracefulStop(lifecycle,{requestStop,graceMs=90000,terminate=terminateTree,...options}){
  if(!(lifecycle instanceof OwnedProcess))return {status:'REFUSED',reason:'NOT_OWNED'};
  await requestStop();
  const initial=lifecycle.gate();if(!initial.allowed)return initial;
  try{await lifecycle.wait('exit-or-close',graceMs);}catch{}
  // Never reuse the liveness decision from before the grace period.
  const fresh=lifecycle.gate();if(!fresh.allowed)return fresh;
  return terminate(lifecycle,options);
}
/** Async so SIGINT/SIGTERM can initiate cleanup while the child is running. */
export function captureProcess(file,args,env,{signal,timeoutMs=120000,spawnChild=spawn,terminate=terminateTree,platform=process.platform,terminationMs=CLEANUP_MS}={}){
  checkSignal(signal);
  return new Promise((resolve,reject)=>{
    let child,lifecycle,timer,done=false,stdout='',stderr='',stopReason='UNCLASSIFIED';
    const remove=()=>{
      clearTimeout(timer);signal?.removeEventListener('abort',abort);lifecycle?.dispose();
      child?.removeListener('error',onError);child?.removeListener('close',onClose);
      child?.stdout?.removeListener('data',onStdout);child?.stderr?.removeListener('data',onStderr);
      child?.stdout?.removeListener('error',onStreamError);child?.stderr?.removeListener('error',onStreamError);
    };
    const finish=(error,status=null,exitSignal=null,captureReason='UNCLASSIFIED',spawnFailedProven=false)=>{
      if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      const snapshot=lifecycle?.snapshot();
      const closeProven=snapshot?.closeObserved===true;
      const exitEvidence=snapshot?{observed:snapshot.exitObserved||snapshot.closeObserved,status:snapshot.exitCode,signal:snapshot.signalCode}:undefined;
      remove();
      resolve({stdout,stderr,status,signal:exitSignal,error,captureReason,closeProven,spawnFailedProven,exitEvidence});
    };
    const abort=reason=>{
      if(done)return;
      stopReason=['TIMEOUT','STREAM_FAILED','OUTPUT_LIMIT'].includes(reason)?reason:'SIGNAL';
      // Stop new callbacks from completing normally; preserve bounded captured output.
      done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      let terminationResult;
      void bounded(async()=>{
        terminationResult=await terminate(lifecycle,{platform,env});
        await lifecycle.wait('close',terminationMs);
      },terminationMs*2+100).then(()=>completeStop(terminationResult,'OK'),
        ()=>completeStop(terminationResult??{status:'REFUSED',reason:'CLEANUP_NOT_PROVEN'},'NOT_PROVEN'));
    };
    const completeStop=(termination,reaping)=>{
      child?.stdout?.destroy();child?.stderr?.destroy();child?.unref?.();
      // Retain owned stream error listeners through destroy's error turn only.
      setImmediate(()=>{const snapshot=lifecycle?.snapshot(),closeProven=snapshot?.closeObserved===true;
        const exitEvidence=snapshot?{observed:snapshot.exitObserved||snapshot.closeObserved,status:snapshot.exitCode,signal:snapshot.signalCode}:undefined;
        remove();resolve({stdout,stderr,status:null,signal:null,termination,reaping,exitEvidence,
        captureReason:stopReason,closeProven,spawnFailedProven:false,
        error:failure(reaping==='NOT_PROVEN'?'CLEANUP':'SUPERVISOR',Object.assign(new Error(),{code:'ETIMEDOUT'}))});});
    };
    const onStdout=chunk=>{stdout+=chunk.toString();if(Buffer.byteLength(stdout)>65536){stdout='';abort('OUTPUT_LIMIT');}};
    const onStderr=chunk=>{stderr+=chunk.toString();if(Buffer.byteLength(stderr)>65536){stderr='';abort('OUTPUT_LIMIT');}};
    const onError=error=>{
      const failed=lifecycle?.snapshot().spawnSucceeded===false&&child?.pid===undefined;
      finish(failure('SUPERVISOR',error),null,null,failed?'SPAWN_FAILED':'UNCLASSIFIED',failed);
    };
    const onClose=(status,s)=>finish(undefined,status,s,'COMPLETED');
    const onStreamError=()=>abort('STREAM_FAILED');
    try{
      ({child,lifecycle}=spawnOwnedProcess(file,args,env,{spawnChild,platform}));
      child.stdout.on('data',onStdout);child.stderr.on('data',onStderr);
      child.stdout.on('error',onStreamError);child.stderr.on('error',onStreamError);
      child.on('error',onError);child.on('close',onClose);
      signal?.addEventListener('abort',abort,{once:true});timer=setTimeout(()=>abort('TIMEOUT'),timeoutMs);
      if(signal?.aborted)abort();
    }catch(error){remove();reject(failure('SUPERVISOR',error));}
  });
}
