// Fixed local-only image evidence; no Docker operations or mutable registry.
const preSupervisor=require('./local-bootstrap-pre-supervisor.cjs');
const IMAGE_STEPS=Object.freeze(['NONE','IMMUTABLE_LOOKUP','INSPECT_PARSE','IMAGE_COUNT','IMAGE_ID','REPODIGEST','OS','ARCH','COMPLETED','UNKNOWN']);
function validPair(last,failed){
  if(!IMAGE_STEPS.includes(last)||!IMAGE_STEPS.includes(failed))return false;
  if(last==='COMPLETED')return failed==='NONE'||failed==='UNKNOWN';
  if(failed==='NONE'||failed==='UNKNOWN')return true;
  if(last==='UNKNOWN'||failed==='COMPLETED')return false;
  return IMAGE_STEPS.indexOf(failed)===IMAGE_STEPS.indexOf(last)+1;
}
function preContainer(value){
  return value.containerCreation==='NOT_ATTEMPTED'&&value.containerCleanup==='NOT_REQUIRED'&&value.fixturePoolCleanup==='NOT_REQUIRED';
}
function validResult(value){
  // Shared by public semantic validation and the trusted failure snapshot factory.
  if(!preSupervisor.validResult(value))return false;
  const last=value.imagePrecheckLastCompletedStep,failed=value.imagePrecheckFailedStep;
  if(!validPair(last,failed))return false;
  if(last==='UNKNOWN')return value.harnessStage==='ENTRY_RESULT'&&failed==='UNKNOWN';
  if(value.harnessStage==='DOCKER_TRANSPORT')return last==='NONE'&&failed==='NONE'&&preContainer(value);
  if(['CONFIGURATION','ARTIFACT','FIXTURE'].includes(value.harnessStage))return last==='NONE'&&failed==='NONE';
  if(value.harnessStage==='IMAGE_PRECHECK')return value.harnessStatus!=='PASS'&&failed!=='NONE'&&preContainer(value);
  if(failed!=='NONE')return false;
  // NONE supports independently injected fixtures that never inspect an image.
  return last==='NONE'||last==='COMPLETED';
}
module.exports=Object.freeze({IMAGE_STEPS,validPair,validResult});
