import test from 'node:test';
import assert from 'node:assert/strict';
import api from './local-bootstrap-failure-brand.cjs';
import { failure,isHarnessFailure } from './local-bootstrap-safety.mjs';
import { withLocalOperator } from './local-bootstrap-operator.mjs';
import { createObservation } from './local-bootstrap-observability.mjs';
const make=(evidence={})=>api.createHarnessFailure('TLS_SETUP','42501','OK',null,evidence);
function report(){const o=createObservation();o.fail('TLS_SETUP');return o.result();}

test('export surface has only restricted creator and recognizer, no registry/mutator',()=>{
  assert.deepEqual(Object.keys(api).sort(),['createHarnessFailure','isHarnessFailure']);assert.ok(Object.isFrozen(api));
  for(const key of ['add','brand','register','trust','mark','failures','registry'])assert.equal(Object.hasOwn(api,key),false);
});
test('confirmed public-add bypass is impossible through every exported operation',()=>{
  const fake={code:'42501',metadata:{harnessStage:'TLS_SETUP',cleanupStatus:'OK'},cleanupStatus:'COMPLETED',containerCleanup:'COMPLETED',tlsCleanup:'COMPLETED',fixturePoolCleanup:'COMPLETED',fixtureCleanup:{pools:'OK',container:'OK',files:'OK'}};
  assert.equal(isHarnessFailure(fake),false);
  for(const operation of Object.values(api)){
    try{operation(fake);}catch(error){assert.equal(error.message,'Invalid local harness failure input');}
    assert.equal(isHarnessFailure(fake),false);
  }
  const trusted=make();assert.notEqual(trusted,fake);assert.ok(isHarnessFailure(trusted));assert.equal(isHarnessFailure(fake),false);
  const another=api.createHarnessFailure.call(fake,'TLS_SETUP','42501','OK');
  assert.notEqual(another,fake);assert.ok(isHarnessFailure(another));assert.equal(isHarnessFailure(fake),false);
});
test('factory objects, metadata and copied evidence are immutable; clones stay untrusted',()=>{
  const resources={pools:'NOT_REQUIRED',container:'OK',files:'OK'},snapshot=report();
  const trusted=make({fixtureCleanup:resources,harnessResult:snapshot});
  assert.equal(isHarnessFailure(resources),false);assert.equal(isHarnessFailure(snapshot),false);
  resources.files='FAILED';snapshot.tlsFailedStep='PRIVATE';
  assert.equal(trusted.fixtureCleanup.files,'OK');assert.equal(trusted.harnessResult.tlsFailedStep,'NONE');
  for(const value of [trusted,trusted.metadata,trusted.fixtureCleanup,trusted.harnessResult])assert.ok(Object.isFrozen(value));
  assert.throws(()=>{trusted.metadata.cleanupStatus='FAILED';},TypeError);
  assert.throws(()=>{trusted.fixtureCleanup={pools:'OK',container:'OK',files:'OK'};},TypeError);
  for(const clone of [{...trusted},Object.assign({},trusted),structuredClone(trusted)])assert.equal(isHarnessFailure(clone),false);
});
test('fabricated COMPLETED cleanup remains rejected after all public operations',async()=>{
  const fake={code:'42501',metadata:{cleanupStatus:'OK',harnessStage:'TLS_SETUP'},fixtureCleanup:{pools:'OK',container:'OK',files:'OK'}};
  for(const operation of Object.values(api))try{operation(fake);}catch{}
  let value;await assert.rejects(withLocalOperator({parent:{},create:async(_env,o)=>{
    o.onStage('TLS_SETUP');o.onContainer('OWNERSHIP_PROVEN');o.onTlsStep({tlsLastCompletedStep:'TEMP_CREATE',tlsFailedStep:'CERT_COPY'});throw fake;
  },report:v=>{value=v;}},async()=>assert.fail('No execution')));
  assert.equal(isHarnessFailure(fake),false);assert.equal(value.cleanupStatus,'PARTIAL');
  assert.equal(value.containerCleanup,'NOT_PROVEN');assert.equal(value.tlsCleanup,'NOT_PROVEN');
  assert.equal(value.observedTransactionStatus,null);assert.equal(value.executionCount,0);
});
for(const invalid of [null,[],new Date(),new Error('PRIVATE'),Object.create({fixtureCleanup:{pools:'OK',container:'OK',files:'OK'}}),
  {unknown:'PRIVATE'},{fixtureCleanup:{pools:'OK',container:'PRIVATE',files:'OK'}},{resourceCleanup:{pools:'OK',container:'OK',files:'OK',extra:'PRIVATE'}}])
  test('factory rejects unsupported evidence / '+String(invalid===null?'null':Array.isArray(invalid)?'array':Object.prototype.toString.call(invalid)),()=>assert.throws(()=>make(invalid),/Invalid local harness failure input/));
test('getters, symbols and non-plain nested evidence are rejected without reading values',()=>{
  let reads=0;const evidence={};Object.defineProperty(evidence,'fixtureCleanup',{enumerable:true,get(){reads++;throw Error('PRIVATE');}});
  assert.throws(()=>make(evidence),/Invalid local harness failure input/);assert.equal(reads,0);
  assert.throws(()=>make({[Symbol('private')]:1}),/Invalid local harness failure input/);
  assert.throws(()=>make({fixtureCleanup:Object.create({pools:'OK',container:'OK',files:'OK'})}),/Invalid local harness failure input/);
});
for(const [field,value] of Object.entries({harnessStage:'PRIVATE',validatedErrorCode:'PRIVATE',bootstrapExecution:'PRIVATE',executionCount:3,
  observedTransactionStatus:'PRIVATE',containerCreation:'PRIVATE',acceptancePhase:'PRIVATE',cleanupStatus:'PRIVATE',containerCleanup:'PRIVATE',
  tlsCleanup:'PRIVATE',fixturePoolCleanup:'PRIVATE',tlsLastCompletedStep:'PRIVATE',tlsFailedStep:'PRIVATE'}))test('closed harness evidence rejects '+field,()=>{
  assert.throws(()=>make({harnessResult:{...report(),[field]:value}}),/Invalid local harness failure input/);
});
test('factory rejects existing objects, invalid primitives/transaction shapes and unknown fields',()=>{
  for(const args of [[{}],['PRIVATE','42501','OK'],['TLS_SETUP','PRIVATE','OK'],['TLS_SETUP','42501','COMPLETED'],
    ['TLS_SETUP','42501','OK',{status:'PRIVATE'}],['TLS_SETUP','42501','OK',{status:'SUCCESS_COMMITTED',extra:'PRIVATE'}],
    ['TLS_SETUP','42501','OK',null,{harnessResult:{...report(),extra:'PRIVATE'}}],['TLS_SETUP','42501','OK',null,{},'PRIVATE']])
    assert.throws(()=>api.createHarnessFailure(...args),/Invalid local harness failure input/);
  const e=failure('TLS_SETUP',{code:'42501',message:'PRIVATE',stack:'PRIVATE'},'OK');
  assert.ok(isHarnessFailure(e));assert.ok(!JSON.stringify(e).includes('PRIVATE'));assert.equal(e.stack,undefined);
});

test('image evidence is validated, copied, frozen and not a new trust surface',()=>{
  const o=createObservation();o.fail('IMAGE_PRECHECK');const snapshot=o.result('COMPLETED');
  const e=api.createHarnessFailure('IMAGE_PRECHECK','UNCLASSIFIED','OK',null,{harnessResult:snapshot});
  snapshot.imagePrecheckFailedStep='PRIVATE';assert.equal(e.harnessResult.imagePrecheckFailedStep,'UNKNOWN');assert.ok(Object.isFrozen(e.harnessResult));
  assert.equal(isHarnessFailure(snapshot),false);
  for(const patch of [{imagePrecheckFailedStep:'NONE'},{imagePrecheckFailedStep:'PRIVATE'},{imagePrecheckLastCompletedStep:'PRIVATE'},{imagePrecheckLastCompletedStep:'COMPLETED',imagePrecheckFailedStep:'ARCH'}])
    assert.throws(()=>api.createHarnessFailure('IMAGE_PRECHECK','UNCLASSIFIED','OK',null,{harnessResult:{...e.harnessResult,...patch}}),/Invalid local harness failure input/);
});
