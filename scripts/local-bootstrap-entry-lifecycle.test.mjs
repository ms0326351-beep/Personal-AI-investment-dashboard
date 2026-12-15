import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { writeFile,readFile,stat,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { captureProcess } from './local-bootstrap-safety.mjs';
import { createObservation } from './local-bootstrap-observability.mjs';
import { createResultControl,readControlEvidence } from './local-bootstrap-control.mjs';
import { acceptanceResult,finishAcceptanceControl,ENTRY_REASONS,childProcessOutcome,CHILD_PROCESS_OUTCOMES } from './local-bootstrap-entry-result.mjs';
const env={};for(const key of ['PATH','SystemRoot','TEMP','TMP','LOCALAPPDATA'])if(typeof process.env[key]==='string')env[key]=process.env[key];
function observation(){const o=createObservation();for(const c of ['ATTEMPTED_ID_UNPROVEN','ID_RETURNED','OWNERSHIP_PROVEN'])o.container(c);return o;}
function successful(){const o=observation();o.starting();o.observed({status:'SUCCESS_COMMITTED'});o.accepted('FIRST_VERIFIED');o.starting();o.observed({status:'FAILED_ROLLED_BACK'});o.accepted('DUPLICATE_VERIFIED');o.accepted('COMPLETED');return o.result('COMPLETED','COMPLETED');}
function fakeChild(){const c=new EventEmitter();Object.assign(c,{pid:23456,exitCode:null,signalCode:null,stdout:new PassThrough(),stderr:new PassThrough(),unref(){}});return c;}
async function removeTestControl(c){assert.equal(dirname(resolve(c.dir)),resolve(tmpdir()));assert.ok(basename(c.dir).startsWith('local-operator-control-'));await rm(c.dir,{recursive:true,force:true});}
function safeFailure(result){assert.equal(result.localOperatorStatus,'FAIL');assert.equal(result.exitCode,1);assert.ok(ENTRY_REASONS.has(result.entryResultReason));assert.ok(!JSON.stringify(result).includes('PRIVATE'));assert.equal(JSON.stringify(result).split('\n').length,1);}
test('late writer retains destination when capture settles with reaping NOT_PROVEN',async()=>{
  const control=await createResultControl();try{
    const child=fakeChild();const capture=await captureProcess('fake',[],env,{spawnChild:()=>{setImmediate(()=>child.emit('spawn'));return child;},timeoutMs:5,terminationMs:5,terminate:async()=>({status:'REFUSED',reason:'CLEANUP_NOT_PROVEN'})});
    assert.equal(capture.reaping,'NOT_PROVEN');assert.equal(capture.closeProven,false);
    const evidence=await readControlEvidence(control);const before=acceptanceResult(capture,evidence.text,{readReason:evidence.reason});let removals=0;
    const result=await finishAcceptanceControl(before,control,{capture,childRequested:true,removeDir:async()=>{removals++;}});
    assert.equal(removals,0);assert.equal(result.controlDirectoryCleanup,'PRESERVED_UNREAPED');assert.equal(result.cleanupStatus,'PARTIAL');
    assert.equal(result.entryResultReason,'CAPTURE_REAPING_NOT_PROVEN');safeFailure(result);
    assert.ok((await stat(control.dir)).isDirectory());await writeFile(join(control.dir,'result.json'),JSON.stringify(successful()),{flag:'wx'});
    assert.equal(result.observedTransactionStatus,null);assert.equal(result.executionCount,'UNKNOWN');assert.equal(result.containerCreation,'UNKNOWN');
  }finally{await removeTestControl(control);}
});
for(const nonzero of [false,true])test('real built-in-only child: consume after proven close then cleanup, nonzero='+nonzero,async()=>{
  const control=await createResultControl();try{
    const value=successful();const program=`const fs=require('node:fs/promises'),p=require('node:path');(async()=>{await fs.writeFile(p.join(p.dirname(process.env.LOCAL_OPERATOR_ABORT_FILE),'result.json'),${JSON.stringify(JSON.stringify(value))},{flag:'wx'});process.exitCode=${nonzero?7:0};})();`;
    const capture=await captureProcess(process.execPath,['-e',program],{...env,LOCAL_OPERATOR_ABORT_FILE:control.abortFile});
    assert.equal(capture.closeProven,true);assert.equal(capture.captureReason,'COMPLETED');
    const evidence=await readControlEvidence(control);assert.deepEqual(JSON.parse(evidence.text),value);
    const before=acceptanceResult(capture,evidence.text,{readReason:evidence.reason});
    assert.equal(before.childProcessOutcome,nonzero?'EXITED_NONZERO':'EXITED_ZERO');
    for(const key of Object.keys(value))assert.deepEqual(before[key],value[key]);
    const result=await finishAcceptanceControl(before,control,{capture,childRequested:true});
    assert.equal(result.controlDirectoryCleanup,'REMOVED');assert.equal(result.localOperatorStatus,nonzero?'FAIL':'PASS');
    if(nonzero){assert.equal(result.entryResultReason,'CHILD_EXIT_NONZERO');assert.equal(result.harnessStage,null);safeFailure(result);}
    await assert.rejects(stat(control.dir),e=>e.code==='ENOENT');
  }finally{await removeTestControl(control);}
});
for(const [name,text,reason] of [['missing',undefined,'RESULT_MISSING'],['zero','','RESULT_ZERO_BYTE'],['oversized',' '.repeat(4097),'RESULT_OVERSIZED'],['malformed','PRIVATE_RAW','RESULT_MALFORMED'],['truncated','{"harnessStatus":','RESULT_MALFORMED'],['schema','{}','RESULT_SCHEMA_INVALID'],['semantic',JSON.stringify({...successful(),executionCount:0}),'RESULT_SEMANTIC_INVALID']])test('fixed result reason / '+name,async()=>{
  const control=await createResultControl();try{
    if(text!==undefined)await writeFile(join(control.dir,'result.json'),text);
    const evidence=await readControlEvidence(control);const result=acceptanceResult({status:1,captureReason:'COMPLETED',closeProven:true},evidence.text,{readReason:evidence.reason});
    assert.equal(result.entryResultReason,reason);safeFailure(result);assert.equal(result.harnessStage,'ENTRY_RESULT');assert.equal(result.executionCount,'UNKNOWN');assert.equal(result.containerCreation,'UNKNOWN');
  }finally{await removeTestControl(control);}
});
test('read failure and no raw error getters or stack escape',async()=>{
  const control=await createResultControl();try{const error={code:'EACCES'};for(const key of ['message','stack','detail'])Object.defineProperty(error,key,{get(){throw Error('PRIVATE');}});
    const evidence=await readControlEvidence(control,{openFile:async()=>{throw error;}});
    const result=acceptanceResult({status:1},evidence.text,{readReason:evidence.reason});assert.equal(result.entryResultReason,'RESULT_READ_FAILED');safeFailure(result);
  }finally{await removeTestControl(control);}
});
for(const mode of ['spawn','timeout','stream','signal','output'])test('capture reason is fixed and cleanup permission follows close proof / '+mode,async()=>{
  const control=await createResultControl();try{const child=fakeChild(),controller=new AbortController();if(mode==='spawn')child.pid=undefined;
    const capture=await captureProcess('fake',[],env,{signal:controller.signal,timeoutMs:mode==='timeout'?5:1000,terminationMs:5,
      spawnChild:()=>{setImmediate(()=>{if(mode==='spawn'){child.emit('error',{code:'ENOENT',message:'PRIVATE'});return;}
        child.emit('spawn');if(mode==='stream')child.stdout.emit('error',Error('PRIVATE'));
        if(mode==='signal')controller.abort();if(mode==='output')child.stdout.write('PRIVATE'.repeat(10000));});return child;},
      terminate:async()=>{child.emit('close',null,'SIGKILL');return {status:'ATTEMPTED'};}});
    const expected={spawn:'CAPTURE_SPAWN_FAILED',timeout:'CAPTURE_TIMEOUT',stream:'CAPTURE_STREAM_FAILED',signal:'CAPTURE_SIGNAL',output:'CAPTURE_OUTPUT_LIMIT'}[mode];
    const evidence=await readControlEvidence(control);const result=await finishAcceptanceControl(acceptanceResult(capture,evidence.text,{readReason:evidence.reason}),control,{capture,childRequested:true});
    assert.equal(result.entryResultReason,expected);assert.equal(result.controlDirectoryCleanup,'REMOVED');safeFailure(result);
    assert.equal(result.childProcessOutcome,mode==='spawn'?'SPAWN_FAILED':'SIGNALED');
    assert.equal(result.bootstrapExecution,'STARTED_UNPROVEN');assert.equal(result.executionCount,'UNKNOWN');assert.equal(result.containerCreation,'UNKNOWN');
  }finally{await removeTestControl(control);}
});
for(const status of ['SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT','REFUSED'])test('preserved unreaped control cannot rewrite transaction / '+status,async()=>{
  const control=await createResultControl();try{const o=observation();o.starting();o.observed({status});o.fail('VERIFICATION',{code:'42501'});
    const value=o.result('COMPLETED','COMPLETED'),capture={status:null,error:{code:'ETIMEDOUT'},reaping:'NOT_PROVEN',captureReason:'TIMEOUT',closeProven:false};
    const report=acceptanceResult(capture,JSON.stringify(value));const result=await finishAcceptanceControl(report,control,{capture,childRequested:true});
    assert.equal(result.observedTransactionStatus,status);assert.equal(result.harnessStage,'VERIFICATION');assert.equal(result.validatedErrorCode,'42501');
    assert.equal(result.bootstrapExecution,'TERMINAL_RESULT_OBSERVED');assert.equal(result.executionCount,'UNKNOWN');assert.equal(result.containerCreation,'OWNERSHIP_PROVEN');
    assert.equal(result.controlDirectoryCleanup,'PRESERVED_UNREAPED');assert.equal(result.cleanupStatus,'PARTIAL');safeFailure(result);
  }finally{await removeTestControl(control);}
});
test('cleanup failure preserves valid child failure stage/code separately',async()=>{
  const control=await createResultControl();try{const o=createObservation();o.fail('IMAGE_PRECHECK',{code:'ETIMEDOUT'});
    const report=acceptanceResult({status:1},JSON.stringify(o.result('COMPLETED')));
    const result=await finishAcceptanceControl(report,control,{childRequested:true,capture:{closeProven:true},removeDir:async()=>{throw Error('PRIVATE');}});
    assert.equal(result.harnessStage,'IMAGE_PRECHECK');assert.equal(result.validatedErrorCode,'ETIMEDOUT');assert.equal(result.executionCount,0);
    assert.equal(result.controlDirectoryCleanup,'FAILED');assert.equal(result.cleanupStatus,'PARTIAL');safeFailure(result);
  }finally{await removeTestControl(control);}
});
test('unknown capture or NOT_PROVEN never grants cleanup even with contradictory close flag',async()=>{
  const control=await createResultControl();try{let calls=0;
    for(const capture of [undefined,{status:0},{reaping:'NOT_PROVEN',closeProven:true}]){
      const result=await finishAcceptanceControl(acceptanceResult({status:1},undefined),control,{capture,childRequested:true,removeDir:async()=>{calls++;}});
      assert.equal(result.controlDirectoryCleanup,'PRESERVED_UNREAPED');safeFailure(result);
    }assert.equal(calls,0);
  }finally{await removeTestControl(control);}
});
test('one terminal output and no raw child streams parsed',async()=>{
  const source=await readFile(new URL('./test-sec-bootstrap-operator.mjs',import.meta.url),'utf8');
  assert.equal((source.match(/console\.log\(/g)??[]).length,1);assert.ok(!source.includes('matchAll('));
  assert.ok(source.includes('finishAcceptanceControl'));
});
test('terminated-without-valid-result and unclassified capture have fixed reasons',()=>{
  for(const [capture,reason] of [[{status:null,signal:'SIGTERM',captureReason:'COMPLETED'},'CHILD_TERMINATED_BEFORE_RESULT'],[{status:null,error:{message:'PRIVATE',stack:'PRIVATE'}},'UNCLASSIFIED']]){
    const result=acceptanceResult(capture,undefined);assert.equal(result.entryResultReason,reason);safeFailure(result);
  }
});
test('cleanup-only failure after valid PASS retains transaction and reports its own reason',async()=>{
  const control=await createResultControl();try{
    const report=acceptanceResult({status:0},JSON.stringify(successful()));
    const result=await finishAcceptanceControl(report,control,{childRequested:true,capture:{closeProven:true},removeDir:async()=>{throw Error('PRIVATE');}});
    assert.equal(result.entryResultReason,'CONTROL_CLEANUP_FAILED');assert.equal(result.harnessStage,'CLEANUP');
    assert.equal(result.controlDirectoryCleanup,'FAILED');assert.equal(result.observedTransactionStatus,'FAILED_ROLLED_BACK');safeFailure(result);
  }finally{await removeTestControl(control);}
});
for(const status of [0,7])test('missing result preserves real child exit independently / '+status,async()=>{
  const control=await createResultControl();let capture;
  try{
    capture=await captureProcess(process.execPath,['-e',`process.exitCode=${status}`],env);
    const evidence=await readControlEvidence(control);
    const result=acceptanceResult(capture,evidence.text,{readReason:evidence.reason});
    assert.equal(result.entryResultReason,'RESULT_MISSING');
    assert.equal(result.childProcessOutcome,status===0?'EXITED_ZERO':'EXITED_NONZERO');
    assert.equal(result.harnessStage,'ENTRY_RESULT');assert.equal(result.observedTransactionStatus,null);
    assert.equal(result.executionCount,'UNKNOWN');assert.equal(result.localOperatorStatus,'FAIL');
  }finally{const result=await finishAcceptanceControl({},control,{childRequested:true,capture});assert.equal(result.controlDirectoryCleanup,'REMOVED');}
});
for(const [capture,expected] of [
  [{spawnFailedProven:true,error:true},'SPAWN_FAILED'],
  [{closeProven:true,status:null,signal:'SIGTERM'},'SIGNALED'],
  [{closeProven:true,status:0},'EXITED_ZERO'],
  [{closeProven:true,status:7},'EXITED_NONZERO'],
  [{error:true,captureReason:'STREAM_FAILED',reaping:'NOT_PROVEN'},'CAPTURE_FAILED'],
  [{status:0},'UNKNOWN'],[undefined,'UNKNOWN']
])test('independent outcome only uses proven lifecycle / '+expected,()=>{
  assert.equal(childProcessOutcome(capture),expected);assert.ok(CHILD_PROCESS_OUTCOMES.has(expected));
});
test('not requested means NOT_STARTED; cleanup evidence cannot invent exit',()=>{
  assert.equal(childProcessOutcome(undefined,{requested:false}),'NOT_STARTED');
  assert.equal(childProcessOutcome({reaping:'NOT_PROVEN',error:true}),'CAPTURE_FAILED');
});
test('outcome never serializes raw capture fields or reads raw exception properties',()=>{
  const error={};for(const key of ['message','stack','detail'])Object.defineProperty(error,key,{get(){throw Error('PRIVATE');}});
  const result=acceptanceResult({status:null,error,stdout:'PRIVATE',stderr:'PRIVATE',captureReason:'STREAM_FAILED'},undefined);
  assert.equal(result.childProcessOutcome,'CAPTURE_FAILED');assert.equal(result.entryResultReason,'CAPTURE_STREAM_FAILED');
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});
test('observed exit survives capture failure without changing transfer or cleanup classification',()=>{
  const capture={status:null,error:true,reaping:'NOT_PROVEN',captureReason:'TIMEOUT',closeProven:false,exitEvidence:{observed:true,status:null,signal:'SIGKILL'}};
  const result=acceptanceResult(capture,undefined);
  assert.equal(result.childProcessOutcome,'SIGNALED');assert.equal(result.entryResultReason,'CAPTURE_REAPING_NOT_PROVEN');
  assert.equal(result.observedTransactionStatus,null);assert.equal(result.executionCount,'UNKNOWN');
});
