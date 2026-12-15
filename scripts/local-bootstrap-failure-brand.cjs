const imageEvidence=require('./local-bootstrap-image-evidence.cjs');
// Local harness only. Native CJS cache shares this constructor/identity across
// tsx/CJS and ESM. Caller objects are never registered or retained.
const failures=new WeakSet();
const stages=new Set(['CONFIGURATION','ARTIFACT','FIXTURE','PREFLIGHT','SUPERVISOR','VERIFICATION','DEFAULT_PRIVILEGES','DUPLICATE','SIGNAL','CLEANUP',
  'DOCKER_TRANSPORT','IMAGE_PRECHECK','CONTAINER_CREATE','CONTAINER_IDENTITY','TLS_SETUP','POSTGRES_READINESS','PG18_VERSION',
  'FIXTURE_PROVISIONING','LOCAL_TARGET_PREFLIGHT','BLANK_STATE_PREFLIGHT','CHILD_ENV_BUILD','SUPERVISOR_START','SUPERVISOR_RESULT','ENTRY_RESULT','ACCEPTANCE_RESULT']);
const transactions=['SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT','REFUSED'];
const tlsSteps=['NONE','TEMP_CREATE','CERT_COPY','TRUST_READ','POOL_CREATE','UNKNOWN'];
const resourceStates=['NOT_REQUIRED','NOT_PROVEN','COMPLETED','FAILED'];
const phases=['NOT_COMPLETED','FIRST_VERIFIED','DUPLICATE_VERIFIED','COMPLETED','UNKNOWN'];
function invalid(){throw new TypeError('Invalid local harness failure input');}
function oneOf(value,allowed){if(!allowed.includes(value))invalid();return value;}
function code(value){if(typeof value!=='string'||!(/^[0-9A-Z]{5}$/.test(value)||['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT','UNCLASSIFIED'].includes(value)))invalid();return value;}
function record(value,required,optional=[]){
  if(value===null||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))invalid();
  const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
  if(keys.some(k=>typeof k!=='string'||![...required,...optional].includes(k))||required.some(k=>!Object.hasOwn(descriptors,k)))invalid();
  const out={};for(const key of keys){const d=descriptors[key];if(!Object.hasOwn(d,'value')||!d.enumerable)invalid();out[key]=d.value;}
  return out;
}
function resourceSnapshot(value){
  const out=record(value,['pools','container','files']);
  for(const key of Object.keys(out))oneOf(out[key],['OK','FAILED','NOT_REQUIRED']);
  return Object.freeze(out);
}
function nullableCode(value){return value===null?null:code(value);}
function nullableDuration(value){if(value!==null&&(!Number.isSafeInteger(value)||value<0))invalid();return value;}
function transactionSnapshot(value){
  if(value===null)return null;
  const out=record(value,['status'],['verificationRequired','failureStage','validatedErrorCode','stageDurationMs','cleanup']);
  oneOf(out.status,transactions);
  // A status-only observation is used by existing injected local test runners.
  if(Object.keys(out).length===1)return Object.freeze(out);
  if(Object.keys(out).length!==6||typeof out.verificationRequired!=='boolean')invalid();
  if(out.failureStage!==null&&!['CONNECT','BEGIN','PREAMBLE','PRE_INSPECTION','BOOTSTRAP_SQL','POST_INSPECTION','VERIFICATION_CLASSIFICATION','COMMIT','ROLLBACK'].includes(out.failureStage))invalid();
  nullableCode(out.validatedErrorCode);nullableDuration(out.stageDurationMs);
  if(out.verificationRequired!==['SUCCESS_COMMITTED','UNKNOWN_COMMIT'].includes(out.status))invalid();
  if(out.status==='SUCCESS_COMMITTED'&&(out.failureStage!==null||out.validatedErrorCode!==null||out.stageDurationMs!==null))invalid();
  if(out.status==='FAILED_ROLLED_BACK'&&(out.failureStage===null||out.validatedErrorCode===null||out.stageDurationMs===null))invalid();
  if(out.failureStage!==null&&(out.validatedErrorCode===null||out.stageDurationMs===null))invalid();
  if(out.status==='REFUSED'&&(out.failureStage!==null||out.stageDurationMs!==null))invalid();
  const cleanup=record(out.cleanup,['status','validatedErrorCode','durationMs']);
  oneOf(cleanup.status,['POOL_END_OK','POOL_END_FAILED','POOL_END_TIMEOUT','NOT_REQUIRED']);nullableCode(cleanup.validatedErrorCode);
  if(!Number.isSafeInteger(cleanup.durationMs)||cleanup.durationMs<0)invalid();
  if(['POOL_END_FAILED','POOL_END_TIMEOUT'].includes(cleanup.status)?cleanup.validatedErrorCode===null:cleanup.validatedErrorCode!==null)invalid();
  if(cleanup.status==='POOL_END_TIMEOUT'&&cleanup.validatedErrorCode!=='ETIMEDOUT')invalid();
  if(cleanup.status==='NOT_REQUIRED'&&cleanup.durationMs!==0)invalid();
  out.cleanup=Object.freeze(cleanup);return Object.freeze(out);
}
function harnessSnapshot(value){
  const out=record(value,['harnessStatus','harnessStage','validatedErrorCode','bootstrapExecution','executionCount','observedTransactionStatus','cleanupStatus',
    'containerCreation','containerCleanup','acceptancePhase','tlsLastCompletedStep','tlsFailedStep','tlsCleanup','fixturePoolCleanup','imagePrecheckLastCompletedStep','imagePrecheckFailedStep']);
  oneOf(out.harnessStatus,['PASS','FAIL','ISOLATION_NOT_PROVEN']);
  if(out.harnessStage!==null&&!stages.has(out.harnessStage))invalid();nullableCode(out.validatedErrorCode);
  oneOf(out.bootstrapExecution,['NOT_STARTED','STARTED_UNPROVEN','TERMINAL_RESULT_OBSERVED']);oneOf(out.executionCount,[0,'UNKNOWN']);
  if(out.observedTransactionStatus!==null)oneOf(out.observedTransactionStatus,transactions);
  oneOf(out.cleanupStatus,['NOT_REQUIRED','COMPLETED','PARTIAL','FAILED']);
  oneOf(out.containerCreation,['NOT_ATTEMPTED','ATTEMPTED_ID_UNPROVEN','ID_RETURNED','OWNERSHIP_PROVEN','UNKNOWN']);
  for(const key of ['containerCleanup','tlsCleanup','fixturePoolCleanup'])oneOf(out[key],resourceStates);
  oneOf(out.acceptancePhase,phases);oneOf(out.tlsLastCompletedStep,tlsSteps);oneOf(out.tlsFailedStep,tlsSteps);
  if(!['NONE','UNKNOWN'].includes(out.tlsFailedStep)&&(out.tlsLastCompletedStep==='UNKNOWN'||tlsSteps.indexOf(out.tlsFailedStep)!==tlsSteps.indexOf(out.tlsLastCompletedStep)+1))invalid();
  if(out.bootstrapExecution==='NOT_STARTED'&&(out.executionCount!==0||out.observedTransactionStatus!==null||out.acceptancePhase!=='NOT_COMPLETED'))invalid();
  if(out.bootstrapExecution!=='NOT_STARTED'&&out.executionCount!=='UNKNOWN')invalid();
  if((out.bootstrapExecution==='TERMINAL_RESULT_OBSERVED')!==(out.observedTransactionStatus!==null))invalid();
  const resources=[out.containerCleanup,out.tlsCleanup,out.fixturePoolCleanup];
  if(resources.includes('FAILED')&&out.cleanupStatus!=='FAILED')invalid();
  if(resources.includes('NOT_PROVEN')&&['NOT_REQUIRED','COMPLETED'].includes(out.cleanupStatus))invalid();
  if(out.cleanupStatus==='NOT_REQUIRED'&&resources.some(v=>v!=='NOT_REQUIRED'))invalid();
  if(out.harnessStatus==='PASS'&&out.tlsFailedStep!=='NONE')invalid();
  if(out.containerCreation!=='NOT_ATTEMPTED'&&out.containerCleanup==='NOT_REQUIRED')invalid();
  if(!['NONE','UNKNOWN'].includes(out.tlsLastCompletedStep)&&out.tlsCleanup==='NOT_REQUIRED')invalid();
  if(out.containerCreation==='UNKNOWN'){
    if(!(out.harnessStatus==='FAIL'&&out.harnessStage==='ENTRY_RESULT'&&out.bootstrapExecution==='STARTED_UNPROVEN'&&out.acceptancePhase==='UNKNOWN'&&
      out.containerCleanup==='NOT_PROVEN'&&['PARTIAL','FAILED'].includes(out.cleanupStatus)&&out.validatedErrorCode!==null))invalid();
  }else{
    if(out.acceptancePhase==='UNKNOWN')invalid();
    if(out.containerCreation==='NOT_ATTEMPTED'&&(out.bootstrapExecution!=='NOT_STARTED'||out.containerCleanup!=='NOT_REQUIRED'||
      !['CONFIGURATION','ARTIFACT','FIXTURE','TLS_SETUP','DOCKER_TRANSPORT','IMAGE_PRECHECK','SIGNAL','CLEANUP','ACCEPTANCE_RESULT'].includes(out.harnessStage)))invalid();
    if(out.containerCreation==='ATTEMPTED_ID_UNPROVEN'&&out.containerCleanup!=='NOT_PROVEN')invalid();
    if(out.bootstrapExecution!=='NOT_STARTED'&&out.containerCreation!=='OWNERSHIP_PROVEN')invalid();
    if(out.acceptancePhase!=='NOT_COMPLETED'&&out.bootstrapExecution!=='TERMINAL_RESULT_OBSERVED')invalid();
    if(['DUPLICATE_VERIFIED','COMPLETED'].includes(out.acceptancePhase)&&out.observedTransactionStatus!=='FAILED_ROLLED_BACK')invalid();
    if(out.harnessStatus==='ISOLATION_NOT_PROVEN'&&out.bootstrapExecution!=='NOT_STARTED')invalid();
    if(out.harnessStatus==='PASS'){
      if(!(out.harnessStage===null&&out.validatedErrorCode===null&&out.bootstrapExecution==='TERMINAL_RESULT_OBSERVED'&&out.executionCount==='UNKNOWN'&&
        out.observedTransactionStatus==='FAILED_ROLLED_BACK'&&out.containerCreation==='OWNERSHIP_PROVEN'&&out.acceptancePhase==='COMPLETED'&&
        out.cleanupStatus==='COMPLETED'&&out.containerCleanup==='COMPLETED'))invalid();
    }else if(out.harnessStage===null||out.validatedErrorCode===null)invalid();
  }
  if(!imageEvidence.validResult(out))invalid();
  return Object.freeze(out);
}
function createHarnessFailure(harnessStage,validatedErrorCode,cleanupStatus,transaction=null,evidence={}){
  if(arguments.length<3||arguments.length>5||!stages.has(harnessStage))invalid();
  code(validatedErrorCode);oneOf(cleanupStatus,['OK','FAILED','NOT_RUN']);
  const observedTransaction=transactionSnapshot(transaction);
  const input=record(evidence,[],['resourceCleanup','fixtureCleanup','harnessResult']),snapshots={};
  for(const key of ['resourceCleanup','fixtureCleanup'])if(Object.hasOwn(input,key))snapshots[key]=resourceSnapshot(input[key]);
  if(Object.hasOwn(input,'harnessResult'))snapshots.harnessResult=harnessSnapshot(input.harnessResult);
  const metadata=Object.freeze({harnessStage,validatedErrorCode,classification:'LOCAL_HARNESS_FAILED',cleanupStatus,
    bootstrapTransactionStatus:observedTransaction?.status??'NOT_OBSERVED'});
  const out=new Error(JSON.stringify(metadata));out.name='LocalHarnessFailure';out.stack=undefined;
  out.code=validatedErrorCode;out.metadata=metadata;out.observedTransaction=observedTransaction;
  for(const key of Object.keys(snapshots))out[key]=snapshots[key];
  Object.freeze(out);failures.add(out);return out;
}
function isHarnessFailure(value){return value!==null&&typeof value==='object'&&failures.has(value);}
module.exports=Object.freeze({createHarnessFailure,isHarnessFailure});
