import test from 'node:test';
import assert from 'node:assert/strict';
import preSupervisor from './local-bootstrap-pre-supervisor.cjs';
import {createObservation,validateHarnessConsistency,validateHarnessResult} from './local-bootstrap-observability.mjs';
import api from './local-bootstrap-failure-brand.cjs';
const stages=['CONFIGURATION','ARTIFACT','FIXTURE','TLS_SETUP','DOCKER_TRANSPORT','IMAGE_PRECHECK','CONTAINER_CREATE','CONTAINER_IDENTITY','POSTGRES_READINESS','PG18_VERSION','FIXTURE_PROVISIONING','LOCAL_TARGET_PREFLIGHT','BLANK_STATE_PREFLIGHT','CHILD_ENV_BUILD'];
function baseline(stage){
  const o=createObservation();let container='NOT_REQUIRED',tls='NOT_REQUIRED',pools='NOT_REQUIRED',aggregate='NOT_REQUIRED';
  if(!['CONFIGURATION','ARTIFACT','FIXTURE'].includes(stage)){
    if(stage==='TLS_SETUP')o.tls({tlsLastCompletedStep:'NONE',tlsFailedStep:'TEMP_CREATE'});
    else {o.tls({tlsLastCompletedStep:'TEMP_CREATE',tlsFailedStep:'NONE'});tls='COMPLETED';aggregate='COMPLETED';}
  }
  if(stage==='IMAGE_PRECHECK')o.image({imagePrecheckLastCompletedStep:'NONE',imagePrecheckFailedStep:'IMMUTABLE_LOOKUP'});
  if(stages.indexOf(stage)>=stages.indexOf('CONTAINER_CREATE')){
    o.image({imagePrecheckLastCompletedStep:'COMPLETED',imagePrecheckFailedStep:'NONE'});
    const creation=stage==='CONTAINER_CREATE'?'ATTEMPTED_ID_UNPROVEN':stage==='CONTAINER_IDENTITY'?'ID_RETURNED':'OWNERSHIP_PROVEN';
    o.container(creation);container=creation==='OWNERSHIP_PROVEN'?'COMPLETED':'NOT_PROVEN';aggregate=container==='NOT_PROVEN'?'PARTIAL':'COMPLETED';
    if(stages.indexOf(stage)>=stages.indexOf('PG18_VERSION')){o.tls({tlsLastCompletedStep:'POOL_CREATE',tlsFailedStep:'NONE'});pools='COMPLETED';}
  }
  o.fail(stage);return o.result(aggregate,container,tls,pools);
}
const trusted=value=>api.createHarnessFailure(value.harnessStage,'UNCLASSIFIED','NOT_RUN',null,{harnessResult:value});
function reject(value){
  assert.equal(preSupervisor.validResult(value),false);assert.equal(validateHarnessConsistency(value),false);assert.equal(validateHarnessResult(value),false);
  assert.throws(()=>trusted(value),/Invalid local harness failure input/);
}
test('source-confirmed pre-supervisor list is closed; execution boundary excluded',()=>{
  assert.deepEqual(preSupervisor.PRE_SUPERVISOR_STAGES,stages);assert.ok(Object.isFrozen(preSupervisor.PRE_SUPERVISOR_STAGES));
  assert.equal(preSupervisor.validResult({...baseline('CONFIGURATION'),harnessStage:'PRIVATE_UNKNOWN'}),false);
  assert.ok(!stages.includes('SUPERVISOR_START'));assert.ok(!stages.includes('SUPERVISOR'));
});
for(const stage of stages){
  test('pre-supervisor valid resource state / '+stage,()=>{
    const value=baseline(stage);assert.ok(preSupervisor.validResult(value));assert.ok(validateHarnessResult(value));
    const failure=trusted(value);assert.ok(api.isHarnessFailure(failure));assert.ok(Object.isFrozen(failure.harnessResult));
    assert.equal(failure.harnessResult.containerCreation,value.containerCreation);assert.equal(failure.harnessResult.tlsCleanup,value.tlsCleanup);
  });
  for(const [name,patch] of Object.entries({started:{bootstrapExecution:'STARTED_UNPROVEN'},count:{executionCount:'UNKNOWN'},transaction:{observedTransactionStatus:'SUCCESS_COMMITTED'},acceptance:{acceptancePhase:'FIRST_VERIFIED'},
    ...Object.fromEntries(['SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT','REFUSED'].map(status=>['terminal-'+status,{harnessStatus:'FAIL',bootstrapExecution:'TERMINAL_RESULT_OBSERVED',executionCount:'UNKNOWN',observedTransactionStatus:status}])),
    ...Object.fromEntries(['FIRST_VERIFIED','DUPLICATE_VERIFIED','COMPLETED'].map(phase=>['phase-'+phase,{harnessStatus:'FAIL',bootstrapExecution:'TERMINAL_RESULT_OBSERVED',executionCount:'UNKNOWN',observedTransactionStatus:'FAILED_ROLLED_BACK',acceptancePhase:phase}]))
  }))test('pre-supervisor result/factory reject / '+stage+' / '+name,()=>reject({...baseline(stage),...patch}));
}
test('later TLS_SETUP keeps owned container and applicable Pool cleanup',()=>{
  const value={...baseline('PG18_VERSION'),harnessStage:'TLS_SETUP',tlsLastCompletedStep:'TRUST_READ',tlsFailedStep:'POOL_CREATE'};
  assert.ok(validateHarnessResult(value));assert.ok(api.isHarnessFailure(trusted(value)));assert.equal(value.containerCreation,'OWNERSHIP_PROVEN');assert.equal(value.fixturePoolCleanup,'COMPLETED');
});
for(const stage of ['SUPERVISOR_START','SUPERVISOR','SUPERVISOR_RESULT','VERIFICATION','CLEANUP'])
  test('post-boundary conservative started/terminal evidence preserved / '+stage,()=>{
    for(const transaction of [null,'SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT']){
      const value={...baseline('PG18_VERSION'),harnessStatus:'FAIL',harnessStage:stage,bootstrapExecution:transaction?'TERMINAL_RESULT_OBSERVED':'STARTED_UNPROVEN',executionCount:'UNKNOWN',observedTransactionStatus:transaction};
      assert.ok(validateHarnessResult(value));assert.ok(api.isHarnessFailure(trusted(value)));
    }
  });
test('SUPERVISOR_START can retain pre-request failure evidence without forcing started',()=>{
  const value={...baseline('PG18_VERSION'),harnessStage:'SUPERVISOR_START'};
  assert.ok(validateHarnessResult(value));assert.ok(api.isHarnessFailure(trusted(value)));
});
