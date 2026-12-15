import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createObservation,validateHarnessResult } from './local-bootstrap-observability.mjs';
import { acceptanceResult } from './local-bootstrap-entry-result.mjs';
import { withLocalOperator,runSupervisor } from './local-bootstrap-operator.mjs';
const target={host:'127.0.0.1',port:15432,database:'neondb',user:'neondb_owner'};
const proof={containerOwned:true,loopbackBinding:true,tmpfs:true,resolved:['127.0.0.1'],version:180006,database:'neondb',user:'neondb_owner',session:'neondb_owner',readOnly:'on',tlsAuthorized:true};
const terminal={status:'SUCCESS_COMMITTED',verificationRequired:true,failureStage:null,validatedErrorCode:null,stageDurationMs:null,cleanup:{status:'POOL_END_OK',validatedErrorCode:null,durationMs:0}};
function rig(){let report;const fixture={target,ca:'mock-local-ca',proof:async()=>proof,cleanup:async()=>{}};
  return {fixture,deps:{parent:{},create:async(_base,options)=>{for(const value of ['ATTEMPTED_ID_UNPROVEN','ID_RETURNED','OWNERSHIP_PROVEN'])options.onContainer(value);return fixture;},report:value=>{report=value;}},report:()=>report};}
test('environment construction failure proves no supervisor execution',async()=>{
  const r=rig();r.deps.environment=()=>{throw Error('PRIVATE_UUID_PASSWORD');};
  await assert.rejects(withLocalOperator(r.deps,async()=>assert.fail('Not reached')));
  assert.equal(r.report().harnessStage,'CHILD_ENV_BUILD');assert.equal(r.report().executionCount,0);assert.equal(r.report().bootstrapExecution,'NOT_STARTED');
});
test('supervisor capture failure is conservative, once, without reading raw fields',async()=>{
  const r=rig();let count=0;
  r.deps.run=(env,options)=>runSupervisor(env,{...options,capture:async()=>{count++;const error={code:'ECONNRESET'};
    for(const k of ['message','stack','stderr','detail'])Object.defineProperty(error,k,{get(){throw Error('PRIVATE');}});throw error;}});
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()));
  assert.equal(count,1);assert.equal(r.report().harnessStage,'SUPERVISOR_START');assert.equal(r.report().executionCount,'UNKNOWN');
  assert.equal(r.report().bootstrapExecution,'STARTED_UNPROVEN');assert.equal(r.report().validatedErrorCode,'ECONNRESET');
});
test('missing terminal after capture stays unknown without extra spawn',async()=>{
  const r=rig();let calls=0;r.deps.run=(env,options)=>runSupervisor(env,{...options,capture:async()=>{calls++;return {status:1,signal:null,stdout:'PRIVATE',stderr:'PRIVATE'};}});
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()));assert.equal(calls,1);
  assert.equal(r.report().harnessStage,'SUPERVISOR_RESULT');assert.equal(r.report().executionCount,'UNKNOWN');
});
test('cleanup cannot overwrite first stage/code or fabricate transaction',async()=>{
  const r=rig();r.fixture.proof=async()=>{throw {code:'42501',message:'PRIVATE'};};r.fixture.cleanup=async()=>{throw {code:'ETIMEDOUT'};};
  await assert.rejects(withLocalOperator(r.deps,async()=>{}));const v=r.report();
  assert.equal(v.harnessStage,'LOCAL_TARGET_PREFLIGHT');assert.equal(v.validatedErrorCode,'42501');assert.equal(v.cleanupStatus,'FAILED');assert.equal(v.executionCount,0);
});
test('transaction survives independent harness cleanup failure; count not invented',async()=>{
  const r=rig();r.deps.run=async()=>terminal;r.fixture.cleanup=async()=>{throw Error('PRIVATE');};
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()));const v=r.report();
  assert.equal(v.observedTransactionStatus,'SUCCESS_COMMITTED');assert.equal(v.bootstrapExecution,'TERMINAL_RESULT_OBSERVED');assert.equal(v.executionCount,'UNKNOWN');assert.equal(v.cleanupStatus,'FAILED');
});
test('one strict terminal result independent of raw TAP/stdout/stderr',async()=>{
  const o=createObservation();o.step('IMAGE_PRECHECK');o.fail('IMAGE_PRECHECK',{code:'ETIMEDOUT'});const value=o.result('COMPLETED');
  const result=acceptanceResult({status:1,stdout:'PRIVATE',stderr:'PRIVATE'},JSON.stringify(value));
  assert.equal(result.harnessStage,'IMAGE_PRECHECK');assert.equal(result.executionCount,0);assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  const source=await readFile(new URL('./test-sec-bootstrap-operator.mjs',import.meta.url),'utf8');
  assert.equal((source.match(/console\.log\(/g)??[]).length,1);assert.ok(!source.includes('matchAll('));
});
test('missing/malformed/extra-field child record fails conservatively and sanitizes',()=>{
  for(const text of [undefined,'PRIVATE','{}',JSON.stringify({...createObservation().result(),secret:'PRIVATE'})]){
    const r=acceptanceResult({status:1,error:{message:'PRIVATE'}},text);assert.equal(r.executionCount,'UNKNOWN');assert.equal(r.bootstrapExecution,'STARTED_UNPROVEN');assert.ok(!JSON.stringify(r).includes('PRIVATE'));
  }
});
test('allowlisted stage/code only and no free-form identifiers',()=>{
  const o=createObservation();assert.throws(()=>o.step('PRIVATE'));o.fail('IMAGE_PRECHECK',{code:'PRIVATE_SECRET'});
  assert.equal(o.result().validatedErrorCode,'UNCLASSIFIED');assert.ok(validateHarnessResult(o.result()));
  assert.equal(validateHarnessResult({...o.result(),harnessStage:'PRIVATE'}),false);
});
for(const stage of ['CONFIGURATION','ARTIFACT','DOCKER_TRANSPORT','TLS_SETUP','LOCAL_TARGET_PREFLIGHT','BLANK_STATE_PREFLIGHT','CHILD_ENV_BUILD'])test('pre-supervisor fixed stage '+stage+' proves zero',async()=>{
  const r=rig();r.deps.create=async(_base,options)=>{options.onStage(stage);throw {code:'ETIMEDOUT',message:'PRIVATE_PASSWORD',stack:'PRIVATE_UUID'};};
  await assert.rejects(withLocalOperator(r.deps,async()=>assert.fail('No supervisor')));
  const result=r.report();assert.equal(result.harnessStage,stage);assert.equal(result.bootstrapExecution,'NOT_STARTED');assert.equal(result.executionCount,0);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});
test('success metadata and terminal status stay separate without guessing execution count',async()=>{
  const r=rig();let count=0;r.deps.run=async()=>++count===1?terminal:{...terminal,status:'FAILED_ROLLED_BACK'};
  const result=await withLocalOperator(r.deps,async({run,accepted})=>{
    await run();accepted('FIRST_VERIFIED');await run();accepted('DUPLICATE_VERIFIED');accepted('COMPLETED');
  });
  assert.equal(count,2);assert.equal(result.harnessResult.harnessStatus,'PASS');assert.equal(result.harnessResult.observedTransactionStatus,'FAILED_ROLLED_BACK');
  assert.equal(result.harnessResult.executionCount,'UNKNOWN');assert.equal(result.harnessResult.cleanupStatus,'COMPLETED');
  assert.ok(validateHarnessResult(result.harnessResult));
});
