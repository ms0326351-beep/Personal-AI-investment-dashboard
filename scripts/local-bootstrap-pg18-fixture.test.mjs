import {rootCertificates} from 'node:tls';
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalPg18 } from './local-bootstrap-pg18-fixture.mjs';
import { IMAGE,OWNER_LABEL } from './local-bootstrap-resources.mjs';
import { withLocalOperator } from './local-bootstrap-operator.mjs';
import { cleanEnvironment } from './local-bootstrap-operator.mjs';
import { validateHarnessResult } from './local-bootstrap-observability.mjs';
let sequence=0;
function rig({badImage=false,runFailure=false,transport='npipe:////./pipe/dockerDesktopLinuxEngine',imageFailure=false,badDigest=false,badId=false,badPlatform=false,badConfig=false,version=180006,missingId=false,badOwner=false,tlsFailure=false,readinessFailure=false,proofFailure=false,blankFailure=false,
  certificateOutput=null,certificateWriteFailure=false,imageCase=null,tempCreateFailure=false,trustReadFailure=false,poolCreateFailure=false,poolListenerFailure=false,containerCleanupFailure=false,tlsCleanupFailure=false,poolCleanupFailure=false}={}){
  const controller=new AbortController();
  const state={calls:[],environments:[],removed:[],poolOptions:[],ended:0,certificate:null},id='a'.repeat(64),imageId='sha256:'+'b'.repeat(64);
  const dir=join(tmpdir(),'local-bootstrap-tls-mock-'+(++sequence));let info,token;
  const fs={mkdtemp:async()=>{if(tempCreateFailure)throw Error('PRIVATE_TEMP');return dir;},
    rm:async path=>{if(tlsCleanupFailure)throw Error('PRIVATE_REMOVE');state.removed.push(path);},
    writeFile:async(path,bytes,options)=>{if(certificateWriteFailure)throw Error('PRIVATE_WRITE');assert.equal(path,join(dir,'local-ca.pem'));assert.deepEqual(options,{flag:'wx',mode:0o600});state.certificate=Buffer.from(bytes);},
    readFile:async()=>{if(trustReadFailure)throw Error('PRIVATE_READ');return state.certificate.toString('utf8');},stat:async()=>({isSocket:()=>true})};
  const exec=async(file,args,env)=>{
    assert.equal(file,'docker');state.calls.push(args);state.environments.push(env);
    if(args[0]==='context')return JSON.stringify([{Endpoints:{docker:{Host:transport}}}]);
    assert.equal(args[0],'--host');assert.equal(args[1],transport);const a=args.slice(2);
    if(a[0]==='image'){
      assert.deepEqual(a,['image','inspect',IMAGE]); // No tag@digest or mutable lookup accepted.
      if(imageCase==='daemon')throw Object.assign(Error('PRIVATE_DAEMON_STDERR'),{code:'ENOENT'});
      if(imageCase==='lookup')throw Error('PRIVATE_INSPECT_STDERR');
      if(imageCase==='parse')return 'PRIVATE_MALFORMED_JSON';
      if(imageCase==='zero')return '[]';if(imageCase==='multiple')return '[{},{}]';
      if(imageCase==='id')return JSON.stringify([{Id:'PRIVATE_ID'}]);
      if(imageCase==='digest')return JSON.stringify([{Id:imageId,RepoDigests:['postgres@sha256:'+'e'.repeat(64)]}]);
      if(imageCase==='os')return JSON.stringify([{Id:imageId,RepoDigests:[IMAGE],Os:'windows',Architecture:'amd64'}]);
      if(imageCase==='arch')return JSON.stringify([{Id:imageId,RepoDigests:[IMAGE],Os:'linux',Architecture:'arm64'}]);
      if(imageFailure)throw Error('Immutable lookup unavailable');
      return JSON.stringify([{Id:badId?'invalid':imageId,Os:'linux',Architecture:badPlatform?'arm64':'amd64',RepoDigests:[badDigest?'postgres@sha256:'+'e'.repeat(64):IMAGE]}]);
    }
    if(a[0]==='run'){
      const name=a[a.indexOf('--name')+1];token=a[a.indexOf('--label')+1].split('=')[1];
      assert.ok(/^[a-f0-9]{64}$/.test(token));assert.ok(a.includes('--pull=never'));
      info={Id:id,Name:'/'+name,Config:{Image:badConfig?'postgres:18':IMAGE,Labels:{[OWNER_LABEL]:badOwner?'foreign':token}},Image:badImage?'sha256:'+'c'.repeat(64):imageId,
        NetworkSettings:{Ports:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort:'15432'}]}},HostConfig:{Tmpfs:{'/var/lib/postgresql':'','/local-tls':''},NetworkMode:'bridge'}};
      if(runFailure)throw Object.assign(Error('PRIVATE'),{code:'ETIMEDOUT'});return missingId?'':id;
    }
    if(a[0]==='inspect')return JSON.stringify([info]);
    if(a[0]==='ps')return info?id:'';
    if(a[0]==='exec'&&readinessFailure){controller.abort();throw Error('PRIVATE_READINESS');}
    if(a[0]==='exec'&&a[2]==='cat'){assert.deepEqual(a,['exec',id,'cat','/local-tls/server.crt']);if(tlsFailure)throw Error('PRIVATE_TLS');return certificateOutput??Buffer.from(rootCertificates[0].trimEnd()+'\n');}
    if(a[0]==='exec')return '';
    if(a[0]==='rm'){assert.equal(a[2],id);if(containerCleanupFailure)throw Error('PRIVATE_CONTAINER_REMOVE');return id;}
    throw Error('Unexpected mock command');
  };
  const pool=options=>{
    state.poolOptions.push(options);
    if(poolCreateFailure)throw Error('PRIVATE_POOL_CREATE');
    const query=async sql=>{
      if(proofFailure&&sql==='BEGIN READ ONLY')throw Object.assign(Error('PRIVATE_PROOF'),{code:'42501'});
      if(sql.includes('AS "readOnly"'))return {rows:[{database:'neondb',user:'neondb_owner',session:'neondb_owner',version,readOnly:'on',rolsuper:false,rolcreaterole:true,rolcreatedb:true,rolinherit:true,self_grant:'',owner:'neondb_owner'}]};
      if(sql.includes('AS schemas'))return {rows:[{schemas:blankFailure?1:0,roles:0}]};
      return {rows:[{version}]};
    };
    return {query,on(){if(poolListenerFailure)throw Error('PRIVATE_LISTENER');},end:async()=>{state.ended++;if(poolCleanupFailure)throw Error('PRIVATE_POOL_END');},connect:async()=>({query,release(){},connection:{stream:{authorized:true}}})};
  };
  return {state,dir,deps:{fs,exec,pool,signal:controller.signal},ownership:()=>({info,token})};
}
test('fully mocked fixture owns TLS/temp lifecycle, pins transport, cleans by ID',async()=>{
  const a=rig(),b=rig(),fa=await createLocalPg18({},a.deps),fb=await createLocalPg18({},b.deps);
  assert.notEqual(fa.ca,fb.ca);assert.ok(a.ownership().token!==b.ownership().token);
  const proof=await fa.proof();assert.equal(proof.version,180006);assert.equal(proof.tlsAuthorized,true);
  for(const options of a.state.poolOptions){assert.equal(options.host,'127.0.0.1');assert.equal(options.port,15432);assert.equal(options.ssl.rejectUnauthorized,true);assert.ok(options.ssl.ca.startsWith('-----BEGIN CERTIFICATE-----'));}
  await fa.cleanup();await fb.cleanup();assert.deepEqual(a.state.removed,[a.dir]);
  const calls=a.state.calls.map(x=>x.slice(2));const removal=calls.findIndex(x=>x[0]==='rm');
  assert.equal(calls[removal-1][0],'inspect');assert.equal(calls[removal-1][1],'a'.repeat(64));
});
test('runtime image mismatch prevents readiness/DB work and still removes owned resource',async()=>{
  const r=rig({badImage:true});await assert.rejects(createLocalPg18({},r.deps),e=>e.name==='LocalHarnessFailure');
  assert.equal(r.state.poolOptions.length,0);assert.ok(!r.state.calls.some(a=>a[2]==='exec'));assert.ok(r.state.calls.some(a=>a[2]==='rm'));
});
test('run timeout recovers by unique label and never deletes by name',async()=>{
  const r=rig({runFailure:true});await assert.rejects(createLocalPg18({},r.deps),e=>!JSON.stringify(e).includes('PRIVATE'));
  assert.ok(r.state.calls.some(a=>a[2]==='ps'));assert.ok(r.state.calls.some(a=>a[2]==='rm'&&a[4]==='a'.repeat(64)));
});
test('remote Docker endpoint rejected before run, no removal or DB work',async()=>{
  const r=rig({transport:'npipe:////remote/pipe/docker_engine'});await assert.rejects(createLocalPg18({},r.deps));
  assert.equal(r.state.poolOptions.length,0);assert.equal(r.state.calls.length,1);assert.deepEqual(r.state.removed,[r.dir]);
});
test('allowlisted Unix path must stat as socket before image/run/DB work',async()=>{
  const r=rig({transport:'unix:///var/run/docker.sock'});r.deps.fs.stat=async()=>({isSocket:()=>false});
  await assert.rejects(createLocalPg18({},r.deps));assert.equal(r.state.calls.length,1);assert.equal(r.state.poolOptions.length,0);
  assert.deepEqual(r.state.removed,[r.dir]);
});
test('parent Docker redirects cannot override explicit validated --host',async()=>{
  const r=rig(),env=cleanEnvironment({PATH:'safe',DOCKER_HOST:'tcp://remote:2375',DOCKER_CONTEXT:'remote'});
  const f=await createLocalPg18(env,r.deps);await f.cleanup();
  for(const value of r.state.environments){assert.equal(value.DOCKER_HOST,undefined);assert.equal(value.DOCKER_CONTEXT,undefined);}
  for(const args of r.state.calls.slice(1)){assert.equal(args[0],'--host');assert.equal(args[1],'npipe:////./pipe/dockerDesktopLinuxEngine');}
});
test('child trust and subsequent verification use only the proven fixture endpoint',async()=>{
  const r=rig();let fixture;
  await withLocalOperator({parent:{NODE_EXTRA_CA_CERTS:'PRIVATE'},create:async(base,options)=>{
    fixture=await createLocalPg18(base,{...r.deps,signal:options.signal});return fixture;
  },run:async env=>{
    assert.equal(env.NODE_EXTRA_CA_CERTS,fixture.ca);assert.ok(env.NODE_EXTRA_CA_CERTS!== 'PRIVATE');
    const u=new URL(env.DATABASE_DIRECT_URL);assert.equal(u.hostname,fixture.opts.host);assert.equal(Number(u.port),fixture.opts.port);
    assert.equal(env.NODE_TLS_REJECT_UNAUTHORIZED,undefined);return {status:'SUCCESS_COMMITTED'};
  }},async({run})=>{await run();const p=fixture.newPool({...fixture.opts,user:'neondb_owner'});await fixture.closePool(p);});
  assert.deepEqual(r.state.removed,[r.dir]);
});

for(const [name,options] of Object.entries({absent:{imageFailure:true},digest:{badDigest:true},id:{badId:true},platform:{badPlatform:true}}))test('immutable pre-run proof rejects '+name,async()=>{
  const r=rig(options);await assert.rejects(createLocalPg18({},r.deps));
  assert.ok(!r.state.calls.some(a=>a[2]==='run'));assert.equal(r.state.poolOptions.length,0);
});
test('repository digest authoritative despite unavailable tag@digest and divergent mutable tag',async()=>{
  const r=rig();const f=await createLocalPg18({},r.deps);await f.cleanup();
  const commands=r.state.calls.slice(1).map(a=>a.slice(2));
  assert.ok(IMAGE.startsWith('postgres@sha256:'));
  assert.deepEqual(commands.find(a=>a[0]==='image'),['image','inspect',IMAGE]);
  assert.ok(commands.find(a=>a[0]==='run').includes(IMAGE));
  assert.ok(commands.find(a=>a[0]==='run').includes('--pull=never'));
  assert.ok(!commands.some(a=>a[0]==='pull'||a.includes('postgres:18')));
});
test('mutable container invocation rejected before readiness and DB',async()=>{
  const r=rig({badConfig:true});await assert.rejects(createLocalPg18({},r.deps));
  assert.ok(!r.state.calls.some(a=>a[2]==='exec'));assert.equal(r.state.poolOptions.length,0);
});
test('actual PostgreSQL major checked independently of immutable image',async()=>{
  const r=rig({version:170006});await assert.rejects(createLocalPg18({},r.deps));
  assert.ok(r.state.calls.some(a=>a[2]==='rm'));assert.equal(r.state.ended,1);
});

for(const [option,expected] of Object.entries({imageFailure:'IMAGE_PRECHECK',runFailure:'CONTAINER_CREATE',missingId:'CONTAINER_CREATE',badOwner:'CONTAINER_IDENTITY',badImage:'CONTAINER_IDENTITY',tlsFailure:'TLS_SETUP',readinessFailure:'POSTGRES_READINESS',proofFailure:'LOCAL_TARGET_PREFLIGHT',blankFailure:'BLANK_STATE_PREFLIGHT',badVersion:'PG18_VERSION'}))test('observability preserves pre-supervisor '+expected+' / '+option,async()=>{
  const r=rig(option==='badVersion'?{version:170006}:{[option]:true});let report;
  await assert.rejects(withLocalOperator({parent:{},report:value=>{report=value;},create:async(base,options)=>createLocalPg18(base,{...options,...r.deps})},async()=>assert.fail('Must not reach supervisor')));
  assert.equal(report.harnessStage,expected);assert.equal(report.bootstrapExecution,'NOT_STARTED');assert.equal(report.executionCount,0);
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));assert.ok(!r.state.calls.some(a=>a[2]==='pull'));
  if(option==='missingId'||option==='runFailure')assert.equal(report.containerCleanup,'NOT_PROVEN');
  if(option==='badOwner')assert.ok(!r.state.calls.some(a=>a[2]==='rm'));
});

for(const [option,failed,last] of [
  ['tempCreateFailure','TEMP_CREATE','NONE'],['tlsFailure','CERT_COPY','TEMP_CREATE'],
  ['trustReadFailure','TRUST_READ','CERT_COPY'],['poolCreateFailure','POOL_CREATE','TRUST_READ'],
  ['poolListenerFailure','POOL_CREATE','TRUST_READ'],
])test('TLS substep failure / '+option,async()=>{
  const r=rig({[option]:true});let report;const events=[];
  await assert.rejects(withLocalOperator({parent:{},report:v=>{report=v;},create:(base,options)=>createLocalPg18(base,{...r.deps,...options,onTlsStep:v=>{events.push(v);options.onTlsStep(v);}})},async()=>assert.fail('No runtime execution')));
  assert.equal(report.harnessStage,'TLS_SETUP');assert.equal(report.validatedErrorCode,'UNCLASSIFIED');
  assert.equal(report.tlsFailedStep,failed);assert.equal(report.tlsLastCompletedStep,last);
  assert.equal(report.bootstrapExecution,'NOT_STARTED');assert.equal(report.executionCount,0);assert.equal(report.observedTransactionStatus,null);
  assert.equal(report.cleanupStatus,option==='tempCreateFailure'?'NOT_REQUIRED':'COMPLETED');
  assert.equal(report.containerCleanup,option==='tempCreateFailure'?'NOT_REQUIRED':'COMPLETED');
  assert.equal(report.tlsCleanup,option==='tempCreateFailure'?'NOT_REQUIRED':'COMPLETED');
  assert.equal(report.fixturePoolCleanup,option==='poolListenerFailure'?'COMPLETED':'NOT_REQUIRED');
  assert.equal(events.at(-1).tlsFailedStep,failed);assert.ok(validateHarnessResult(report));assert.ok(!JSON.stringify(report).includes('PRIVATE'));
});

test('complete TLS substeps are ordered and not proof of handshake',async()=>{
  const r=rig(),events=[];const fixture=await createLocalPg18({}, {...r.deps,onTlsStep:v=>events.push(v)});
  assert.deepEqual(events.map(v=>v.tlsLastCompletedStep),['TEMP_CREATE','CERT_COPY','TRUST_READ','POOL_CREATE']);
  assert.ok(events.every(v=>v.tlsFailedStep==='NONE'));assert.ok(r.state.poolOptions.every(v=>v.ssl.rejectUnauthorized===true));
  await fixture.cleanup();
});

for(const option of ['containerCleanupFailure','tlsCleanupFailure','poolCleanupFailure'])test('independent fixture resource cleanup / '+option,async()=>{
  const r=rig({[option]:true,...(option==='poolCleanupFailure'?{poolListenerFailure:true}:{tlsFailure:true})});let report;
  await assert.rejects(withLocalOperator({parent:{},report:v=>{report=v;},create:(base,options)=>createLocalPg18(base,{...r.deps,...options})},async()=>assert.fail('No execution')));
  assert.equal(report.harnessStage,'TLS_SETUP');assert.equal(report.cleanupStatus,'FAILED');
  assert.equal(report.containerCleanup,option==='containerCleanupFailure'?'FAILED':'COMPLETED');
  assert.equal(report.tlsCleanup,option==='tlsCleanupFailure'?'FAILED':'COMPLETED');
  assert.equal(report.fixturePoolCleanup,option==='poolCleanupFailure'?'FAILED':'NOT_REQUIRED');
  assert.equal(report.executionCount,0);assert.equal(report.observedTransactionStatus,null);assert.ok(validateHarnessResult(report));
});

for(const [imageCase,last,failed] of [
  ['daemon','NONE','IMMUTABLE_LOOKUP'],['lookup','NONE','IMMUTABLE_LOOKUP'],
  ['parse','IMMUTABLE_LOOKUP','INSPECT_PARSE'],['zero','INSPECT_PARSE','IMAGE_COUNT'],['multiple','INSPECT_PARSE','IMAGE_COUNT'],
  ['id','IMAGE_COUNT','IMAGE_ID'],['digest','IMAGE_ID','REPODIGEST'],['os','REPODIGEST','OS'],['arch','OS','ARCH'],
])test('image precheck safe failure / '+imageCase,async()=>{
  const r=rig({imageCase});let report;
  await assert.rejects(withLocalOperator({parent:{},report:v=>{report=v;},create:(base,options)=>createLocalPg18(base,{...r.deps,...options})},async()=>assert.fail('No execution')));
  assert.equal(report.harnessStage,'IMAGE_PRECHECK');assert.equal(report.imagePrecheckLastCompletedStep,last);assert.equal(report.imagePrecheckFailedStep,failed);
  assert.equal(report.containerCreation,'NOT_ATTEMPTED');assert.equal(report.bootstrapExecution,'NOT_STARTED');assert.equal(report.executionCount,0);
  assert.equal(report.cleanupStatus,'COMPLETED');assert.equal(report.tlsCleanup,'COMPLETED');assert.equal(report.containerCleanup,'NOT_REQUIRED');assert.equal(report.fixturePoolCleanup,'NOT_REQUIRED');
  assert.ok(!r.state.calls.some(a=>a[2]==='run'));assert.equal(r.state.poolOptions.length,0);assert.deepEqual(r.state.removed,[r.dir]);
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));assert.ok(validateHarnessResult(report));
});
test('image precheck success milestones preserve independent image ID and digest',async()=>{
  const r=rig(),events=[];const fixture=await createLocalPg18({}, {...r.deps,onImageStep:v=>events.push(v)});
  assert.deepEqual(events.map(v=>v.imagePrecheckLastCompletedStep),['IMMUTABLE_LOOKUP','INSPECT_PARSE','IMAGE_COUNT','IMAGE_ID','REPODIGEST','OS','ARCH','COMPLETED']);
  assert.ok(events.every(v=>v.imagePrecheckFailedStep==='NONE'));
  assert.notEqual(r.ownership().info.Image,IMAGE.split('@')[1]);await fixture.cleanup();
});

test('transport failure stays before image inspection with no fabricated image evidence',async()=>{
  const r=rig({transport:'tcp://127.0.0.1:2375'});let report;
  await assert.rejects(withLocalOperator({parent:{},report:v=>{report=v;},create:(base,options)=>createLocalPg18(base,{...r.deps,...options})},async()=>assert.fail('No execution')));
  assert.equal(report.harnessStage,'DOCKER_TRANSPORT');assert.equal(report.imagePrecheckLastCompletedStep,'NONE');assert.equal(report.imagePrecheckFailedStep,'NONE');
  assert.ok(!r.state.calls.some(a=>a[2]==='image'||a[2]==='run'));assert.ok(validateHarnessResult(report));
});

for(const [name,patch] of [['empty',{certificateOutput:Buffer.alloc(0)}],['oversized',{certificateOutput:Buffer.alloc(8193)}],['malformed',{certificateOutput:Buffer.from('PRIVATE_INVALID_CERT')}],['write',{certificateWriteFailure:true}]])test('certificate export failure keeps CERT_COPY and owned cleanup / '+name,async()=>{
  const r=rig(patch);let report;
  await assert.rejects(withLocalOperator({parent:{},report:v=>{report=v;},create:(base,options)=>createLocalPg18(base,{...r.deps,...options})},async()=>assert.fail('No supervisor')));
  assert.equal(report.harnessStage,'TLS_SETUP');assert.equal(report.tlsFailedStep,'CERT_COPY');assert.equal(report.tlsLastCompletedStep,'TEMP_CREATE');
  assert.equal(report.bootstrapExecution,'NOT_STARTED');assert.equal(report.executionCount,0);assert.equal(report.fixturePoolCleanup,'NOT_REQUIRED');assert.equal(r.state.poolOptions.length,0);
  assert.equal(report.containerCleanup,'COMPLETED');assert.equal(report.tlsCleanup,'COMPLETED');assert.equal(report.cleanupStatus,'COMPLETED');
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));assert.ok(validateHarnessResult(report));assert.ok(!r.state.calls.some(a=>a[2]==='cp'));
});
