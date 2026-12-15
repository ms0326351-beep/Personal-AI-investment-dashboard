// Test-only orchestration. Never imported by the application or operator runner.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { validateTransaction, validateCleanup, bootstrapExitCode } from './sec-production-bootstrap-supervisor.mjs';
import { captureProcess,checkSignal,failure,isHarnessFailure } from './local-bootstrap-safety.mjs';
import { createObservation } from './local-bootstrap-observability.mjs';

export const FROZEN_V4='7d61d35cf4efc77e668c18f515d1783afa0885f1a822d07be69c52ad56d52fb6';
const forbidden=['DATABASE_DIRECT_URL','DB_EXPECTED_INSTANCE_ID','PRODUCTION_BOOTSTRAP_WRITE_APPROVED','BOOTSTRAP_MIGRATOR_PASSWORD','BOOTSTRAP_RUNTIME_PASSWORD'];
export function cleanEnvironment(parent){
  const env={};
  for(const key of ['PATH','SystemRoot','TEMP','TMP','LOCALAPPDATA'])if(typeof parent[key]==='string')env[key]=parent[key];
  // Never copy parent credential fields, NODE_OPTIONS, or dotenv controls.
  assert.ok(forbidden.every(key=>!Object.hasOwn(env,key)));
  assert.ok(Object.values(env).every(value=>!/(?:neon\.tech|postgres(?:ql)?:\/\/)/i.test(value)),'Local environment refused');
  return env;
}
export function proveTarget(target,proof){
  assert.equal(target.host,'127.0.0.1','Local isolation refused');
  assert.ok(Number.isInteger(target.port)&&target.port>0&&target.port<65536,'Local isolation refused');
  assert.equal(target.database,'neondb');assert.equal(target.user,'neondb_owner');
  assert.equal(proof.containerOwned,true);assert.equal(proof.loopbackBinding,true);assert.equal(proof.tmpfs,true);
  assert.deepEqual(proof.resolved,['127.0.0.1']);
  assert.equal(Math.floor(proof.version/10000),18);assert.equal(proof.database,'neondb');
  assert.equal(proof.user,'neondb_owner');assert.equal(proof.session,'neondb_owner');
  assert.equal(proof.readOnly,'on');assert.equal(proof.tlsAuthorized,true);
}
export function localEnvironment(base,target,ca){
  const env=cleanEnvironment(base),id=randomUUID();
  const migrator=randomBytes(32).toString('hex'),runtime=randomBytes(32).toString('hex');
  const url=new URL('postgresql://neondb_owner:local-disposable-only@127.0.0.1/neondb');url.port=String(target.port);
  return Object.assign(env,{NODE_ENV:'test',NODE_EXTRA_CA_CERTS:ca,DATABASE_DIRECT_URL:url.href,
    DATABASE_ENV:'production',DB_EXPECTED_DATABASE:'neondb',DB_EXPECTED_INSTANCE_ID:id,
    PRODUCTION_BOOTSTRAP_WRITE_APPROVED:`BOOTSTRAP_V4:${FROZEN_V4}:${id}`,
    BOOTSTRAP_MIGRATOR_PASSWORD:migrator,BOOTSTRAP_RUNTIME_PASSWORD:runtime,
    ...Object.fromEntries(['TARGET_ACCEPTED','UUID_STORED','ROLES_ACCEPTED','RESTORE_ACCEPTED','RECOVERY_POINT_ACCEPTED','RECOVERY_PROCEDURE_ACCEPTED'].map(key=>['BOOTSTRAP_'+key,'CONFIRMED']))});
}
export function parseTerminal(result){
  assert.ok(result.error===undefined,'Supervisor process failed');assert.ok(result.signal===null,'Supervisor terminated');
  // Never include captured output in assertion messages or test reports.
  assert.ok(result.stderr==='','Unexpected supervisor stderr');
  const lines=result.stdout.trim().split('\n');assert.equal(lines.length,1,'Expected one terminal record');
  let value;try{value=JSON.parse(lines[0]);}catch{throw Error('Invalid terminal JSON');}
  assert.ok(value&&typeof value==='object'&&!Array.isArray(value),'Invalid terminal shape');
  const keys=['status','verificationRequired','failureStage','validatedErrorCode','stageDurationMs','cleanup'];
  assert.ok(Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key)),'Invalid terminal fields');
  const {cleanup,...transaction}=value;
  assert.ok(validateTransaction(transaction),'Invalid transaction fields');assert.ok(terminalCleanup(cleanup),'Invalid cleanup fields');
  assert.ok(result.status===bootstrapExitCode(transaction,cleanup),'Incorrect supervisor exit code');
  return value;
}
function terminalCleanup(value){
  // validateCleanup is the worker-message validator; timeout is synthesized only
  // by the supervisor and is nevertheless a valid public terminal cleanup result.
  return validateCleanup(value)||value!==null&&typeof value==='object'&&Object.keys(value).length===3&&
    ['status','validatedErrorCode','durationMs'].every(key=>Object.hasOwn(value,key))&&
    value.status==='POOL_END_TIMEOUT'&&value.validatedErrorCode==='ETIMEDOUT'&&Number.isSafeInteger(value.durationMs)&&value.durationMs>=0;
}
export async function runSupervisor(env,{signal,capture=captureProcess,onStart=()=>{},onResult=()=>{}}={}){
  checkSignal(signal);
  assert.equal(createHash('sha256').update(readFileSync(new URL('../lib/services/postgres/production/PRODUCTION_BOOTSTRAP_V4.sql',import.meta.url))).digest('hex'),FROZEN_V4,'Frozen artifact mismatch');
  onStart();
  const result=await capture(process.execPath,['scripts/sec-production-bootstrap-supervisor.mjs','--execute'],env,{signal});
  onResult();
  try{return parseTerminal(result);}catch{
    // A timeout must not erase a complete validated terminal record already received.
    let observed=null;
    try{
      const candidate=JSON.parse(result.stdout.trim());const {cleanup,...tx}=candidate;
      if(validateTransaction(tx)&&terminalCleanup(cleanup)&&Object.keys(candidate).length===6)observed=parseTerminal({...result,error:undefined,signal:null,status:bootstrapExitCode(tx,cleanup)});
    }catch{}
    throw failure('SUPERVISOR_RESULT',result.error,'NOT_RUN',observed);
  }
}
export async function withLocalOperator(deps,body){
  let fixture,env,error,stage='CONFIGURATION';
  const observation=createObservation();let cleanupStatus='NOT_REQUIRED',containerCleanup='NOT_REQUIRED';
  let tlsCleanup='NOT_REQUIRED',fixturePoolCleanup='NOT_REQUIRED';
  const retainCleanup=value=>{
    if(!value||Object.keys(value).length!==3||!['pools','container','files'].every(k=>Object.hasOwn(value,k)&&['OK','FAILED','NOT_REQUIRED'].includes(value[k])))return false;
    const state=v=>v==='OK'?'COMPLETED':v;
    containerCleanup=state(value.container);tlsCleanup=state(value.files);fixturePoolCleanup=state(value.pools);
    cleanupStatus=Object.values(value).includes('FAILED')?'FAILED':Object.values(value).every(v=>v==='NOT_REQUIRED')?'NOT_REQUIRED':'COMPLETED';
    // A returned ID is not ownership proof; do not claim verified deletion from
    // an empty label lookup when the original creation outcome was ambiguous.
    if(observation.result().containerCreation==='ATTEMPTED_ID_UNPROVEN'){
      containerCleanup='NOT_PROVEN';if(cleanupStatus==='COMPLETED')cleanupStatus='PARTIAL';
    }
    return true;
  };
  const unprovenCleanup=()=>{
    const evidence=observation.result();
    if(evidence.containerCreation!=='NOT_ATTEMPTED'){containerCleanup='NOT_PROVEN';cleanupStatus='PARTIAL';}
    if(evidence.tlsLastCompletedStep!=='NONE'){tlsCleanup='NOT_PROVEN';cleanupStatus='PARTIAL';}
    if(evidence.tlsLastCompletedStep==='POOL_CREATE'||evidence.tlsFailedStep==='POOL_CREATE')fixturePoolCleanup='NOT_PROVEN';
  };
  const controller=new AbortController(),signals=deps.signals??process;
  const stop=()=>controller.abort();
  signals.on('SIGINT',stop);signals.on('SIGTERM',stop);
  deps.signal?.addEventListener('abort',stop,{once:true});
  const lifecycleTimer=setTimeout(stop,deps.lifecycleMs??240000);
  const abortPoll=deps.shouldAbort?setInterval(()=>{try{if(deps.shouldAbort())stop();}catch{stop();}},100):null;
  const record={cleanupCompleted:false,transaction:null};
  const step=value=>{checkSignal(controller.signal);observation.step(value);stage=value;};
  try{
    const base=cleanEnvironment(deps.parent);
    step('ARTIFACT');
    const bytes=await (deps.artifact??(()=>readFile(new URL('../lib/services/postgres/production/PRODUCTION_BOOTSTRAP_V4.sql',import.meta.url))))();
    assert.equal(createHash('sha256').update(bytes).digest('hex'),FROZEN_V4,'Frozen artifact mismatch');
    step('FIXTURE');fixture=await deps.create(base,{signal:controller.signal,onStage:step,onContainer:value=>observation.container(value),onTlsStep:value=>observation.tls(value),onImageStep:value=>observation.image(value)});
    // Independent runtime proof precedes creating any production-mode environment.
    step('LOCAL_TARGET_PREFLIGHT');const proof=await fixture.proof();
    step('LOCAL_TARGET_PREFLIGHT');proveTarget(fixture.target,proof);
    checkSignal(controller.signal);
    step('CHILD_ENV_BUILD');env=(deps.environment??localEnvironment)(base,fixture.target,fixture.ca);
    await body({fixture,env,signal:controller.signal,step,accepted:value=>observation.accepted(value),check:()=>checkSignal(controller.signal),run:async()=>{
      step('SUPERVISOR');try{
        // Injected runners are conservatively treated as potentially started too.
        if(deps.run)observation.starting();
        const result=await (deps.run??runSupervisor)(env,{signal:controller.signal,
          onStart:()=>{step('SUPERVISOR_START');observation.starting();},onResult:()=>step('SUPERVISOR_RESULT')});
        record.transaction=result;observation.observed(result);return result;
      }catch(caught){if(isHarnessFailure(caught)&&caught.observedTransaction){record.transaction=caught.observedTransaction;observation.observed(record.transaction);}throw caught;}
    }});
  }catch(caught){
    const priorCleanup=isHarnessFailure(caught)?caught.metadata.cleanupStatus:'NOT_RUN';
    const firstStage=isHarnessFailure(caught)?caught.metadata.harnessStage:controller.signal.aborted?'SIGNAL':stage;
    error=failure(firstStage,caught,priorCleanup,record.transaction);
    observation.fail(error.metadata.harnessStage,error);
    if(!fixture&&priorCleanup!=='NOT_RUN'){
      cleanupStatus=priorCleanup==='OK'?'COMPLETED':'FAILED';
      const creation=observation.result().containerCreation;
      containerCleanup=creation==='NOT_ATTEMPTED'?'NOT_REQUIRED':creation==='ATTEMPTED_ID_UNPROVEN'?'NOT_PROVEN':priorCleanup==='OK'?'COMPLETED':'NOT_PROVEN';
    }
    if(!fixture){
      if(!(isHarnessFailure(caught)&&retainCleanup(caught.fixtureCleanup)))unprovenCleanup();
      if(priorCleanup==='FAILED')cleanupStatus='FAILED';
    }
  }finally{
    if(env)for(const key of Object.keys(env))delete env[key];
    if(fixture){try{const result=await fixture.cleanup();record.cleanupCompleted=true;cleanupStatus='COMPLETED';
      containerCleanup=observation.result().containerCreation==='NOT_ATTEMPTED'?'NOT_REQUIRED':'COMPLETED';
      if(!retainCleanup(result)){
        const tls=observation.result();if(tls.tlsLastCompletedStep!=='NONE'){unprovenCleanup();record.cleanupCompleted=false;}
      }
    }catch(caught){observation.fail('CLEANUP',caught);unprovenCleanup();cleanupStatus='FAILED';containerCleanup='NOT_PROVEN';
      if(isHarnessFailure(caught))retainCleanup(caught.resourceCleanup);cleanupStatus='FAILED';
      error=failure(error?.metadata.harnessStage??'CLEANUP',error??caught,'FAILED',record.transaction);}}
    clearTimeout(lifecycleTimer);if(abortPoll)clearInterval(abortPoll);deps.signal?.removeEventListener('abort',stop);
    signals.removeListener('SIGINT',stop);signals.removeListener('SIGTERM',stop);
  }
  record.harnessResult=observation.result(cleanupStatus,containerCleanup,tlsCleanup,fixturePoolCleanup);
  if(deps.report)await deps.report(record.harnessResult);
  if(error)throw failure(error.metadata.harnessStage,error,record.cleanupCompleted?'OK':error.metadata.cleanupStatus,record.transaction,{harnessResult:record.harnessResult});
  return record;
}
