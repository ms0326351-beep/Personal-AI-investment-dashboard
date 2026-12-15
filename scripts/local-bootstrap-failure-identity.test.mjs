import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cleanEnvironment } from './local-bootstrap-operator.mjs';

test('actual tsx CJS/ESM duplicates share trusted failure branding and cleanup evidence',()=>{
  const source=`
    import assert from 'node:assert/strict';import {createRequire} from 'node:module';
    const require=createRequire(import.meta.url);
    const esm=await import('./scripts/local-bootstrap-safety.mjs');
    const cjs=require('./scripts/local-bootstrap-safety.mjs');
    const {withLocalOperator}=await import('./scripts/local-bootstrap-operator.mjs');
    const {validateHarnessResult}=await import('./scripts/local-bootstrap-observability.mjs');
    assert.notEqual(esm.failure,cjs.failure,'Must exercise distinct startup loader identities');
    const a=esm.failure('TLS_SETUP',{code:'42501'},'OK'),b=cjs.failure('TLS_SETUP',{code:'42501'},'OK');
    assert.ok(cjs.isHarnessFailure(a));assert.ok(esm.isHarnessFailure(b));
    assert.equal(esm.isHarnessFailure({...b}),false);assert.equal(cjs.isHarnessFailure({...a}),false);
    assert.equal(esm.isHarnessFailure({metadata:b.metadata,code:b.code,name:b.name}),false);
    // Actual CJS-loaded fixture -> ESM operator boundary, all external work mocked.
    const {createLocalPg18}=require('./scripts/local-bootstrap-pg18-fixture.mjs');
    const {tmpdir}=await import('node:os');const {join}=await import('node:path');
    const image='postgres@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722';
    const id='a'.repeat(64),imageId='sha256:'+'b'.repeat(64);let info,containerRemovals=0,tlsRemovals=0,actualFixtureReport;
    const deps={fs:{mkdtemp:async()=>join(tmpdir(),'local-bootstrap-tls-identity-mock'),rm:async()=>{tlsRemovals++;},readFile:async()=>assert.fail('Copy fails first')},
      pool:()=>assert.fail('No Pool boundary'),exec:async(_file,args)=>{
        if(args[0]==='context')return JSON.stringify([{Endpoints:{docker:{Host:'npipe:////./pipe/dockerDesktopLinuxEngine'}}}]);
        const a=args.slice(2);
        if(a[0]==='image')return JSON.stringify([{Id:imageId,Os:'linux',Architecture:'amd64',RepoDigests:[image]}]);
        if(a[0]==='run'){info={Id:id,Name:'/'+a[a.indexOf('--name')+1],Image:imageId,Config:{Image:image,Labels:{'investment-dashboard.invocation':a[a.indexOf('--label')+1].split('=')[1]}},NetworkSettings:{Ports:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort:'15432'}]}},HostConfig:{Tmpfs:{'/var/lib/postgresql':'','/local-tls':''},NetworkMode:'bridge'}};return id;}
        if(a[0]==='inspect')return JSON.stringify([info]);
        if(a[0]==='exec'&&a[2]==='cat')throw Object.assign(new Error('PRIVATE_COPY'),{code:'42501'});
        if(a[0]==='exec')return '';
        if(a[0]==='rm'){containerRemovals++;return id;}assert.fail('Unexpected external boundary');
      }};
    await assert.rejects(withLocalOperator({parent:{},report:v=>{actualFixtureReport=v;},create:(base,options)=>createLocalPg18(base,{...deps,...options})},async()=>assert.fail('No execution')));
    assert.equal(containerRemovals,1);assert.equal(tlsRemovals,1);assert.equal(actualFixtureReport.cleanupStatus,'COMPLETED');
    assert.equal(actualFixtureReport.containerCleanup,'COMPLETED');assert.equal(actualFixtureReport.tlsCleanup,'COMPLETED');
    assert.equal(actualFixtureReport.tlsFailedStep,'CERT_COPY');assert.equal(actualFixtureReport.tlsLastCompletedStep,'TEMP_CREATE');
    assert.equal(actualFixtureReport.validatedErrorCode,'42501');assert.ok(validateHarnessResult(actualFixtureReport));
    for(const mode of ['complete','failed','unproven','not-applicable']){
      let report;
      await assert.rejects(withLocalOperator({parent:{},report:v=>{report=v;},create:async(_env,options)=>{
        options.onStage('TLS_SETUP');
        if(mode!=='not-applicable')options.onContainer('OWNERSHIP_PROVEN');
        options.onTlsStep({tlsLastCompletedStep:mode==='not-applicable'?'NONE':'TEMP_CREATE',tlsFailedStep:mode==='not-applicable'?'TEMP_CREATE':'CERT_COPY'});
        const evidence=mode==='unproven'?{}:{fixtureCleanup:{pools:'NOT_REQUIRED',container:mode==='not-applicable'?'NOT_REQUIRED':'OK',files:mode==='not-applicable'?'NOT_REQUIRED':mode==='failed'?'FAILED':'OK'}};
        throw cjs.failure('TLS_SETUP',{code:'42501'},mode==='unproven'?'NOT_RUN':mode==='failed'?'FAILED':'OK',null,evidence);
      }},async()=>assert.fail('No fixture/runtime execution')));
      assert.equal(report.harnessStage,'TLS_SETUP');assert.equal(report.validatedErrorCode,'42501');
      assert.equal(report.bootstrapExecution,'NOT_STARTED');assert.equal(report.executionCount,0);assert.equal(report.observedTransactionStatus,null);
      assert.equal(report.cleanupStatus,{complete:'COMPLETED',failed:'FAILED',unproven:'PARTIAL','not-applicable':'NOT_REQUIRED'}[mode]);
      assert.equal(report.containerCleanup,mode==='not-applicable'?'NOT_REQUIRED':mode==='unproven'?'NOT_PROVEN':'COMPLETED');
      assert.equal(report.tlsCleanup,mode==='not-applicable'?'NOT_REQUIRED':mode==='unproven'?'NOT_PROVEN':mode==='failed'?'FAILED':'COMPLETED');
      assert.ok(validateHarnessResult(report));
    }
    // A forged object must not make unproven cleanup appear completed.
    let forged;
    await assert.rejects(withLocalOperator({parent:{},report:v=>{forged=v;},create:async(_env,o)=>{
      o.onStage('TLS_SETUP');o.onContainer('OWNERSHIP_PROVEN');o.onTlsStep({tlsLastCompletedStep:'TEMP_CREATE',tlsFailedStep:'CERT_COPY'});
      throw {code:'42501',metadata:{cleanupStatus:'OK'},fixtureCleanup:{pools:'OK',container:'OK',files:'OK'}};
    }},async()=>{}));
    assert.equal(forged.cleanupStatus,'PARTIAL');assert.equal(forged.containerCleanup,'NOT_PROVEN');
    // Existing transaction/first-failure evidence survives a cross-loader cleanup failure.
    let preserved;
    const target={host:'127.0.0.1',port:15432,database:'neondb',user:'neondb_owner'};
    const fixture={target,ca:'local-mock',proof:async()=>({containerOwned:true,loopbackBinding:true,tmpfs:true,resolved:['127.0.0.1'],version:180006,database:'neondb',user:'neondb_owner',session:'neondb_owner',readOnly:'on',tlsAuthorized:true}),cleanup:async()=>{
      throw cjs.failure('CLEANUP',{code:'ETIMEDOUT'},'FAILED',null,{resourceCleanup:{pools:'FAILED',container:'OK',files:'OK'}});
    }};
    await assert.rejects(withLocalOperator({parent:{},create:async(_env,o)=>{o.onContainer('OWNERSHIP_PROVEN');return fixture;},report:v=>{preserved=v;},run:async()=>({status:'SUCCESS_COMMITTED'})},async({run})=>{await run();throw cjs.failure('VERIFICATION',{code:'42501'});}));
    assert.equal(preserved.harnessStage,'VERIFICATION');assert.equal(preserved.validatedErrorCode,'42501');
    assert.equal(preserved.observedTransactionStatus,'SUCCESS_COMMITTED');assert.equal(preserved.bootstrapExecution,'TERMINAL_RESULT_OBSERVED');assert.equal(preserved.executionCount,'UNKNOWN');
    assert.equal(preserved.cleanupStatus,'FAILED');assert.equal(preserved.fixturePoolCleanup,'FAILED');assert.equal(preserved.containerCleanup,'COMPLETED');
    console.log(JSON.stringify({distinctLoaders:true,crossRecognition:true,cleanupPropagation:true,forgeryRejected:true,transactionPreserved:true}));
  `;
  const result=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',source],{
    env:{...cleanEnvironment(process.env),NODE_ENV:'test'},encoding:'utf8',timeout:30000,maxBuffer:65536,
  });
  assert.equal(result.status,0,'Local identity regression must succeed; child streams are not forwarded');
  assert.deepEqual(JSON.parse(result.stdout),{distinctLoaders:true,crossRecognition:true,cleanupPropagation:true,forgeryRejected:true,transactionPreserved:true});
});
