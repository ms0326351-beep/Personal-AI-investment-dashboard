import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough,Writable } from 'node:stream';
import { fork,spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { superviseBootstrap,validateTransaction,validateCleanup,bootstrapExitCode,CLEANUP_DEADLINE_MS,OUTPUT_DEADLINE_MS } from './sec-production-bootstrap-supervisor.mjs';
import { createExecutionPermissionGate } from './bootstrap-worker-permission.mjs';

const tx=(status='SUCCESS_COMMITTED')=>({status,verificationRequired:['SUCCESS_COMMITTED','UNKNOWN_COMMIT'].includes(status),
  failureStage:status==='SUCCESS_COMMITTED'||status==='REFUSED'?null:'COMMIT',
  validatedErrorCode:status==='SUCCESS_COMMITTED'?null:status==='REFUSED'?'UNCLASSIFIED':'ECONNRESET',
  stageDurationMs:status==='SUCCESS_COMMITTED'||status==='REFUSED'?null:0});
const cleanup=(status='POOL_END_OK')=>({status,validatedErrorCode:status==='POOL_END_FAILED'?'42501':status==='POOL_END_TIMEOUT'?'ETIMEDOUT':null,durationMs:0});
function rig(outputOverride){
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.connected=true;
  let kills=0,spawns=0,text='',callback;
  child.send=(_message,cb)=>cb();child.kill=signal=>{assert.equal(signal,'SIGKILL');kills++;return true;};
  child.disconnect=()=>{child.connected=false;child.emit('disconnect');};child.unref=()=>{};
  const output=outputOverride??new Writable({write(chunk,_encoding,cb){text+=chunk.toString();cb();}});
  const timers=new Map();let number=0,clock=0;
  const schedule=(fn,ms)=>{const id=++number;timers.set(id,{fn,ms});return id;};
  const cancel=id=>timers.delete(id);
  const run=()=>superviseBootstrap({spawn:()=>{spawns++;return child;},output,now:()=>clock,schedule,cancel});
  const emit=message=>child.emit('message',message);
  return {child,run,emit,text:()=>text,kills:()=>kills,spawns:()=>spawns,
    setClock:n=>{clock=n;},fire:ms=>{const entry=[...timers].find(([,v])=>v.ms===ms);assert.ok(entry);timers.delete(entry[0]);entry[1].fn();},
    timers,output,setCallback:cb=>{callback=cb;},callback:()=>callback};
}
const started=r=>r.emit({type:'EXECUTION_REQUEST',requestId:'a'.repeat(32)});
const transaction=(r,value)=>r.emit({type:'TRANSACTION',transaction:value});
const cleaned=(r,value)=>r.emit({type:'CLEANUP',cleanup:value});

for(const status of ['SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT','REFUSED']){
  for(const end of ['POOL_END_OK','POOL_END_FAILED','POOL_END_TIMEOUT',...(status==='REFUSED'?['NOT_REQUIRED']:[])]){
    test(`exact envelope/exit ${status} + ${end}`,async()=>{
      const r=rig(),p=r.run(),value=tx(status);if(status!=='REFUSED')started(r);
      transaction(r,value);assert.equal(r.text(),'');
      if(end==='POOL_END_TIMEOUT'){r.setClock(15000);r.fire(CLEANUP_DEADLINE_MS);}else cleaned(r,cleanup(end));
      const result=await p,record=JSON.parse(r.text());
      assert.deepEqual(Object.keys(record),['status','verificationRequired','failureStage','validatedErrorCode','stageDurationMs','cleanup']);
      assert.deepEqual(record,{...value,cleanup:{...cleanup(end),durationMs:end==='POOL_END_TIMEOUT'?15000:0}});
      assert.equal(result.exitCode,bootstrapExitCode(value,cleanup(end)));assert.equal(result.outputFailed,false);
      assert.equal(r.kills(),1);assert.equal(r.spawns(),1);assert.equal(r.text().trim().split('\n').length,1);
    });
  }
}
test('cleanup deadline exists only after validated transaction; no execution deadline added',async()=>{
  const r=rig(),p=r.run();assert.equal(r.timers.size,0);started(r);assert.equal(r.timers.size,0);
  transaction(r,tx('FAILED_ROLLED_BACK'));assert.equal(r.timers.size,1);r.setClock(-10);r.fire(CLEANUP_DEADLINE_MS);
  await p;assert.equal(JSON.parse(r.text()).cleanup.durationMs,0);
});
for(const phase of ['before','after'])test(`worker crash ${phase} execution phase is sanitized/conservative`,async()=>{
  const r=rig(),p=r.run();if(phase==='after')await Promise.resolve().then(()=>started(r));
  r.child.stdout.write('PRIVATE_SQL postgresql://PRIVATE_HOST PRIVATE_UUID');r.child.stderr.write('PRIVATE_MESSAGE PRIVATE_STACK PRIVATE_PASSWORD');
  r.child.emit('error',Object.assign(new Error('PRIVATE_CREDENTIAL'),{code:'PRIVATE'}));
  const result=await p;assert.equal(result.exitCode,phase==='after'?3:1);
  assert.equal(JSON.parse(r.text()).status,phase==='after'?'UNKNOWN_COMMIT':'REFUSED');assert.doesNotMatch(r.text(),/PRIVATE|postgresql/);
});
for(const kind of ['malformed','duplicate-phase','duplicate-transaction','extra-field','invalid-cleanup'])test(`${kind} IPC fails closed with one terminal result`,async()=>{
  const r=rig(),p=r.run();started(r);
  if(kind==='duplicate-phase')started(r);
  else if(kind==='malformed')r.emit({type:'PRIVATE',secret:'PRIVATE_TOKEN'});
  else if(kind==='extra-field')r.emit({type:'TRANSACTION',transaction:{...tx(),secret:'PRIVATE_TOKEN'}});
  else{transaction(r,tx('UNKNOWN_COMMIT'));if(kind==='duplicate-transaction')transaction(r,tx());else cleaned(r,{...cleanup(),secret:'PRIVATE_TOKEN'});}
  const result=await p;assert.equal(result.exitCode,3);assert.equal(JSON.parse(r.text()).status,'UNKNOWN_COMMIT');
  cleaned(r,cleanup());r.child.emit('exit',0);assert.equal(r.text().trim().split('\n').length,1);assert.doesNotMatch(r.text(),/PRIVATE/);
});
test('strict IPC validation rejects bad codes, timing and success diagnostics',()=>{
  for(const v of [{...tx(),stageDurationMs:1},{...tx(),validatedErrorCode:'PRIVATE'},{...tx('UNKNOWN_COMMIT'),stageDurationMs:-1},
    {...tx('UNKNOWN_COMMIT'),stageDurationMs:Infinity},{...tx('UNKNOWN_COMMIT'),validatedErrorCode:'42501\nPRIVATE'},
    {...tx('REFUSED'),verificationRequired:true}])assert.equal(validateTransaction(v),null);
  assert.equal(validateCleanup({...cleanup(),durationMs:NaN}),null);assert.equal(validateCleanup(cleanup('POOL_END_TIMEOUT')),null);
  assert.equal(validateCleanup({...cleanup('NOT_REQUIRED'),durationMs:1}),null);
});
test('slow stdout waits for callback before returning',async()=>{
  let pending;const output=new Writable({write(_chunk,_encoding,cb){pending=cb;}});
  const r=rig(output);let done=false;const p=r.run().then(v=>{done=true;return v;});
  started(r);transaction(r,tx());cleaned(r,cleanup());await Promise.resolve();assert.equal(done,false);
  pending();assert.equal((await p).exitCode,0);
});
test('non-draining stdout is bounded; broken stdout is sanitized and exit 3',async()=>{
  const output=new Writable({write(_chunk,_encoding,_cb){}}),r=rig(output),p=r.run();
  started(r);transaction(r,tx());cleaned(r,cleanup());r.fire(OUTPUT_DEADLINE_MS);
  assert.deepEqual(await p,{exitCode:3,outputFailed:true});
  const broken=new Writable({write(_chunk,_encoding,cb){cb(Error('PRIVATE_OUTPUT_SECRET'));}}),b=rig(broken),bp=b.run();
  started(b);transaction(b,tx());cleaned(b,cleanup());assert.deepEqual(await bp,{exitCode:3,outputFailed:true});
  await new Promise(resolve=>setImmediate(resolve));
});
test('state and cleanup metadata reset across independent supervisors',async()=>{
  const a=rig(),pa=a.run();started(a);transaction(a,tx('UNKNOWN_COMMIT'));a.fire(CLEANUP_DEADLINE_MS);await pa;
  const b=rig(),pb=b.run();started(b);transaction(b,tx());cleaned(b,cleanup());await pb;
  assert.deepEqual(JSON.parse(b.text()),{...tx(),cleanup:cleanup()});
});

function permissionChannel(){
  const c=new EventEmitter();c.connected=true;let pending,callbackCompleted=false;
  c.send=(message,callback)=>{pending=message;callback();callbackCompleted=true;};
  c.disconnect=()=>{c.connected=false;c.emit('disconnect');};
  return {c,gate:createExecutionPermissionGate(c),pending:()=>pending,callbackCompleted:()=>callbackCompleted};
}
test('send callback before supervisor processes request never permits execution',async()=>{
  const r=rig(),p=r.run(),w=permissionChannel();let executions=0;
  r.child.send=(message,callback)=>{callback();if(message.type==='EXECUTION_ALLOWED')queueMicrotask(()=>w.c.emit('message',message));};
  const execution=w.gate.request().then(()=>{w.gate.claim();executions++;});
  assert.equal(w.callbackCompleted(),true);await Promise.resolve();assert.equal(executions,0);
  r.emit(w.pending());await execution;assert.equal(executions,1);
  transaction(r,tx());cleaned(r,cleanup());assert.equal((await p).exitCode,0);w.gate.dispose();
});
test('pending request then worker loss is REFUSED: supervisor never permitted execution',async()=>{
  const r=rig(),p=r.run(),w=permissionChannel();let executions=0;
  const execution=w.gate.request().then(()=>{w.gate.claim();executions++;},()=>{});
  assert.equal(w.callbackCompleted(),true);r.child.emit('exit',1);w.c.disconnect();
  await execution;assert.equal(executions,0);assert.equal((await p).exitCode,1);assert.equal(JSON.parse(r.text()).status,'REFUSED');w.gate.dispose();
});
test('permission recorded before acknowledgement send: immediate worker loss is UNKNOWN',async()=>{
  const r=rig(),p=r.run();
  r.child.send=(message,callback)=>{callback();if(message.type==='EXECUTION_ALLOWED')r.child.emit('exit',1);};
  await Promise.resolve().then(()=>started(r));
  assert.equal((await p).exitCode,3);assert.equal(JSON.parse(r.text()).status,'UNKNOWN_COMMIT');
});
test('permission transport failure remains UNKNOWN after supervisor has recorded permission',async()=>{
  const r=rig(),p=r.run();r.child.send=(message,callback)=>callback(message.type==='EXECUTION_ALLOWED'?Error('PRIVATE'):null);
  started(r);assert.equal((await p).exitCode,3);assert.equal(JSON.parse(r.text()).status,'UNKNOWN_COMMIT');
});
for(const kind of ['missing','malformed','wrong','extra','mismatch','duplicate','out-of-order','send-error','disconnect'])test(`permission ${kind} cannot execute`,async()=>{
  const w=permissionChannel();let executions=0;
  if(kind==='out-of-order')w.c.emit('message',{type:'EXECUTION_ALLOWED'});
  if(kind==='send-error')w.c.send=(_message,callback)=>callback(Error('PRIVATE'));
  const execution=w.gate.request().then(()=>{w.gate.claim();executions++;}).catch(()=>{});
  if(kind==='missing'){await new Promise(resolve=>setImmediate(resolve));assert.equal(executions,0);w.c.disconnect();}
  else if(kind==='malformed')w.c.emit('message',null);
  else if(kind==='wrong')w.c.emit('message',{type:'INIT'});
  else if(kind==='extra')w.c.emit('message',{type:'EXECUTION_ALLOWED',token:'PRIVATE'});
  else if(kind==='mismatch')w.c.emit('message',{type:'EXECUTION_ALLOWED',requestId:'0'.repeat(32)});
  else if(kind==='duplicate'){w.c.emit('message',{type:'EXECUTION_ALLOWED',requestId:w.pending().requestId});w.c.emit('message',{type:'EXECUTION_ALLOWED',requestId:w.pending().requestId});}
  else if(kind==='disconnect')w.c.disconnect();
  await execution;assert.equal(executions,0);w.gate.dispose();
  for(const event of ['message','error','disconnect'])assert.equal(w.c.listenerCount(event),0);
});
test('proven pre-query refusal after permission retains REFUSED / exit 1',async()=>{
  const r=rig(),p=r.run();started(r);r.emit({type:'PRE_EXECUTION_REFUSAL',transaction:tx('REFUSED')});
  cleaned(r,cleanup());assert.equal((await p).exitCode,1);assert.equal(JSON.parse(r.text()).status,'REFUSED');
});
test('unproven/out-of-order pre-query refusal cannot downgrade execution uncertainty',async()=>{
  const r=rig(),p=r.run();started(r);transaction(r,tx('REFUSED'));
  assert.equal((await p).exitCode,3);assert.equal(JSON.parse(r.text()).status,'UNKNOWN_COMMIT');
});
test('same output stream repeatedly releases only invocation-owned listeners and state',async()=>{
  let text='';const output=new Writable({write(chunk,_encoding,callback){text+=chunk;callback();}});
  const external=()=>{};output.on('error',external);const baseline=output.listenerCount('error');
  const cases=['success','refusal','worker-loss','cleanup-failure','cleanup-timeout'];
  for(let i=0;i<15;i++){
    const r=rig(output),p=r.run(),kind=cases[i%cases.length];
    if(kind==='refusal'){transaction(r,tx('REFUSED'));cleaned(r,cleanup('NOT_REQUIRED'));}
    else{started(r);if(kind==='worker-loss')r.child.emit('exit',1);
      else{transaction(r,tx());if(kind==='cleanup-timeout')r.fire(CLEANUP_DEADLINE_MS);else cleaned(r,cleanup(kind==='cleanup-failure'?'POOL_END_FAILED':'POOL_END_OK'));}}
    await p;assert.equal(output.listenerCount('error'),baseline);assert.equal(output.listeners('error')[0],external);
  }
  assert.equal(text.trim().split('\n').length,15);
});
test('output failure and timeout remove only invocation-owned error listeners',async()=>{
  for(const kind of ['failure','timeout']){
    const output=new Writable({write(_chunk,_encoding,callback){if(kind==='failure')callback(Error('PRIVATE'));}});
    const external=()=>{};output.on('error',external);const r=rig(output),p=r.run();
    started(r);transaction(r,tx());cleaned(r,cleanup());if(kind==='timeout')r.fire(OUTPUT_DEADLINE_MS);
    assert.equal((await p).exitCode,3);assert.deepEqual(output.listeners('error'),[external]);
  }
});
test('same reusable output covers success, refusal, loss, cleanup and output failures without listener/state inheritance',async()=>{
  const output=new EventEmitter(),external=()=>{};output.on('error',external);
  let mode='ok',lines='';
  output.write=(line,callback)=>{
    lines+=line;
    if(mode==='hang')return false;
    if(mode==='broken'){callback(Error('PRIVATE'));process.nextTick(()=>output.emit('error',Error('PRIVATE')));return false;}
    callback();return true;
  };
  for(const kind of ['success','refusal','worker-loss','cleanup-failure','cleanup-timeout','output-failure','output-timeout','refusal','success']){
    mode=kind==='output-failure'?'broken':kind==='output-timeout'?'hang':'ok';
    const r=rig(output),p=r.run();
    if(kind==='refusal'){transaction(r,tx('REFUSED'));cleaned(r,cleanup('NOT_REQUIRED'));}
    else{started(r);if(kind==='worker-loss')r.child.emit('exit',1);
      else{transaction(r,tx());if(kind==='cleanup-timeout')r.fire(CLEANUP_DEADLINE_MS);else cleaned(r,cleanup(kind==='cleanup-failure'?'POOL_END_FAILED':'POOL_END_OK'));}}
    if(kind==='output-timeout')r.fire(OUTPUT_DEADLINE_MS);
    await p;assert.deepEqual(output.listeners('error'),[external]);
  }
  const records=lines.trim().split('\n').map(JSON.parse);assert.equal(records.length,9);
  assert.equal(records.at(-2).status,'REFUSED');assert.deepEqual(records.at(-1),{...tx(),cleanup:cleanup()});
});

const root=fileURLToPath(new URL('../',import.meta.url));
const minimalEnv=()=>({NODE_ENV:'test',PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,LOCALAPPDATA:process.env.LOCALAPPDATA});
function subprocessFixture(source,control){
  const dir=mkdtempSync(join(tmpdir(),'bootstrap-supervisor-'));
  try{
    const hook=join(dir,'hook.mjs');
    writeFileSync(hook,`import {registerHooks} from 'node:module';registerHooks({load(url,context,next){
if(url.endsWith('/lib/services/postgres/bootstrapExecution.ts')){${source.startsWith('THROW:')?`throw Error(${JSON.stringify(source.slice(6))});`:
      `return {format:'module',shortCircuit:true,source:${JSON.stringify(source)}};`}}
return next(url,context);}});`);
    const wrapper=join(dir,'launch.mjs');
    writeFileSync(wrapper,`import {fork} from 'node:child_process';import {superviseBootstrap} from ${JSON.stringify(pathToFileURL(resolve(root,'scripts/sec-production-bootstrap-supervisor.mjs')).href)};
let exited;const result=await superviseBootstrap({spawn:()=>{const c=fork(${JSON.stringify(resolve(root,'scripts/sec-production-bootstrap.ts'))},['--execute'],{execArgv:['--import','tsx','--conditions=react-server','--import',${JSON.stringify(pathToFileURL(hook).href)}],silent:true,env:process.env});
exited=new Promise(resolve=>c.once('exit',()=>resolve()));return c;},cleanupMs:40});
let timer;try{await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Worker not terminated')),2000);})]);}finally{clearTimeout(timer);}
process.exitCode=result.exitCode;if(result.outputFailed)process.exit(3);`);
    if(control)writeFileSync(wrapper,`import {fork} from 'node:child_process';
const c=fork(${JSON.stringify(resolve(root,'scripts/sec-production-bootstrap.ts'))},['--execute'],{execArgv:['--import','tsx','--conditions=react-server','--import',${JSON.stringify(pathToFileURL(hook).href)}],silent:true,env:process.env});
c.stdout.on('data',()=>{});c.stderr.on('data',()=>{});let calls=0,timer;
const exit=new Promise(resolve=>c.once('exit',resolve));
c.on('message',m=>{if(m.type==='TEST_EXECUTE_CALLED')calls++;if(m.type==='EXECUTION_REQUEST'){
 if(${JSON.stringify(control)}==='missing'){setTimeout(()=>{if(c.connected)c.disconnect();},30);return;}
 if(${JSON.stringify(control)}==='early')return;
 c.send({type:${JSON.stringify(control==='wrong'?'WRONG':'EXECUTION_ALLOWED')},requestId:m.requestId});
 if(${JSON.stringify(control)}==='duplicate')c.send({type:'EXECUTION_ALLOWED',requestId:m.requestId});
}});
c.send({type:'INIT',protocol:'bootstrap-supervisor-v1'});
if(${JSON.stringify(control)}==='early')c.send({type:'EXECUTION_ALLOWED',requestId:'0'.repeat(32)});
try{await Promise.race([exit,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Worker did not stop')),2000);})]);console.log(JSON.stringify({calls}));}
finally{clearTimeout(timer);c.kill('SIGKILL');}`);
    return spawnSync(process.execPath,[wrapper],{cwd:root,env:minimalEnv(),encoding:'utf8',timeout:10000});
  }finally{rmSync(dir,{recursive:true,force:true});}
}
for(const status of ['SUCCESS_COMMITTED','UNKNOWN_COMMIT','FAILED_ROLLED_BACK'])for(const end of ['fail','hang']){
  test(`actual worker/subprocess ${status} + shutdown ${end}, private streams suppressed`,()=>{
    const value=tx(status);
    const source=`export const bootstrapConfig=()=>({});export const bootstrapPool=()=>({});
export const executeBootstrap=async()=>{console.error('PRIVATE_STACK PRIVATE_UUID PRIVATE_SQL PRIVATE_PASSWORD');return ${JSON.stringify(value)};};
export const bootstrapErrorCode=()=> 'UNCLASSIFIED';export const bootstrapDurationMs=()=>0;
export const endBootstrapPool=async()=>${end==='hang'?'new Promise(()=>{setInterval(()=>{},1000);})':"({validatedErrorCode:'ECONNRESET'})"};`;
    const r=subprocessFixture(source);assert.equal(r.error,undefined);assert.equal(r.status,3);
    const record=JSON.parse(r.stdout);assert.deepEqual({...record,cleanup:undefined},{...value,cleanup:undefined});
    assert.equal(record.cleanup.status,end==='hang'?'POOL_END_TIMEOUT':'POOL_END_FAILED');
    assert.equal(r.stderr,'');assert.doesNotMatch(r.stdout,/PRIVATE/);assert.equal(r.stdout.trim().split('\n').length,1);
  });
}
test('dynamic import failure with fake secrets is sanitized before execution',()=>{
  const r=subprocessFixture('THROW:PRIVATE_PASSWORD PRIVATE_UUID postgresql://PRIVATE_HOST PRIVATE_SQL');
  assert.equal(r.error,undefined);assert.equal(r.status,1);assert.equal(r.stderr,'');
  assert.deepEqual(JSON.parse(r.stdout),{...tx('REFUSED'),cleanup:cleanup('NOT_REQUIRED')});assert.doesNotMatch(r.stdout,/PRIVATE|postgresql/);
});
test('direct worker invocation is refused before application import',()=>{
  const r=spawnSync(process.execPath,['--import','tsx','--conditions=react-server','scripts/sec-production-bootstrap.ts','--execute'],
    {cwd:root,env:minimalEnv(),encoding:'utf8',timeout:10000});
  assert.equal(r.status,1);assert.deepEqual(JSON.parse(r.stdout),{status:'REFUSED',code:'SUPERVISOR_REQUIRED'});assert.equal(r.stderr,'');
});
test('frozen V4 bytes and approved fixed deadlines unchanged',()=>{
  const sql=readFileSync(new URL('../lib/services/postgres/production/PRODUCTION_BOOTSTRAP_V4.sql',import.meta.url));
  assert.equal(createHash('sha256').update(sql).digest('hex'),'7d61d35cf4efc77e668c18f515d1783afa0885f1a822d07be69c52ad56d52fb6');
  assert.equal(CLEANUP_DEADLINE_MS,15000);assert.equal(OUTPUT_DEADLINE_MS,15000);
});
for(const scenario of ['preparation-error','missing-BEGIN','missing-COMMIT','missing-marker'])test(`runner ${scenario} is proven REFUSED before any DB boundary`,()=>{
  const dir=mkdtempSync(join(tmpdir(),'bootstrap-pre-query-'));
  try{
    const hook=join(dir,'hook.mjs'),entry=join(dir,'run.mjs'),stub=join(dir,'preparation.mjs');
    const sql=scenario==='missing-BEGIN'?'SELECT 1;\nCOMMIT;\n':scenario==='missing-COMMIT'?'\nBEGIN;\nSELECT 1;':'\nBEGIN;\nSELECT 1;\nCOMMIT;\n';
    const preparation=scenario==='preparation-error'?`throw Object.assign(Error('PRIVATE_MESSAGE PRIVATE_SQL PRIVATE_UUID'),{code:'42501'});`:`return {sql:${JSON.stringify(sql)}};`;
    const module=`globalThis.__PREPARATION_STUB_USED=true;export async function prepareBootstrap(){${preparation}} export async function loadBootstrapArtifact(){throw Error('Should not inspect');}`;
    writeFileSync(stub,module);
    writeFileSync(hook,`import {registerHooks} from 'node:module';registerHooks({resolve(specifier,context,next){if(specifier==='./productionBootstrap'||specifier==='./productionBootstrap.ts')return {url:${JSON.stringify(pathToFileURL(stub).href)},shortCircuit:true};return next(specifier,context);}});`);
    writeFileSync(entry,`import {randomUUID} from 'node:crypto';import {executeBootstrap} from ${JSON.stringify(pathToFileURL(resolve(root,'lib/services/postgres/bootstrapExecution.ts')).href)};
const id=randomUUID(),config={target:{environment:'production',databaseName:'neondb',databaseInstanceId:id},preparation:{environment:'production',database:'neondb',postgresMajor:18,instanceUuid:id,migratorPassword:'0'.repeat(64),runtimePassword:'1'.repeat(64),operatorTargetConfirmed:true,uuidStoredOutsideRepository:true,rolesReviewed:true,restoreCapabilityReviewed:true,restorePointReviewed:true,forwardFixReviewed:true}};
let connects=0,queries=0;const pool={connect:async()=>{connects++;throw Error('DB boundary prohibited');},query:async()=>{queries++;throw Error('DB boundary prohibited');}};
const result=await executeBootstrap(pool,config);console.log(JSON.stringify({result,connects,queries,stubUsed:globalThis.__PREPARATION_STUB_USED===true}));`);
    const r=spawnSync(process.execPath,['--conditions=react-server','--import','tsx','--import',pathToFileURL(hook).href,entry],
      {cwd:root,env:minimalEnv(),encoding:'utf8',timeout:10000});
    assert.equal(r.error,undefined);assert.equal(r.status,0);assert.equal(r.stderr,'');
    assert.deepEqual(JSON.parse(r.stdout),{result:{status:'REFUSED',verificationRequired:false,failureStage:null,
      validatedErrorCode:scenario==='preparation-error'?'42501':'UNCLASSIFIED',stageDurationMs:null},connects:0,queries:0,stubUsed:true});
    assert.doesNotMatch(r.stdout,/PRIVATE|SELECT|BEGIN|COMMIT|postgresql/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('actual worker returns a proven pre-query refusal after permission without UNKNOWN downgrade',()=>{
  const r=subprocessFixture(`export const bootstrapConfig=()=>({});export const bootstrapPool=()=>({});
export const executeBootstrap=async()=>(${JSON.stringify(tx('REFUSED'))});
export const bootstrapErrorCode=()=> 'UNCLASSIFIED';export const bootstrapDurationMs=()=>0;export const endBootstrapPool=async()=>null;`);
  assert.equal(r.error,undefined);assert.equal(r.status,1);assert.equal(r.stderr,'');
  assert.deepEqual(JSON.parse(r.stdout),{...tx('REFUSED'),cleanup:cleanup()});
});
for(const mode of ['allowed','missing','wrong','early'])test(`actual worker acknowledgement ${mode} controls runner entry`,()=>{
  const source=`export const bootstrapConfig=()=>({});export const bootstrapPool=()=>({});
export const executeBootstrap=async()=>{process.send({type:'TEST_EXECUTE_CALLED'});return ${JSON.stringify(tx())};};
export const bootstrapErrorCode=()=> 'UNCLASSIFIED';export const bootstrapDurationMs=()=>0;export const endBootstrapPool=async()=>null;`;
  const r=subprocessFixture(source,mode);assert.equal(r.error,undefined);assert.equal(r.status,0);assert.equal(r.stderr,'');
  assert.deepEqual(JSON.parse(r.stdout),{calls:mode==='allowed'?1:0});
});
test('a duplicate arriving after valid permission never starts a second execution',()=>{
  const r=subprocessFixture(`export const bootstrapConfig=()=>({});export const bootstrapPool=()=>({});
export const executeBootstrap=async()=>{process.send({type:'TEST_EXECUTE_CALLED'});return ${JSON.stringify(tx())};};
export const bootstrapErrorCode=()=> 'UNCLASSIFIED';export const bootstrapDurationMs=()=>0;export const endBootstrapPool=async()=>null;`,'duplicate');
  assert.equal(r.error,undefined);assert.equal(r.status,0);assert.equal(r.stderr,'');
  assert.ok(JSON.parse(r.stdout).calls<=1);
});
