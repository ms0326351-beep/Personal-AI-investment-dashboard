import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { validateTransport,terminateTree,captureProcess,failure,safeCode,spawnOwnedProcess } from './local-bootstrap-safety.mjs';
import { IMAGE,OWNER_LABEL,assertImage,removeOwned,cleanupResources } from './local-bootstrap-resources.mjs';
import { cleanEnvironment,withLocalOperator,runSupervisor } from './local-bootstrap-operator.mjs';
import { readFile } from 'node:fs/promises';
const id='a'.repeat(64),token='b'.repeat(64),owner={id,name:'investment-supervised-test',token};
const info=()=>({Id:id,Name:'/'+owner.name,Config:{Labels:{[OWNER_LABEL]:token},Image:IMAGE},Image:'sha256:'+'c'.repeat(64)});
for(const host of ['npipe:////./pipe/docker_engine','npipe:////./pipe/dockerDesktopLinuxEngine','unix:///var/run/docker.sock','unix:///run/docker.sock','unix:///run/user/1000/docker.sock'])test('strict local transport accepted '+host,()=>assert.equal(validateTransport(host),host));
for(const host of ['npipe://remote/pipe/docker_engine','npipe:////server/pipe/docker_engine','npipe:////./pipe/other','npipe:////./pipe/docker_engine?x=1','tcp://127.0.0.1:2375','ssh://localhost','unix://remote/run/docker.sock','unix:///tmp/../run/docker.sock','unix:///tmp/docker.sock',null])test('strict transport rejected '+String(host),()=>assert.throws(()=>validateTransport(host)));
test('runtime image identity must match both digest mapping and immutable image ID',()=>{
  const image={Os:'linux',Architecture:'amd64',Id:info().Image,RepoDigests:['postgres@'+IMAGE.split('@')[1]]};assertImage(info(),image);
  for(const patch of [{Image:'sha256:'+'d'.repeat(64)},{Config:{Image:'postgres:18'}}])assert.throws(()=>assertImage({...info(),...patch},image));
  assert.throws(()=>assertImage(info(),{...image,RepoDigests:['postgres@sha256:'+'e'.repeat(64)]}));
});
for(const kind of ['wrong-id','wrong-token','foreign-name','partial-foreign'])test('cleanup refuses unknown ownership '+kind,async()=>{
  const calls=[],candidate=info();if(kind==='wrong-id')candidate.Id='d'.repeat(64);if(kind==='wrong-token'||kind==='partial-foreign')candidate.Config.Labels[OWNER_LABEL]='foreign';if(kind==='foreign-name')candidate.Name='/foreign';
  const docker=async args=>{calls.push(args);return args[0]==='ps'?id:JSON.stringify([candidate]);};
  await assert.rejects(removeOwned(docker,kind==='partial-foreign'?{...owner,id:null}:owner));assert.ok(!calls.some(args=>args[0]==='rm'));
});
for(const partial of [true,false])test('cleanup removes only proven immutable ID, partial='+partial,async()=>{
  const calls=[];await removeOwned(async args=>{calls.push(args);return args[0]==='ps'?id:JSON.stringify([info()]);},{...owner,id:partial?null:id});
  assert.deepEqual(calls.at(-1),['rm','-f',id]);assert.ok(calls.some(args=>args[0]==='inspect'&&args[1]===id));
});
test('run failure without a matching owned container deletes nothing',async()=>{
  const calls=[];await removeOwned(async args=>{calls.push(args);return '';},{...owner,id:null});assert.equal(calls.length,1);assert.equal(calls[0][0],'ps');
});
for(const mode of ['success','reject','hang'])test('bounded pool '+mode+' still attempts container and file cleanup',async()=>{
  const calls=[],pool={end:()=>{calls.push('pool');return mode==='hang'?new Promise(()=>{}):mode==='reject'?Promise.reject(Error('PRIVATE')):Promise.resolve();}};
  const work=cleanupResources({pools:[pool],removeContainer:async()=>{calls.push('container');},removeFiles:async()=>{calls.push('files');},ms:5});
  if(mode==='success')await work;else await assert.rejects(work,e=>e.metadata.cleanupStatus==='FAILED'&&!String(e).includes('PRIVATE'));
  assert.deepEqual(calls,['pool','container','files']);
});
test('Windows tree termination is scoped to created PID',async()=>{
  const c=fakeChild(),{lifecycle}=spawnOwnedProcess('node',[],{},{platform:'win32',spawnChild:()=>c});c.emit('spawn');
  const calls=[];await terminateTree(lifecycle,{platform:'win32',exec:async(...args)=>{calls.push(args);}});lifecycle.dispose();
  assert.deepEqual(calls[0].slice(0,2),['taskkill',['/PID','23456','/T','/F']]);
});
test('Unix tree termination is scoped to created detached group',async()=>{
  const c=fakeChild(),{lifecycle}=spawnOwnedProcess('node',[],{},{platform:'linux',spawnChild:()=>c});c.emit('spawn');
  const calls=[];await terminateTree(lifecycle,{platform:'linux',kill:(...args)=>calls.push(args)});lifecycle.dispose();assert.deepEqual(calls,[[-23456,'SIGKILL']]);
});
function fakeChild(){const c=new EventEmitter();c.pid=23456;c.exitCode=null;c.signalCode=null;c.stdout=new PassThrough();c.stderr=new PassThrough();c.unref=()=>{};return c;}
test('subprocess timeout terminates and reaps tree without retry',async()=>{
  const c=fakeChild();let started=0,killed=0;
  const result=await captureProcess('node',[],{}, {timeoutMs:5,spawnChild:()=>{started++;return c;},terminate:async()=>{killed++;c.emit('close',null,'SIGKILL');}});
  assert.equal(started,1);assert.equal(killed,1);assert.equal(result.error.code,'ETIMEDOUT');
});
test('signal abort terminates subprocess and does not forward private output',async()=>{
  const c=fakeChild(),controller=new AbortController();let killed=0;
  const promise=captureProcess('node',[],{}, {signal:controller.signal,spawnChild:()=>c,terminate:async()=>{killed++;c.emit('close',null,'SIGKILL');}});
  c.stderr.write('PRIVATE');controller.abort();const result=await promise;assert.equal(killed,1);assert.ok(!String(result.error).includes('PRIVATE'));
});
const terminal={status:'SUCCESS_COMMITTED',verificationRequired:true,failureStage:null,validatedErrorCode:null,stageDurationMs:null,cleanup:{status:'POOL_END_OK',validatedErrorCode:null,durationMs:1}};
test('timeout preserves previously captured exact terminal transaction separately',async()=>{
  await assert.rejects(runSupervisor({}, {capture:async()=>({stdout:JSON.stringify(terminal),stderr:'',status:null,signal:null,error:{code:'ETIMEDOUT'}})}),e=>e.observedTransaction.status==='SUCCESS_COMMITTED'&&e.metadata.classification==='LOCAL_HARNESS_FAILED');
});
test('supervisor POOL_END_TIMEOUT envelope preserves committed transaction and exit 3',async()=>{
  const value={...terminal,cleanup:{status:'POOL_END_TIMEOUT',validatedErrorCode:'ETIMEDOUT',durationMs:15000}};
  const result=await runSupervisor({}, {capture:async()=>({stdout:JSON.stringify(value),stderr:'',status:3,signal:null})});
  assert.equal(result.status,'SUCCESS_COMMITTED');assert.equal(result.cleanup.status,'POOL_END_TIMEOUT');
});
test('raw error contents never reach sanitized output',()=>{
  const raw={code:'42501',message:'PRIVATE_PASSWORD',stack:'PRIVATE_STACK',detail:'postgresql://PRIVATE_SECRET',hint:'PRIVATE_HINT',where:'PRIVATE_SQL'};
  const e=failure('VERIFICATION',raw,'OK');const output=String(e)+JSON.stringify(e);assert.ok(!output.includes('PRIVATE'));assert.equal(e.stack,undefined);assert.equal(e.metadata.validatedErrorCode,'42501');
  for(const key of ['message','stack','detail','hint','where'])Object.defineProperty(raw,key,{get(){throw Error('Must not read raw field');}});
  assert.equal(safeCode(raw),'42501');assert.equal(safeCode({code:'PRIVATE'}),'UNCLASSIFIED');
});
test('PostgreSQL/libpq/Node TLS/dotenv redirect variables never inherited',()=>{
  const keys=['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGSERVICE','PGSERVICEFILE','PGPASSFILE','PGSSLMODE','PGSSLROOTCERT','PGSSLCERT','PGSSLKEY','DATABASE_URL','DATABASE_DIRECT_URL','NODE_OPTIONS','NODE_EXTRA_CA_CERTS','NODE_TLS_REJECT_UNAUTHORIZED','DOTENV_CONFIG_PATH','DOTENV_CONFIG_ENCODING','DB_EXPECTED_INSTANCE_ID','BOOTSTRAP_MIGRATOR_PASSWORD','BOOTSTRAP_RUNTIME_PASSWORD','PRODUCTION_BOOTSTRAP_WRITE_APPROVED'];
  const parent={PATH:'safe'};for(const key of keys)Object.defineProperty(parent,key,{get(){throw Error('Must not read inherited secret');}});assert.deepEqual(cleanEnvironment(parent),{PATH:'safe'});
});
function rig(){
  const signals=new EventEmitter(),state={cleaned:0},fixture={target:{host:'127.0.0.1',port:15432,database:'neondb',user:'neondb_owner'},ca:'local-ca',
    proof:async()=>({containerOwned:true,loopbackBinding:true,tmpfs:true,resolved:['127.0.0.1'],version:180006,database:'neondb',user:'neondb_owner',session:'neondb_owner',readOnly:'on',tlsAuthorized:true}),cleanup:async()=>{state.cleaned++;}};
  return {signals,state,deps:{parent:{},signals,create:async(_env,options)=>{options.onContainer('OWNERSHIP_PROVEN');return fixture;}}};
}
for(const event of ['SIGINT','SIGTERM'])test(event+' stops new work, cleans fixture, removes owned listeners',async()=>{
  const r=rig();const existing=()=>{};r.signals.on(event,existing);
  await assert.rejects(withLocalOperator(r.deps,async({run})=>{r.signals.emit(event);await run();}),e=>e.metadata.harnessStage==='SIGNAL'&&e.metadata.cleanupStatus==='OK');
  assert.equal(r.state.cleaned,1);assert.equal(r.signals.listenerCount(event),1);assert.equal(r.signals.listeners(event)[0],existing);
});
test('verification and default-privilege failure sanitized with transaction preserved',async()=>{
  for(const stage of ['VERIFICATION','DEFAULT_PRIVILEGES']){
    const r=rig();r.deps.run=async()=>terminal;
    await assert.rejects(withLocalOperator(r.deps,async({run,step})=>{await run();step(stage);throw Object.assign(Error('PRIVATE'),{code:'42501',detail:'PRIVATE',stack:'PRIVATE'});}),e=>e.metadata.harnessStage===stage&&e.metadata.validatedErrorCode==='42501'&&e.observedTransaction.status==='SUCCESS_COMMITTED'&&!JSON.stringify(e).includes('PRIVATE'));
  }
});
test('outer boundary never reads arbitrary raw name/metadata/message getters',async()=>{
  const r=rig(),error={code:'42501'};
  for(const key of ['name','metadata','message','stack','detail'])Object.defineProperty(error,key,{get(){throw Error('PRIVATE_GETTER');}});
  await assert.rejects(withLocalOperator(r.deps,async()=>{throw error;}),e=>e.metadata.validatedErrorCode==='42501'&&!JSON.stringify(e).includes('PRIVATE'));
});
for(const status of ['SUCCESS_COMMITTED','FAILED_ROLLED_BACK','UNKNOWN_COMMIT','REFUSED'])test('fixture cleanup failure never rewrites transaction '+status,async()=>{
  const r=rig(),create=r.deps.create;r.deps.run=async()=>({...terminal,status,
    verificationRequired:['SUCCESS_COMMITTED','UNKNOWN_COMMIT'].includes(status),
    failureStage:status==='FAILED_ROLLED_BACK'?'PRE_INSPECTION':status==='UNKNOWN_COMMIT'?'COMMIT':null,
    validatedErrorCode:status==='SUCCESS_COMMITTED'?null:'UNCLASSIFIED',
    stageDurationMs:['FAILED_ROLLED_BACK','UNKNOWN_COMMIT'].includes(status)?1:null,
    cleanup:status==='REFUSED'?{status:'NOT_REQUIRED',validatedErrorCode:null,durationMs:0}:terminal.cleanup});
  r.deps.create=async(base,options)=>{const f=await create(base,options);f.cleanup=async()=>{throw Error('PRIVATE_CLEANUP');};return f;};
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()),e=>e.metadata.cleanupStatus==='FAILED'&&e.metadata.bootstrapTransactionStatus===status&&e.observedTransaction.status===status&&!JSON.stringify(e).includes('PRIVATE'));
});
test('cooperative outer abort marker stops starting work and removes listeners',async()=>{
  const r=rig();r.deps.shouldAbort=()=>true;
  await assert.rejects(withLocalOperator(r.deps,async({run})=>{await new Promise(resolve=>setTimeout(resolve,120));await run();}),e=>e.metadata.harnessStage==='SIGNAL');
  assert.equal(r.state.cleaned,1);assert.equal(r.signals.listenerCount('SIGINT'),0);assert.equal(r.signals.listenerCount('SIGTERM'),0);
});
test('fixture setup cleanup failure is not erased by outer sanitized boundary',async()=>{
  const r=rig();r.deps.create=async()=>{throw failure('FIXTURE',{code:'42501'},'FAILED');};
  await assert.rejects(withLocalOperator(r.deps,async()=>{}),e=>e.metadata.cleanupStatus==='FAILED'&&e.metadata.validatedErrorCode==='42501');
  assert.equal(r.signals.listenerCount('SIGINT'),0);
});
test('acceptance entry excludes legacy direct suite; legacy coverage kept separate',async()=>{
  const entry=await readFile(new URL('./test-sec-bootstrap-operator.mjs',import.meta.url),'utf8');
  const legacy=await readFile(new URL('./test-sec-bootstrap-direct.mjs',import.meta.url),'utf8');
  assert.ok(!entry.includes("'lib/services/secBootstrapOperator.test.ts'"));assert.ok(legacy.includes("'lib/services/secBootstrapOperator.test.ts'"));
});
