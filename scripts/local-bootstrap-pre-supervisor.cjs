// Local evidence only. Derived from withLocalOperator/createLocalPg18 ordering.
const PRE_SUPERVISOR_STAGES=Object.freeze(['CONFIGURATION','ARTIFACT','FIXTURE','TLS_SETUP','DOCKER_TRANSPORT','IMAGE_PRECHECK',
  'CONTAINER_CREATE','CONTAINER_IDENTITY','POSTGRES_READINESS','PG18_VERSION','FIXTURE_PROVISIONING',
  'LOCAL_TARGET_PREFLIGHT','BLANK_STATE_PREFLIGHT','CHILD_ENV_BUILD']);
// These stages do not prove execution was never requested. In particular the
// SUPERVISOR/onStart boundary can preserve prior duplicate-run transaction evidence.
const otherStages=Object.freeze(['PREFLIGHT','SUPERVISOR','VERIFICATION','DEFAULT_PRIVILEGES','DUPLICATE','SIGNAL','CLEANUP',
  'SUPERVISOR_START','SUPERVISOR_RESULT','ENTRY_RESULT','ACCEPTANCE_RESULT']);
function validResult(value){
  if(PRE_SUPERVISOR_STAGES.includes(value.harnessStage))return value.bootstrapExecution==='NOT_STARTED'&&value.executionCount===0&&
    value.observedTransactionStatus===null&&value.acceptancePhase==='NOT_COMPLETED';
  return value.harnessStage===null||otherStages.includes(value.harnessStage);
}
module.exports=Object.freeze({PRE_SUPERVISOR_STAGES,validResult});
