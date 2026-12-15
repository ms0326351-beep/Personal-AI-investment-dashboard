import test from 'node:test';
import assert from 'node:assert/strict';
import {createObservation,validateHarnessConsistency,validateHarnessResult} from './local-bootstrap-observability.mjs';
import api from './local-bootstrap-failure-brand.cjs';

function baseline(tlsCleanup='COMPLETED',cleanupStatus='COMPLETED'){
  const o=createObservation();
  o.tls({tlsLastCompletedStep:'TEMP_CREATE',tlsFailedStep:'NONE'});
  o.fail('DOCKER_TRANSPORT');
  return o.result(cleanupStatus,'NOT_REQUIRED',tlsCleanup,'NOT_REQUIRED');
}
const trusted=value=>api.createHarnessFailure('DOCKER_TRANSPORT','UNCLASSIFIED',value.cleanupStatus==='FAILED'?'FAILED':'OK',null,{harnessResult:value});
function rejected(value){
  assert.equal(validateHarnessConsistency(value),false);
  assert.equal(validateHarnessResult(value),false);
  assert.throws(()=>trusted(value),/Invalid local harness failure input/);
}
for(const [name,patch] of Object.entries({
  ownership:{containerCreation:'OWNERSHIP_PROVEN'},
  idReturned:{containerCreation:'ID_RETURNED'},
  containerCleanup:{containerCleanup:'COMPLETED'},
  poolCleanup:{fixturePoolCleanup:'COMPLETED'},
  started:{bootstrapExecution:'STARTED_UNPROVEN'},
  executionCount:{executionCount:'UNKNOWN'},
  transaction:{observedTransactionStatus:'SUCCESS_COMMITTED'},
  acceptance:{acceptancePhase:'FIRST_VERIFIED'},
  imageProgress:{imagePrecheckLastCompletedStep:'IMMUTABLE_LOOKUP'},
  imageFailure:{imagePrecheckFailedStep:'IMMUTABLE_LOOKUP'},
  imageUnknown:{imagePrecheckLastCompletedStep:'UNKNOWN',imagePrecheckFailedStep:'UNKNOWN'},
  // These tuples passed both validators before the correction.
  coherentContainer:{containerCreation:'OWNERSHIP_PROVEN',containerCleanup:'COMPLETED'},
  coherentTerminal:{harnessStatus:'FAIL',containerCreation:'OWNERSHIP_PROVEN',containerCleanup:'COMPLETED',bootstrapExecution:'TERMINAL_RESULT_OBSERVED',executionCount:'UNKNOWN',observedTransactionStatus:'SUCCESS_COMMITTED',acceptancePhase:'FIRST_VERIFIED'},
}))test('transport boundary rejects result and factory / '+name,()=>rejected({...baseline(),...patch}));

for(const [tlsCleanup,cleanupStatus] of [['COMPLETED','COMPLETED'],['FAILED','FAILED'],['NOT_PROVEN','PARTIAL']])
  test('transport boundary accepts independent TLS cleanup / '+tlsCleanup,()=>{
    const value=baseline(tlsCleanup,cleanupStatus);
    assert.ok(validateHarnessConsistency(value));assert.ok(validateHarnessResult(value));
    const failure=trusted(value);assert.ok(api.isHarnessFailure(failure));
    assert.equal(failure.harnessResult.imagePrecheckLastCompletedStep,'NONE');assert.equal(failure.harnessResult.imagePrecheckFailedStep,'NONE');
    assert.equal(failure.harnessResult.tlsLastCompletedStep,'TEMP_CREATE');assert.equal(failure.harnessResult.containerCleanup,'NOT_REQUIRED');assert.equal(failure.harnessResult.fixturePoolCleanup,'NOT_REQUIRED');
    assert.equal(failure.harnessResult.tlsCleanup,tlsCleanup);assert.equal(failure.harnessResult.cleanupStatus,cleanupStatus);
    assert.ok(Object.isFrozen(failure.harnessResult));assert.equal(api.isHarnessFailure(value),false);
  });
for(const tlsCleanup of ['FAILED','NOT_PROVEN'])test('transport boundary rejects false aggregate completion / '+tlsCleanup,()=>rejected(baseline(tlsCleanup,'COMPLETED')));
