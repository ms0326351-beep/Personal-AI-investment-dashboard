import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnOwnedProcess,terminateTree,gracefulStop,captureProcess } from './local-bootstrap-safety.mjs';
import { runSupervisor,withLocalOperator } from './local-bootstrap-operator.mjs';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname } from 'node:path';

function child(pid=34567){
  const c=new EventEmitter();c.pid=pid;c.exitCode=null;c.signalCode=null;
  c.stdout=new PassThrough();c.stderr=new PassThrough();c.unref=()=>{};return c;
}
function owned(platform='linux',c=child()){
  let options;
  const result=spawnOwnedProcess('node',[],{},{platform,spawnChild:(_f,_a,opts)=>{options=opts;return c;}});
  c.emit('spawn');return {...result,options};
}
const baseline=c=>Object.fromEntries(['spawn','exit','close','error'].map(event=>[event,c.listenerCount(event)]));
for(const platform of ['win32','linux'])test(platform+' rejects bare numeric PID authority',async()=>{
  let called=0;const result=await terminateTree({pid:34567},{platform,exec:async()=>called++,kill:()=>called++});
  assert.equal(result.reason,'NOT_OWNED');assert.equal(called,0);
});
for(const platform of ['win32','linux'])test(platform+' exit-before-close permanently revokes termination',async()=>{
  const r=owned(platform);let called=0;r.child.emit('exit',0,null);
  // Deliberately leave ChildProcess properties null: the event alone must revoke authority.
  assert.equal(r.lifecycle.snapshot().exitObserved,true);assert.equal(r.lifecycle.snapshot().closeObserved,false);
  assert.equal((await terminateTree(r.lifecycle,{platform,exec:async()=>called++,kill:()=>called++})).reason,'EXITED');
  r.child.pid=34567;assert.equal((await terminateTree(r.lifecycle,{platform,exec:async()=>called++,kill:()=>called++})).reason,'EXITED');
  assert.equal(called,0);r.lifecycle.dispose();
});
for(const patch of [{pid:99999},{exitCode:0},{signalCode:'SIGTERM'}])test('live-property gate refuses '+Object.keys(patch)[0],async()=>{
  const r=owned('win32');Object.assign(r.child,patch);let called=0;
  const result=await terminateTree(r.lifecycle,{platform:'win32',exec:async()=>called++});
  assert.equal(result.status,'REFUSED');assert.equal(called,0);r.lifecycle.dispose();
});
test('spawn confirmation, close, platform ownership and disposal gate',async()=>{
  const c=child(),r=spawnOwnedProcess('node',[],{},{platform:'linux',spawnChild:()=>c});
  assert.equal((await terminateTree(r.lifecycle,{kill:()=>assert.fail()})).reason,'SPAWN_NOT_PROVEN');
  c.emit('spawn');assert.equal((await terminateTree(r.lifecycle,{platform:'win32',exec:()=>assert.fail()})).reason,'NOT_OWNED');
  c.emit('close',0,null);assert.equal((await terminateTree(r.lifecycle,{kill:()=>assert.fail()})).reason,'CLOSED');
  r.lifecycle.dispose();assert.equal((await terminateTree(r.lifecycle,{kill:()=>assert.fail()})).reason,'DISPOSED');
});
for(const platform of ['win32','linux'])test(platform+' genuinely live child permits one scoped attempt',async()=>{
  const r=owned(platform),calls=[];
  assert.equal(r.options.detached,platform!=='win32');
  const options={platform,exec:async(...args)=>calls.push(args),kill:(...args)=>calls.push(args)};
  assert.equal((await terminateTree(r.lifecycle,options)).status,'ATTEMPTED');
  assert.equal((await terminateTree(r.lifecycle,options)).reason,'ALREADY_ATTEMPTED');
  assert.equal(calls.length,1);
  if(platform==='win32')assert.deepEqual(calls[0].slice(0,2),['taskkill',['/PID','34567','/T','/F']]);
  else assert.deepEqual(calls[0],[-34567,'SIGKILL']);
  assert.equal(r.lifecycle.snapshot().terminationCompleted,true);r.lifecycle.dispose();
});
for(const platform of ['win32','linux'])test(platform+' final destructive gate wins after initial decision',async()=>{
  const r=owned(platform);let calls=0;
  const pending=terminateTree(r.lifecycle,{platform,exec:async()=>calls++,kill:()=>calls++});
  // force() has passed its initial gate; bounded's callback has not executed.
  r.child.emit('exit',0,null);
  assert.equal((await pending).reason,'EXITED');assert.equal(calls,0);
  assert.equal(r.lifecycle.snapshot().terminationAttempted,false);r.lifecycle.dispose();
});
for(const platform of ['win32','linux'])test(platform+' concurrent cleanup cannot issue two termination commands',async()=>{
  const r=owned(platform);let calls=0;
  const options={platform,exec:async()=>calls++,kill:()=>calls++};
  const results=await Promise.all([terminateTree(r.lifecycle,options),terminateTree(r.lifecycle,options)]);
  assert.equal(calls,1);assert.equal(results.filter(x=>x.status==='ATTEMPTED').length,1);r.lifecycle.dispose();
});
for(const platform of ['win32','linux'])test(platform+' timeout then exit before force suppresses stale numeric action',async()=>{
  const c=child();let calls=0;
  const result=await captureProcess('node',[],{},{platform,timeoutMs:1,terminationMs:5,
    spawnChild:()=>{queueMicrotask(()=>c.emit('spawn'));return c;},terminate:async(lifecycle,options)=>{
      c.emit('exit',0,null);const result=await terminateTree(lifecycle,{...options,exec:async()=>calls++,kill:()=>calls++});
      c.emit('close',0,null);return result;
    }});
  assert.equal(calls,0);assert.equal(result.termination.reason,'EXITED');assert.equal(result.reaping,'OK');
});
test('outer grace wait rechecks exit independently from delayed close',async()=>{
  const r=owned('win32');let destructive=0;
  const pending=gracefulStop(r.lifecycle,{requestStop:async()=>{},graceMs:50,terminate:async()=>{destructive++;}});
  await Promise.resolve();r.child.emit('exit',0,null);
  const result=await pending;assert.equal(result.reason,'EXITED');assert.equal(destructive,0);
  assert.equal(r.lifecycle.snapshot().closeObserved,false);r.lifecycle.dispose();
});
test('grace timeout followed by exit before force callback skips numeric kill',async()=>{
  const r=owned('linux');let calls=0;
  const result=await gracefulStop(r.lifecycle,{requestStop:async()=>{},graceMs:1,terminate:async(lifecycle,options)=>{
    r.child.emit('exit',0,null);return terminateTree(lifecycle,{...options,kill:()=>calls++});
  }});
  assert.equal(result.reason,'EXITED');assert.equal(calls,0);r.lifecycle.dispose();
});
test('timeout + exit + unclosed streams never kills, but reports unproven reaping',async()=>{
  const c=child();let snapshot,calls=0;
  const result=await captureProcess('node',[],{},{platform:'linux',timeoutMs:5,terminationMs:5,
    spawnChild:()=>{queueMicrotask(()=>{c.emit('spawn');c.emit('exit',0,null);});return c;},
    terminate:async(lifecycle,options)=>{snapshot=lifecycle.snapshot();return terminateTree(lifecycle,{...options,kill:()=>calls++});}});
  assert.equal(snapshot.exitObserved,true);assert.equal(snapshot.closeObserved,false);
  assert.equal(calls,0);assert.equal(result.termination.reason,'EXITED');assert.equal(result.reaping,'NOT_PROVEN');
  assert.deepEqual(baseline(c),{spawn:0,exit:0,close:0,error:0});
});
test('normal repeated captures restore caller listener counts and independent state',async()=>{
  for(let i=0;i<8;i++){
    const c=child(34567+i),existing=()=>{};for(const event of ['spawn','exit','close','error'])c.on(event,existing);
    const before=baseline(c);
    const result=await captureProcess('node',[],{},{timeoutMs:100,spawnChild:()=>{
      queueMicrotask(()=>{c.emit('spawn');c.exitCode=0;c.emit('exit',0,null);c.emit('close',0,null);});return c;
    }});
    assert.equal(result.status,0);assert.deepEqual(baseline(c),before);
    const r=owned('linux');assert.equal(r.lifecycle.snapshot().exitObserved,false);assert.equal(r.lifecycle.snapshot().closeObserved,false);
    assert.equal(r.lifecycle.snapshot().terminationAttempted,false);r.lifecycle.dispose();
  }
});
test('disposing pending wait clears only owned wait listeners/timers',async()=>{
  const r=owned(),existing=()=>{};r.child.on('exit',existing);const waiting=r.lifecycle.wait('close',10000);
  r.lifecycle.dispose();await assert.rejects(waiting);assert.equal(r.child.listenerCount('exit'),1);assert.equal(r.child.listenerCount('close'),0);
});
test('spawn error path removes owned listeners without emitting raw error',async()=>{
  const c=child();const result=await captureProcess('node',[],{},{spawnChild:()=>{
    queueMicrotask(()=>c.emit('error',Object.assign(Error('PRIVATE'),{code:'ENOTFOUND'})));return c;
  }});
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));assert.deepEqual(baseline(c),{spawn:0,exit:0,close:0,error:0});
});
for(const status of ['SUCCESS_COMMITTED','UNKNOWN_COMMIT'])test('termination refusal preserves observed '+status,async()=>{
  const tx={status,verificationRequired:true,failureStage:status==='SUCCESS_COMMITTED'?null:'COMMIT',validatedErrorCode:status==='SUCCESS_COMMITTED'?null:'ECONNRESET',stageDurationMs:status==='SUCCESS_COMMITTED'?null:1,cleanup:{status:'POOL_END_OK',validatedErrorCode:null,durationMs:1}};
  await assert.rejects(runSupervisor({}, {capture:async()=>({stdout:JSON.stringify(tx),stderr:'',signal:null,status:null,
    termination:{status:'REFUSED',reason:'EXITED'},error:{code:'ETIMEDOUT'}})}),e=>e.observedTransaction.status===status&&e.metadata.bootstrapTransactionStatus===status);
});
test('actual unique STOP file triggers cooperative abort and is removed',async()=>{
  const root=resolve(tmpdir()),dir=await mkdtemp(join(root,'local-operator-control-')),other=await mkdtemp(join(root,'local-operator-control-'));
  const file=join(dir,'abort'),otherFile=join(other,'abort');let cleaned=0;
  try{
    const fixture={target:{host:'127.0.0.1',port:15432,database:'neondb',user:'neondb_owner'},ca:'local-ca',
      proof:async()=>({containerOwned:true,loopbackBinding:true,tmpfs:true,resolved:['127.0.0.1'],version:180006,database:'neondb',user:'neondb_owner',session:'neondb_owner',readOnly:'on',tlsAuthorized:true}),cleanup:async()=>{cleaned++;}};
    await assert.rejects(withLocalOperator({parent:{},create:async()=>fixture,shouldAbort:()=>existsSync(file)},async({run})=>{
      await writeFile(otherFile,'STOP');assert.equal(existsSync(file),false);
      await writeFile(file,'STOP');await new Promise(res=>setTimeout(res,120));await run();
    }),e=>e.metadata.harnessStage==='SIGNAL');assert.equal(cleaned,1);
  }finally{
    for(const path of [dir,other]){assert.equal(dirname(resolve(path)),root);await rm(path,{recursive:true,force:true});}
  }
  assert.equal(existsSync(dir),false);assert.equal(existsSync(other),false);
});
