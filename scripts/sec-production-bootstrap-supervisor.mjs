// Operator boundary: Node built-ins only. Never forwards worker stdout/stderr.
import { fork } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const CLEANUP_DEADLINE_MS=15000;
export const OUTPUT_DEADLINE_MS=15000;
const stages=new Set(['CONNECT','BEGIN','PREAMBLE','PRE_INSPECTION','BOOTSTRAP_SQL','POST_INSPECTION','VERIFICATION_CLASSIFICATION','COMMIT','ROLLBACK']);
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const code=v=>typeof v==='string'&&(/^[0-9A-Z]{5}$/.test(v)||['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT','UNCLASSIFIED'].includes(v));
const duration=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const elapsed=(start,now)=>{const n=now()-start;return Number.isFinite(n)?Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,Math.round(n))):0;};

export function validateTransaction(v){
  if(!exact(v,['status','verificationRequired','failureStage','validatedErrorCode','stageDurationMs']))return null;
  if(!['SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT','REFUSED'].includes(v.status))return null;
  if(v.verificationRequired!==['SUCCESS_COMMITTED','UNKNOWN_COMMIT'].includes(v.status))return null;
  if(v.failureStage!==null&&!stages.has(v.failureStage))return null;
  if(v.validatedErrorCode!==null&&!code(v.validatedErrorCode))return null;
  if(v.stageDurationMs!==null&&!duration(v.stageDurationMs))return null;
  if(v.status==='SUCCESS_COMMITTED'&&(v.failureStage!==null||v.validatedErrorCode!==null||v.stageDurationMs!==null))return null;
  if(v.status==='FAILED_ROLLED_BACK'&&(v.failureStage===null||v.validatedErrorCode===null||v.stageDurationMs===null))return null;
  if(v.failureStage!==null&&(v.validatedErrorCode===null||v.stageDurationMs===null))return null;
  if(v.status==='REFUSED'&&(v.failureStage!==null||v.stageDurationMs!==null))return null;
  return {status:v.status,verificationRequired:v.verificationRequired,failureStage:v.failureStage,
    validatedErrorCode:v.validatedErrorCode,stageDurationMs:v.stageDurationMs};
}
export function validateCleanup(v){
  if(!exact(v,['status','validatedErrorCode','durationMs'])||!duration(v.durationMs))return null;
  if(!['POOL_END_OK','POOL_END_FAILED','NOT_REQUIRED'].includes(v.status))return null;
  if(v.status==='POOL_END_FAILED'?!code(v.validatedErrorCode):v.validatedErrorCode!==null)return null;
  if(v.status==='NOT_REQUIRED'&&v.durationMs!==0)return null;
  return {status:v.status,validatedErrorCode:v.validatedErrorCode,durationMs:v.durationMs};
}
export function bootstrapExitCode(transaction,cleanup){
  if(['POOL_END_FAILED','POOL_END_TIMEOUT'].includes(cleanup.status)||transaction.status==='UNKNOWN_COMMIT')return 3;
  return transaction.status==='SUCCESS_COMMITTED'?0:transaction.status==='FAILED_ROLLED_BACK'?2:1;
}
const fallback=started=>({status:started?'UNKNOWN_COMMIT':'REFUSED',verificationRequired:started,
  failureStage:null,validatedErrorCode:'UNCLASSIFIED',stageDurationMs:null});
const noCleanup=()=>({status:'NOT_REQUIRED',validatedErrorCode:null,durationMs:0});
const spawnWorker=()=>fork(fileURLToPath(new URL('./sec-production-bootstrap.ts',import.meta.url)),['--execute'],{
  execArgv:['--conditions=react-server','--import','tsx'],silent:true,
  env:{...process.env,NODE_OPTIONS:''},
});

/** Test seams are dependency arguments only: no environment/CLI override of deadlines or worker. */
export function superviseBootstrap({spawn=spawnWorker,output=process.stdout,now=()=>performance.now(),
  schedule=setTimeout,cancel=clearTimeout,cleanupMs=CLEANUP_DEADLINE_MS,outputMs=OUTPUT_DEADLINE_MS,explicitExecute=true}={}){
  return new Promise(resolveResult=>{
    let child,executionMayStart=false,transaction=null,finished=false,cleanupTimer,cleanupStarted=0;
    const terminate=()=>{
      if(!child)return;
      try{child.kill('SIGKILL');}catch{/* Never print process errors. */}
      try{if(child.connected)child.disconnect();}catch{}
      child.stdout?.destroy();child.stderr?.destroy();child.unref?.();
    };
    const finish=(tx,cleanup)=>{
      if(finished)return;finished=true;if(cleanupTimer)cancel(cleanupTimer);
      terminate();
      const envelope={...tx,cleanup},exitCode=bootstrapExitCode(tx,cleanup);
      let flushed=false,outputTimer;
      const complete=failed=>{
        if(flushed)return;flushed=true;if(outputTimer)cancel(outputTimer);
        const release=()=>{output.removeListener('error',onError);resolveResult({exitCode:failed?3:exitCode,outputFailed:failed});};
        // Writable may emit error just after its failed write callback. Own it
        // through that turn, then remove only this invocation's listener.
        if(failed)setImmediate(release);else release();
      };
      const onError=()=>complete(true);
      output.on('error',onError);
      outputTimer=schedule(()=>complete(true),outputMs);
      try{output.write(JSON.stringify(envelope)+'\n',error=>complete(Boolean(error)));}catch{complete(true);}
    };
    const lost=()=>finish(transaction??fallback(executionMayStart),transaction?
      {status:'POOL_END_FAILED',validatedErrorCode:'UNCLASSIFIED',durationMs:elapsed(cleanupStarted,now)}:
      executionMayStart?{status:'POOL_END_FAILED',validatedErrorCode:'UNCLASSIFIED',durationMs:0}:noCleanup());
    if(!explicitExecute){finish(fallback(false),noCleanup());return;}
    try{
      child=spawn();
      // Drain without buffering, printing or persisting any worker output.
      child.stdout?.on('data',()=>{});child.stderr?.on('data',()=>{});
      child.stdout?.on('error',()=>{});child.stderr?.on('error',()=>{});
      child.on('error',lost);child.on('exit',lost);child.on('disconnect',lost);
      child.on('message',message=>{
        if(finished)return;
        try{
          if(exact(message,['type','requestId'])&&message.type==='EXECUTION_REQUEST'&&
            typeof message.requestId==='string'&&/^[a-f0-9]{32}$/.test(message.requestId)&&!executionMayStart&&!transaction){
            // Record uncertainty BEFORE sending permission. A send callback is
            // never treated as evidence that the worker received permission.
            executionMayStart=true;
            child.send({type:'EXECUTION_ALLOWED',requestId:message.requestId},error=>{if(error)lost();});return;
          }
          if(exact(message,['type','transaction'])&&['TRANSACTION','PRE_EXECUTION_REFUSAL'].includes(message.type)&&!transaction){
            const tx=validateTransaction(message.transaction);
            const proven=message.type==='PRE_EXECUTION_REFUSAL';
            if(!tx||(proven&&(!executionMayStart||tx.status!=='REFUSED'))||
              (!proven&&(!executionMayStart?tx.status!=='REFUSED':tx.status==='REFUSED'))){lost();return;}
            transaction=tx;cleanupStarted=now();
            cleanupTimer=schedule(()=>finish(transaction,{status:'POOL_END_TIMEOUT',validatedErrorCode:'ETIMEDOUT',
              durationMs:elapsed(cleanupStarted,now)}),cleanupMs);return;
          }
          if(exact(message,['type','cleanup'])&&message.type==='CLEANUP'&&transaction){
            const cleanup=validateCleanup(message.cleanup);
            if(!cleanup||(cleanup.status==='NOT_REQUIRED'&&transaction.status!=='REFUSED')){lost();return;}
            finish(transaction,cleanup);return;
          }
          lost();
        }catch{lost();}
      });
      child.send({type:'INIT',protocol:'bootstrap-supervisor-v1'},error=>{if(error)lost();});
    }catch{lost();}
  });
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const outcome=await superviseBootstrap({explicitExecute:process.argv.length===3&&process.argv[2]==='--execute'});
  process.exitCode=outcome.exitCode;
  // Only an undrainable/broken public output path forces supervisor exit.
  if(outcome.outputFailed)process.exit(3);
}
