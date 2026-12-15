import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { createObservation,missingChildResult,validateHarnessResult,passInvariant } from './local-bootstrap-observability.mjs';
import { acceptanceResult } from './local-bootstrap-entry-result.mjs';
import { createResultControl,readControlResult } from './local-bootstrap-control.mjs';
function successful(){
  const o=createObservation();for(const v of ['ATTEMPTED_ID_UNPROVEN','ID_RETURNED','OWNERSHIP_PROVEN'])o.container(v);
  o.starting();o.observed({status:'SUCCESS_COMMITTED'});o.accepted('FIRST_VERIFIED');
  o.starting();o.observed({status:'FAILED_ROLLED_BACK'});o.accepted('DUPLICATE_VERIFIED');o.accepted('COMPLETED');
  return o.result('COMPLETED','COMPLETED');
}
function denied(value){const result=acceptanceResult({status:0},typeof value==='string'?value:JSON.stringify(value));
  assert.equal(result.localOperatorStatus,'FAIL');assert.equal(result.exitCode,1);assert.equal(result.harnessStage,'ENTRY_RESULT');
  assert.equal(result.containerCreation,'UNKNOWN');assert.equal(result.containerCleanup,'NOT_PROVEN');assert.equal(result.executionCount,'UNKNOWN');
  assert.equal(result.observedTransactionStatus,null);assert.ok(!JSON.stringify(result).includes('PRIVATE'));return result;}
async function remove(control){assert.equal(dirname(resolve(control.dir)),resolve(tmpdir()));assert.ok(basename(control.dir).startsWith('local-operator-control-'));await rm(control.dir,{recursive:true,force:true});}
test('exact real final success tuple accepted only with exit zero',()=>{
  const good=successful();assert.ok(validateHarnessResult(good));assert.ok(passInvariant(good));
  assert.equal(acceptanceResult({status:0},JSON.stringify(good)).localOperatorStatus,'PASS');
  const failure=acceptanceResult({status:1},JSON.stringify(good));assert.equal(failure.localOperatorStatus,'FAIL');assert.equal(failure.harnessStage,null);assert.equal(failure.entryResultReason,'CHILD_EXIT_NONZERO');
  assert.equal(failure.observedTransactionStatus,'FAILED_ROLLED_BACK');
});
for(const [name,patch] of Object.entries({notStarted:{bootstrapExecution:'NOT_STARTED'},zeroCount:{executionCount:0},noTransaction:{observedTransactionStatus:null},cleanupNotRequired:{cleanupStatus:'NOT_REQUIRED'},cleanupPartial:{cleanupStatus:'PARTIAL'},cleanupFailed:{cleanupStatus:'FAILED'},containerNotRemoved:{containerCleanup:'NOT_PROVEN'},unresolvedFailure:{harnessStage:'IMAGE_PRECHECK',validatedErrorCode:'UNCLASSIFIED'},incompleteFirst:{acceptancePhase:'NOT_COMPLETED'},incompleteDuplicate:{acceptancePhase:'FIRST_VERIFIED'},incompletePostDuplicate:{acceptancePhase:'DUPLICATE_VERIFIED'},onlyId:{containerCreation:'ID_RETURNED'},unknownContainer:{containerCreation:'UNKNOWN'},noAttempt:{containerCreation:'NOT_ATTEMPTED'},wrongFinalTransaction:{observedTransactionStatus:'SUCCESS_COMMITTED'}}))test('reject invalid PASS / '+name,()=>denied({...successful(),...patch}));
test('old shape-valid empty PASS is now rejected, not repaired',()=>{
  denied({harnessStatus:'PASS',harnessStage:null,validatedErrorCode:null,bootstrapExecution:'NOT_STARTED',executionCount:0,observedTransactionStatus:null,cleanupStatus:'NOT_REQUIRED',containerCreation:'NOT_ATTEMPTED',containerCleanup:'NOT_REQUIRED',acceptancePhase:'NOT_COMPLETED'});
});
test('missing result is parent ENTRY_RESULT, never invented child stage/no-attempt',()=>{
  const fallback=missingChildResult();assert.ok(validateHarnessResult(fallback));assert.equal(fallback.containerCreation,'UNKNOWN');
  assert.equal(fallback.bootstrapExecution,'STARTED_UNPROVEN');denied(undefined);
});
test('proven no-attempt failure accepted; impossible post-boundary no-attempt rejected',()=>{
  const o=createObservation();o.step('IMAGE_PRECHECK');o.fail('IMAGE_PRECHECK',{code:'ETIMEDOUT'});const result=o.result('COMPLETED','NOT_REQUIRED');
  assert.ok(validateHarnessResult(result));const actual=acceptanceResult({status:1},JSON.stringify(result));assert.equal(actual.executionCount,0);assert.equal(actual.containerCreation,'NOT_ATTEMPTED');
  assert.equal(validateHarnessResult({...result,harnessStage:'SUPERVISOR_START'}),false);
});
test('started unproven and terminal evidence require unknown counts and ownership',()=>{
  const o=createObservation();for(const v of ['ATTEMPTED_ID_UNPROVEN','ID_RETURNED','OWNERSHIP_PROVEN'])o.container(v);
  o.starting();o.fail('SUPERVISOR_START',{code:'ECONNRESET'});const value=o.result('COMPLETED','COMPLETED');
  assert.ok(validateHarnessResult(value));assert.equal(value.executionCount,'UNKNOWN');assert.equal(value.bootstrapExecution,'STARTED_UNPROVEN');
  assert.equal(validateHarnessResult({...value,executionCount:0}),false);
  assert.equal(validateHarnessResult({...value,observedTransactionStatus:'SUCCESS_COMMITTED'}),false);
});
test('ID returned does not prove ownership or permit acceptance transitions',()=>{
  const o=createObservation();o.container('ATTEMPTED_ID_UNPROVEN');o.container('ID_RETURNED');o.starting();o.observed({status:'SUCCESS_COMMITTED'});
  assert.throws(()=>o.accepted('FIRST_VERIFIED'));assert.equal(o.result().containerCreation,'ID_RETURNED');
});
test('acceptance milestones cannot be skipped or completed with wrong transaction',()=>{
  const o=createObservation();o.container('OWNERSHIP_PROVEN');o.starting();o.observed({status:'SUCCESS_COMMITTED'});
  assert.throws(()=>o.accepted('COMPLETED'));o.accepted('FIRST_VERIFIED');assert.throws(()=>o.accepted('DUPLICATE_VERIFIED'));
});
for(const [name,text] of [['zero',''],['truncated','{"harnessStatus":'],['malformed','PRIVATE_RAW'],['oversized',JSON.stringify(successful()).padEnd(4097,' ')],['extra',JSON.stringify({...successful(),secret:'PRIVATE'})],['inconsistent',JSON.stringify({...successful(),executionCount:0})]])test('bounded file / '+name,async()=>{
  const c=await createResultControl();try{await writeFile(join(c.dir,'result.json'),text);const data=await readControlResult(c);denied(data);}finally{await remove(c);}
});
test('missing file and raw read/close failure fail closed without errors or secrets',async()=>{
  const c=await createResultControl();try{
    denied(await readControlResult(c));
    denied(await readControlResult(c,{openFile:async()=>{throw {message:'PRIVATE_URL',stack:'PRIVATE'};}}));
    denied(await readControlResult(c,{openFile:async()=>({read:async()=>{throw Error('PRIVATE_BODY');},close:async()=>{throw Error('PRIVATE_PATH');}})}));
  }finally{await remove(c);}
});
test('fresh control directory per invocation; previous/outside record never consumed',async()=>{
  const old=await createResultControl(),current=await createResultControl();try{
    assert.notEqual(old.dir,current.dir);await writeFile(join(old.dir,'result.json'),JSON.stringify(successful()));
    assert.equal(acceptanceResult({status:0},await readControlResult(old)).localOperatorStatus,'PASS');
    denied(await readControlResult(current));
    let opened=false;denied(await readControlResult({...current,dir:old.dir},{openFile:async()=>{opened=true;}}));assert.equal(opened,false);
    let actualPath;await readControlResult(current,{openFile:async p=>{actualPath=p;throw Error('PRIVATE');}});
    assert.equal(actualPath,join(current.dir,'result.json'));
  }finally{await remove(old);await remove(current);}
});
test('short reads cannot admit a valid prefix of oversized data',async()=>{
  const c=await createResultControl();try{const buffer=Buffer.from(JSON.stringify(successful()).padEnd(4097,' '));let offset=0;
    const text=await readControlResult(c,{openFile:async()=>({read:async(dst,start,length)=>{const n=Math.min(11,length,buffer.length-offset);buffer.copy(dst,start,offset,offset+n);offset+=n;return {bytesRead:n};},close:async()=>{}})});
    assert.equal(offset,4097);denied(text);
  }finally{await remove(c);}
});

test('TLS evidence schema is exact and rejects false NOT_REQUIRED after acquisition',()=>{
  const o=createObservation();o.fail('TLS_SETUP');
  const value=o.result();
  assert.equal(validateHarnessResult({...value,tlsFailedStep:'PRIVATE_PATH'}),false);
  assert.equal(validateHarnessResult({...value,tlsLastCompletedStep:'TRUST_READ',tlsFailedStep:'CERT_COPY',tlsCleanup:'COMPLETED'}),false);
  assert.equal(validateHarnessResult({...value,containerCreation:'OWNERSHIP_PROVEN'}),false);
  assert.equal(validateHarnessResult({...value,tlsLastCompletedStep:'TEMP_CREATE'}),false);
  assert.equal(validateHarnessResult({...value,fixturePoolCleanup:'PRIVATE'}),false);
  assert.equal(validateHarnessResult({...value,unexpectedTlsField:'PRIVATE'}),false);
});

test('image evidence rejects contradictions and preserves unknown ENTRY_RESULT',()=>{
  const o=createObservation();o.fail('IMAGE_PRECHECK');const value=o.result('COMPLETED');
  assert.equal(value.imagePrecheckFailedStep,'UNKNOWN');assert.ok(validateHarnessResult(value));
  for(const patch of [
    {imagePrecheckFailedStep:'NONE'},
    {imagePrecheckLastCompletedStep:'COMPLETED',imagePrecheckFailedStep:'ARCH'},
    {imagePrecheckLastCompletedStep:'IMAGE_ID',imagePrecheckFailedStep:'OS'},
    {imagePrecheckLastCompletedStep:'PRIVATE'},
    {imagePrecheckFailedStep:'PRIVATE'},
    {harnessStage:'DOCKER_TRANSPORT',imagePrecheckLastCompletedStep:'COMPLETED',imagePrecheckFailedStep:'NONE'},
  ])assert.equal(validateHarnessResult({...value,...patch}),false);
  assert.ok(validateHarnessResult(missingChildResult()));
});

test('unknown failure after final image callback preserves completed milestone without PASS',()=>{
  const o=createObservation();o.image({imagePrecheckLastCompletedStep:'COMPLETED',imagePrecheckFailedStep:'NONE'});o.fail('IMAGE_PRECHECK');const value=o.result('COMPLETED');
  assert.equal(value.imagePrecheckLastCompletedStep,'COMPLETED');assert.equal(value.imagePrecheckFailedStep,'UNKNOWN');assert.notEqual(value.harnessStatus,'PASS');assert.ok(validateHarnessResult(value));
});
