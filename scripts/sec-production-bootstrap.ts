// Private worker. Supported operator entry: sec-production-bootstrap-supervisor.mjs.
// No application imports occur until the supervisor IPC handshake succeeds.
import { createExecutionPermissionGate } from './bootstrap-worker-permission.mjs';
async function bootstrapWorker(permission:ReturnType<typeof createExecutionPermissionGate>){
  let api:typeof import('../lib/services/postgres/bootstrapExecution')|undefined;
  let pool:ReturnType<typeof import('../lib/services/postgres/bootstrapExecution').bootstrapPool>|undefined;
  let started=false;
  let provenPreExecutionRefusal=false;
  const send=(message:unknown)=>new Promise<void>((resolve,reject)=>{
    if(!process.send||!process.connected){reject(new Error());return;}
    process.send(message as object,error=>error?reject(new Error()):resolve());
  });
  let transaction:{status:string;verificationRequired:boolean;failureStage:string|null;validatedErrorCode:string|null;stageDurationMs:number|null};
  try{
    api=await import('../lib/services/postgres/bootstrapExecution');
    const config=await api.bootstrapConfig(process.env);
    pool=api.bootstrapPool(process.env);
    await permission.request();
    permission.claim();
    started=true;
    transaction=await api.executeBootstrap(pool,config);
    provenPreExecutionRefusal=transaction.status==='REFUSED';
  }catch(error){
    transaction={status:started?'UNKNOWN_COMMIT':'REFUSED',verificationRequired:started,
      failureStage:null,validatedErrorCode:api?api.bootstrapErrorCode(error):'UNCLASSIFIED',stageDurationMs:null};
  }finally{permission.dispose();}
  await send({type:provenPreExecutionRefusal?'PRE_EXECUTION_REFUSAL':'TRANSACTION',transaction});
  let cleanup:{status:string;validatedErrorCode:string|null;durationMs:number}={status:'NOT_REQUIRED',validatedErrorCode:null,durationMs:0};
  if(pool&&api){
    const before=performance.now(),failure=await api.endBootstrapPool(pool);
    cleanup={status:failure?'POOL_END_FAILED':'POOL_END_OK',validatedErrorCode:failure?.validatedErrorCode??null,
      durationMs:api.bootstrapDurationMs(before)};
  }
  await send({type:'CLEANUP',cleanup});
  if(process.connected)process.disconnect();
}

if(!process.send||!process.connected||process.argv.length!==3||process.argv[2]!=='--execute'){
  process.stdout.write(JSON.stringify({status:'REFUSED',code:'SUPERVISOR_REQUIRED'})+'\n');
  process.exitCode=1;
}else{
  process.once('message',(message:unknown)=>{
    const m=message as {type?:unknown;protocol?:unknown}|null;
    if(!m||Object.keys(m).length!==2||m.type!=='INIT'||m.protocol!=='bootstrap-supervisor-v1'){
      process.exitCode=1;if(process.connected)process.disconnect();return;
    }
    const permission=createExecutionPermissionGate(process);
    void bootstrapWorker(permission).catch(()=>{permission.dispose();process.exitCode=3;if(process.connected)process.disconnect();});
  });
}
