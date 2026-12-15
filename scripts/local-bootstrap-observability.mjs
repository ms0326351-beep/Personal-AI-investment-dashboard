import imageEvidence from './local-bootstrap-image-evidence.cjs';
// Harness-only fixed vocabulary. Never retain an exception or resource identifier.
import { HARNESS_STAGES,safeCode } from './local-bootstrap-safety.mjs';
const transactions=['SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT','REFUSED'];
const phases=['NOT_COMPLETED','FIRST_VERIFIED','DUPLICATE_VERIFIED','COMPLETED'];
export const TLS_STEPS=['NONE','TEMP_CREATE','CERT_COPY','TRUST_READ','POOL_CREATE','UNKNOWN'];
const cleanupStates=['NOT_REQUIRED','NOT_PROVEN','COMPLETED','FAILED'];
function tlsEvidence(last,failed){
  if(!TLS_STEPS.includes(last)||!TLS_STEPS.includes(failed))return false;
  if(failed==='NONE'||failed==='UNKNOWN')return true;
  return last!=='UNKNOWN'&&TLS_STEPS.indexOf(failed)===TLS_STEPS.indexOf(last)+1;
}
export function createObservation(){
  let stage='CONFIGURATION',first=null,started=false,transaction=null,creation='NOT_ATTEMPTED',acceptancePhase='NOT_COMPLETED';
  let imagePrecheckLastCompletedStep='NONE',imagePrecheckFailedStep='NONE';
  let tlsLastCompletedStep='NONE',tlsFailedStep='NONE';
  return {
    image(value){
      if(!value||Object.keys(value).length!==2||!['imagePrecheckLastCompletedStep','imagePrecheckFailedStep'].every(k=>Object.hasOwn(value,k))||
        !imageEvidence.validPair(value.imagePrecheckLastCompletedStep,value.imagePrecheckFailedStep)||
        imageEvidence.IMAGE_STEPS.indexOf(value.imagePrecheckLastCompletedStep)<imageEvidence.IMAGE_STEPS.indexOf(imagePrecheckLastCompletedStep)||imagePrecheckFailedStep!=='NONE')throw Error('Invalid image evidence');
      imagePrecheckLastCompletedStep=value.imagePrecheckLastCompletedStep;imagePrecheckFailedStep=value.imagePrecheckFailedStep;
    },
    tls(value){
      if(!value||Object.keys(value).length!==2||!['tlsLastCompletedStep','tlsFailedStep'].every(k=>Object.hasOwn(value,k))||!tlsEvidence(value.tlsLastCompletedStep,value.tlsFailedStep)||
        TLS_STEPS.indexOf(value.tlsLastCompletedStep)<TLS_STEPS.indexOf(tlsLastCompletedStep)||tlsFailedStep!=='NONE')throw Error('Invalid TLS evidence');
      tlsLastCompletedStep=value.tlsLastCompletedStep;tlsFailedStep=value.tlsFailedStep;
    },
    step(value){if(!HARNESS_STAGES.has(value))throw Error('Invalid harness stage');stage=value;},
    container(value){if(!['ATTEMPTED_ID_UNPROVEN','ID_RETURNED','OWNERSHIP_PROVEN'].includes(value))throw Error('Invalid container state');creation=value;},
    starting(){stage='SUPERVISOR_START';started=true;},
    observed(value){if(transactions.includes(value?.status))transaction=value.status;},
    accepted(value){
      if(phases.indexOf(value)!==phases.indexOf(acceptancePhase)+1)throw Error('Invalid acceptance transition');
      if(!started||creation!=='OWNERSHIP_PROVEN'||(value==='FIRST_VERIFIED'?transaction!=='SUCCESS_COMMITTED':transaction!=='FAILED_ROLLED_BACK'))throw Error('Missing acceptance evidence');
      acceptancePhase=value;
    },
    fail(value,error){if(!first&&value==='IMAGE_PRECHECK'&&imagePrecheckFailedStep==='NONE'){imagePrecheckFailedStep='UNKNOWN';}if(!first)first={stage:HARNESS_STAGES.has(value)?value:stage,code:safeCode(error)};},
    result(cleanupStatus='NOT_REQUIRED',containerCleanup='NOT_REQUIRED',tlsCleanup='NOT_REQUIRED',fixturePoolCleanup='NOT_REQUIRED'){
      const value={harnessStatus:first?(started?'FAIL':'ISOLATION_NOT_PROVEN'):'PASS',harnessStage:first?.stage??null,
        validatedErrorCode:first?.code??null,bootstrapExecution:transaction?'TERMINAL_RESULT_OBSERVED':started?'STARTED_UNPROVEN':'NOT_STARTED',
        executionCount:started?'UNKNOWN':0,observedTransactionStatus:transaction,cleanupStatus,containerCreation:creation,containerCleanup,acceptancePhase,
        tlsLastCompletedStep,tlsFailedStep,tlsCleanup,fixturePoolCleanup,imagePrecheckLastCompletedStep,imagePrecheckFailedStep};
      if(!first&&!passInvariant(value))return {...value,harnessStatus:'FAIL',harnessStage:'ACCEPTANCE_RESULT',validatedErrorCode:'UNCLASSIFIED'};
      return value;
    },
  };
}
export function passInvariant(value){
  return value.harnessStatus==='PASS'&&value.harnessStage===null&&value.validatedErrorCode===null&&
    value.bootstrapExecution==='TERMINAL_RESULT_OBSERVED'&&value.executionCount==='UNKNOWN'&&
    value.observedTransactionStatus==='FAILED_ROLLED_BACK'&&value.containerCreation==='OWNERSHIP_PROVEN'&&
    value.acceptancePhase==='COMPLETED'&&value.cleanupStatus==='COMPLETED'&&value.containerCleanup==='COMPLETED';
}
export function validateHarnessConsistency(value){
  if(!imageEvidence.validResult(value))return false;
  if(!tlsEvidence(value.tlsLastCompletedStep,value.tlsFailedStep))return false;
  const resources=[value.containerCleanup,value.tlsCleanup,value.fixturePoolCleanup];
  if(resources.includes('FAILED')&&value.cleanupStatus!=='FAILED')return false;
  if(resources.includes('NOT_PROVEN')&&['NOT_REQUIRED','COMPLETED'].includes(value.cleanupStatus))return false;
  if(value.cleanupStatus==='NOT_REQUIRED'&&resources.some(v=>v!=='NOT_REQUIRED'))return false;
  if(value.harnessStatus==='PASS'&&value.tlsFailedStep!=='NONE')return false;
  if(value.containerCreation!=='NOT_ATTEMPTED'&&value.containerCleanup==='NOT_REQUIRED')return false;
  if(!['NONE','UNKNOWN'].includes(value.tlsLastCompletedStep)&&value.tlsCleanup==='NOT_REQUIRED')return false;
  if(value.bootstrapExecution==='NOT_STARTED'){
    if(value.executionCount!==0||value.observedTransactionStatus!==null||value.acceptancePhase!=='NOT_COMPLETED')return false;
  }else if(value.executionCount!=='UNKNOWN')return false;
  if((value.bootstrapExecution==='TERMINAL_RESULT_OBSERVED')!==(value.observedTransactionStatus!==null))return false;
  if(value.containerCreation==='UNKNOWN')return value.harnessStatus==='FAIL'&&value.harnessStage==='ENTRY_RESULT'&&
    value.bootstrapExecution==='STARTED_UNPROVEN'&&value.acceptancePhase==='UNKNOWN'&&value.containerCleanup==='NOT_PROVEN'&&
    ['PARTIAL','FAILED'].includes(value.cleanupStatus)&&value.validatedErrorCode!==null;
  if(value.acceptancePhase==='UNKNOWN')return false;
  if(value.containerCreation==='NOT_ATTEMPTED'){
    if(value.bootstrapExecution!=='NOT_STARTED'||value.containerCleanup!=='NOT_REQUIRED')return false;
    if(!['CONFIGURATION','ARTIFACT','FIXTURE','TLS_SETUP','DOCKER_TRANSPORT','IMAGE_PRECHECK','SIGNAL','CLEANUP','ACCEPTANCE_RESULT'].includes(value.harnessStage))return false;
  }
  if(value.containerCreation==='ATTEMPTED_ID_UNPROVEN'&&value.containerCleanup!=='NOT_PROVEN')return false;
  if(value.bootstrapExecution!=='NOT_STARTED'&&value.containerCreation!=='OWNERSHIP_PROVEN')return false;
  if(value.acceptancePhase!=='NOT_COMPLETED'&&value.bootstrapExecution!=='TERMINAL_RESULT_OBSERVED')return false;
  if(['DUPLICATE_VERIFIED','COMPLETED'].includes(value.acceptancePhase)&&value.observedTransactionStatus!=='FAILED_ROLLED_BACK')return false;
  if(value.harnessStatus==='ISOLATION_NOT_PROVEN'&&value.bootstrapExecution!=='NOT_STARTED')return false;
  return value.harnessStatus==='PASS'?passInvariant(value):value.harnessStage!==null&&value.validatedErrorCode!==null;
}
export function validateHarnessShape(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const fields=['harnessStatus','harnessStage','validatedErrorCode','bootstrapExecution','executionCount','observedTransactionStatus','cleanupStatus','containerCreation','containerCleanup','acceptancePhase',
    'tlsLastCompletedStep','tlsFailedStep','tlsCleanup','fixturePoolCleanup','imagePrecheckLastCompletedStep','imagePrecheckFailedStep'];
  return Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k))&&
    ['PASS','FAIL','ISOLATION_NOT_PROVEN'].includes(value.harnessStatus)&&
    (value.harnessStage===null||HARNESS_STAGES.has(value.harnessStage))&&
    (value.validatedErrorCode===null||value.validatedErrorCode==='UNCLASSIFIED'||safeCode({code:value.validatedErrorCode})===value.validatedErrorCode)&&
    ['NOT_STARTED','STARTED_UNPROVEN','TERMINAL_RESULT_OBSERVED'].includes(value.bootstrapExecution)&&
    (value.executionCount==='UNKNOWN'||value.executionCount===0)&&
    (value.observedTransactionStatus===null||transactions.includes(value.observedTransactionStatus))&&
    ['NOT_REQUIRED','COMPLETED','PARTIAL','FAILED'].includes(value.cleanupStatus)&&
    ['NOT_ATTEMPTED','ATTEMPTED_ID_UNPROVEN','ID_RETURNED','OWNERSHIP_PROVEN','UNKNOWN'].includes(value.containerCreation)&&
    ['NOT_REQUIRED','NOT_PROVEN','COMPLETED','FAILED'].includes(value.containerCleanup)&&
    [...phases,'UNKNOWN'].includes(value.acceptancePhase)&&tlsEvidence(value.tlsLastCompletedStep,value.tlsFailedStep)&&
    cleanupStates.includes(value.tlsCleanup)&&cleanupStates.includes(value.fixturePoolCleanup)&&imageEvidence.validPair(value.imagePrecheckLastCompletedStep,value.imagePrecheckFailedStep);
}
export function validateHarnessResult(value){return validateHarnessShape(value)&&validateHarnessConsistency(value);}
export function missingChildResult(){
  return {harnessStatus:'FAIL',harnessStage:'ENTRY_RESULT',validatedErrorCode:'UNCLASSIFIED',bootstrapExecution:'STARTED_UNPROVEN',
    executionCount:'UNKNOWN',observedTransactionStatus:null,cleanupStatus:'PARTIAL',containerCreation:'UNKNOWN',containerCleanup:'NOT_PROVEN',acceptancePhase:'UNKNOWN',
    tlsLastCompletedStep:'UNKNOWN',tlsFailedStep:'UNKNOWN',tlsCleanup:'NOT_PROVEN',fixturePoolCleanup:'NOT_PROVEN',imagePrecheckLastCompletedStep:'UNKNOWN',imagePrecheckFailedStep:'UNKNOWN'};
}
