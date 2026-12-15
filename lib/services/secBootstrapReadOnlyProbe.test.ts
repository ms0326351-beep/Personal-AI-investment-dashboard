import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Pool,type PoolClient } from 'pg';
import { migrationConnection } from './postgres/migrationConnection';
import { inspectBootstrap } from './postgres/bootstrapVerification';
import { runBootstrapReadOnlyProbe,sanitizedProbeErrorCode,probeStages,probeEnvironmentKeys,
  type BootstrapProbeDependencies } from './postgres/bootstrapReadOnlyProbe';

const fixtureEnv=():NodeJS.ProcessEnv=>({NODE_ENV:'test',DATABASE_DIRECT_URL:'private-url-marker',DATABASE_ENV:'production',
  DB_EXPECTED_DATABASE:'neondb',DB_EXPECTED_INSTANCE_ID:randomUUID()});
function harness(options:{connectCode?:string;failQuery?:string;queryCode?:string;inspectCode?:string;
  inspection?:string;rollbackFailure?:boolean;releaseFailure?:boolean;endFailure?:boolean;
  badIdentity?:boolean;badCapabilities?:boolean;readOnly?:string;hangInspect?:boolean;
  useRealInspection?:boolean;hangRollback?:boolean;lateConnect?:boolean}={}){
  const calls={factory:0,connect:0,release:0,end:0,inspect:0,queries:[] as string[]};
  const dangerous=Object.assign(new Error('private-message-marker'),{code:options.queryCode??'42501',
    stack:'private-stack-marker',detail:'private-detail-marker',hint:'private-hint-marker',context:'private-context-marker'});
  const client=Object.assign(new EventEmitter(),{
    async query(sql:string){
      calls.queries.push(sql);
      assert.ok(sql==='BEGIN READ ONLY'||sql==='SHOW transaction_read_only'||sql==='ROLLBACK'||/^SELECT\b/.test(sql));
      if(sql==='ROLLBACK'&&options.hangRollback)return new Promise<never>(()=>{});
      if(sql===options.failQuery||sql==='ROLLBACK'&&options.rollbackFailure)throw dangerous;
      if(sql==='SHOW transaction_read_only')return {rows:[{transaction_read_only:options.readOnly??'on'}]};
      if(sql.includes('AS operator'))return {rows:[{database:'neondb',operator:options.badIdentity?'wrong':'neondb_owner',
        session:'neondb_owner',version:180006,read_only:'on',secret:'private-row-marker'}]};
      if(sql.includes('r.rolsuper'))return {rows:[{rolsuper:false,rolcreaterole:true,rolcreatedb:true,rolinherit:true,
        database_owner:true,database_create:true,owner_usage:true,owner_set:true,self_grant:'',schemas:options.badCapabilities?1:0,roles:0}]};
      if(sql.startsWith('SELECT current_database() AS name'))return {rows:[{name:'neondb',admin:'neondb_owner',version:180006}]};
      return {rows:[]};
    },
    release(){calls.release++;if(options.releaseFailure)throw dangerous;},
  }) as unknown as PoolClient;
  const pool=Object.assign(new EventEmitter(),{
    async connect(){calls.connect++;if(options.connectCode)throw Object.assign(new Error('private-connect-marker'),{code:options.connectCode});
      if(options.lateConnect)await new Promise(r=>setTimeout(r,30));return client;},
    async end(){calls.end++;if(options.endFailure)throw dangerous;},
  }) as unknown as Pool;
  const deps:BootstrapProbeDependencies={
    connection:env=>{calls.factory++;return {pool,target:{environment:'production',databaseName:'neondb',databaseInstanceId:env.DB_EXPECTED_INSTANCE_ID!},mode:'direct'};},
    inspect:options.useRealInspection?inspectBootstrap:async()=>{calls.inspect++;
      if(options.hangInspect)return new Promise<never>(()=>{});
      if(options.inspectCode)throw Object.assign(new Error('private-inspection-marker'),{code:options.inspectCode});
      return {status:options.inspection??'NOT_BOOTSTRAPPED'} as Awaited<ReturnType<typeof inspectBootstrap>>;
    },
  };
  return {calls,deps};
}
const run=(env:NodeJS.ProcessEnv,deps:BootstrapProbeDependencies)=>runBootstrapReadOnlyProbe(env,{explicitReadOnly:true},deps);
const cleared=(env:NodeJS.ProcessEnv)=>{for(const key of probeEnvironmentKeys)assert.equal(env[key],undefined);};

test('probe exact stage sequence, safe output and one connection; no WRITE queries',async()=>{
  const h=harness(),env=fixtureEnv(),id=env.DB_EXPECTED_INSTANCE_ID!;
  const result=await run(env,h.deps);
  assert.equal(result.overallStatus,'PASS');assert.equal(result.failedStage,null);assert.equal(result.validatedErrorCode,null);
  assert.equal(result.bootstrapInspection,'NOT_BOOTSTRAPPED');assert.equal(result.cleanupCompleted,true);
  assert.deepEqual(Object.keys(result.stages),[...probeStages]);
  for(const s of probeStages){assert.equal(result.stages[s].status,'PASS');assert.ok(Number.isFinite(result.stages[s].durationMs)&&result.stages[s].durationMs>=0);}
  assert.deepEqual([h.calls.factory,h.calls.connect,h.calls.release,h.calls.end,h.calls.inspect],[1,1,1,1,1]);
  assert.equal(h.calls.queries[0],'BEGIN READ ONLY');assert.equal(h.calls.queries.at(-1),'ROLLBACK');
  const output=JSON.stringify(result);assert.ok(!output.includes(id));assert.doesNotMatch(output,/private-|neondb_owner/);cleared(env);
});

for(const key of ['PRODUCTION_BOOTSTRAP_WRITE_APPROVED','BOOTSTRAP_MIGRATOR_PASSWORD','BOOTSTRAP_RUNTIME_PASSWORD']){
  for(const value of ['', 'private-secret-marker'])test(`probe rejects present ${key}, even empty, before pool construction`,async()=>{
    const h=harness(),env={...fixtureEnv(),[key]:value};const result=await run(env,h.deps);
    assert.equal(result.failedStage,'CONFIGURATION');assert.equal(result.stages.CONNECT.status,'NOT_RUN');
    assert.equal(h.calls.factory,0);assert.equal(h.calls.connect,0);assert.equal(result.cleanupCompleted,true);cleared(env);
    assert.doesNotMatch(JSON.stringify(result),/private-secret-marker/);
  });
}
test('probe explicit mode and target settings fail closed with environment cleanup',async()=>{
  for(const patch of [{DATABASE_ENV:'test'},{DB_EXPECTED_DATABASE:'other'},{DB_EXPECTED_INSTANCE_ID:'invalid'}]){
    const h=harness(),env={...fixtureEnv(),...patch};const r=await run(env,h.deps);
    assert.equal(r.failedStage,'CONFIGURATION');assert.equal(h.calls.factory,0);cleared(env);
  }
  const h=harness(),env=fixtureEnv();const r=await runBootstrapReadOnlyProbe(env,{explicitReadOnly:false},h.deps);
  assert.equal(r.failedStage,'CONFIGURATION');assert.equal(h.calls.factory,0);cleared(env);
});
test('connection factory failure is CONFIGURATION and sanitized',async()=>{
  const h=harness(),env=fixtureEnv();h.deps.connection=()=>{throw Error('private-url-marker');};
  const r=await run(env,h.deps);assert.equal(r.failedStage,'CONFIGURATION');assert.equal(r.validatedErrorCode,'UNCLASSIFIED');
  assert.equal(r.cleanupCompleted,true);assert.equal(h.calls.connect,0);cleared(env);
});
test('actual migrationConnection preserves pg TLS/timeouts and exactly one intercepted connection attempt',async t=>{
  let connects=0;
  t.mock.method(Pool.prototype,'connect',function(this:Pool){
    connects++;
    assert.deepEqual(this.options.ssl,{rejectUnauthorized:true});
    assert.equal(this.options.max,1);assert.equal(this.options.connectionTimeoutMillis,10000);
    assert.equal(this.options.query_timeout,15000);
    throw Object.assign(new Error('private-connect-marker'),{code:'ECONNREFUSED'});
  });
  const url=new URL('postgresql://localhost/neondb');url.username='local_fixture';url.password=randomUUID().replaceAll('-','');
  const env={...fixtureEnv(),DATABASE_DIRECT_URL:url.toString()};
  const r=await run(env,{connection:migrationConnection,inspect:inspectBootstrap});
  assert.equal(r.stages.CONFIGURATION.status,'PASS');assert.equal(r.failedStage,'CONNECT');
  assert.equal(r.validatedErrorCode,'ECONNREFUSED');assert.equal(r.cleanupCompleted,true);assert.equal(connects,1);cleared(env);
});
for(const code of ['28P01','ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT'])test(`CONNECT ${code}, no retry, no SQL, pool ended`,async()=>{
  const h=harness({connectCode:code}),env=fixtureEnv();const r=await run(env,h.deps);
  assert.equal(r.failedStage,'CONNECT');assert.equal(r.validatedErrorCode,code);assert.equal(r.cleanupCompleted,true);
  assert.equal(h.calls.connect,1);assert.equal(h.calls.queries.length,0);assert.equal(h.calls.release,0);assert.equal(h.calls.end,1);
  assert.equal(r.stages.ROLLBACK.status,'NOT_RUN');cleared(env);
});
for(const [name,opts,expected] of [
  ['BEGIN_READ_ONLY SQL failure',{failQuery:'BEGIN READ ONLY'},'BEGIN_READ_ONLY'],
  ['read-only confirmation off',{readOnly:'off'},'BEGIN_READ_ONLY'],
  ['identity mismatch',{badIdentity:true},'IDENTITY'],
  ['capability/schema drift',{badCapabilities:true},'CAPABILITIES'],
  ['inspection SQL failure',{inspectCode:'42501'},'BOOTSTRAP_INSPECTION'],
  ['inspection unexpected result',{inspection:'VERIFIED'},'BOOTSTRAP_INSPECTION'],
] as const)test(name+' cleans up without WRITE or record leakage',async()=>{
  const h=harness(opts),env=fixtureEnv();const r=await run(env,h.deps);
  assert.equal(r.overallStatus,'FAIL');assert.equal(r.failedStage,expected);assert.equal(r.cleanupCompleted,true);
  assert.equal(h.calls.release,1);assert.equal(h.calls.end,1);assert.equal(h.calls.queries.at(-1),'ROLLBACK');
  assert.doesNotMatch(JSON.stringify(r),/private-|uuid|password|postgresql:\/\//i);cleared(env);
});
for(const [name,opts,stage] of [
  ['rollback',{rollbackFailure:true},'ROLLBACK'],['release',{releaseFailure:true},'ROLLBACK'],['pool end',{endFailure:true},'POOL_END'],
] as const)test(name+' failure makes cleanup incomplete but always attempts release/end/env cleanup',async()=>{
  const h=harness(opts),env=fixtureEnv();const r=await run(env,h.deps);
  assert.equal(r.failedStage,stage);assert.equal(r.cleanupCompleted,false);assert.equal(r.overallStatus,'FAIL');
  assert.equal(h.calls.release,1);assert.equal(h.calls.end,1);cleared(env);
});
test('primary stage/error preserved when rollback and pool end also fail',async()=>{
  const h=harness({inspectCode:'55P03',rollbackFailure:true,endFailure:true}),env=fixtureEnv();const r=await run(env,h.deps);
  assert.equal(r.failedStage,'BOOTSTRAP_INSPECTION');assert.equal(r.validatedErrorCode,'55P03');
  assert.equal(r.stages.ROLLBACK.status,'FAIL');assert.equal(r.stages.POOL_END.status,'FAIL');cleared(env);
});
test('inspection and rollback timeouts are bounded, release/end still happen',async()=>{
  for(const opts of [{hangInspect:true},{hangRollback:true}]){
    const h=harness(opts),env=fixtureEnv();h.deps.timeoutMs=10;const r=await run(env,h.deps);
    assert.equal(r.validatedErrorCode,'ETIMEDOUT');assert.equal(h.calls.release,1);assert.equal(h.calls.end,1);cleared(env);
  }
});
test('late connection after bounded CONNECT is destroyed without SQL',async()=>{
  const h=harness({lateConnect:true}),env=fixtureEnv();h.deps.timeoutMs=5;const r=await run(env,h.deps);
  assert.equal(r.failedStage,'CONNECT');await new Promise(r=>setTimeout(r,40));
  assert.equal(h.calls.release,1);assert.equal(h.calls.end,1);assert.equal(h.calls.queries.length,0);cleared(env);
});
test('actual existing inspectBootstrap blank-state SELECT path is reused without artifact execution',async()=>{
  const h=harness({useRealInspection:true});const r=await run(fixtureEnv(),h.deps);
  assert.equal(r.overallStatus,'PASS');assert.equal(r.bootstrapInspection,'NOT_BOOTSTRAPPED');
  assert.ok(h.calls.queries.some(s=>s.includes('FROM pg_namespace')));
  assert.ok(h.calls.queries.some(s=>s.includes('FROM pg_roles')));
});
test('only SQLSTATE and exact non-SQL allowlist are emitted; raw errors/getters never escape',()=>{
  for(const code of ['42501','57014','28P01','ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT'])assert.equal(sanitizedProbeErrorCode({code}),code);
  for(const code of ['CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','private-secret-marker','42501\nprivate',null,42501])assert.equal(sanitizedProbeErrorCode({code}),'UNCLASSIFIED');
  assert.equal(sanitizedProbeErrorCode({get code(){throw Error('private');}}),'UNCLASSIFIED');
  assert.equal(sanitizedProbeErrorCode(null),'UNCLASSIFIED');
});
test('source/CLI contains no write execution, dotenv or raw exception logging',async()=>{
  for(const file of ['./postgres/bootstrapReadOnlyProbe.ts','../../scripts/sec-production-readonly-probe.ts']){
    const source=await readFile(new URL(file,import.meta.url),'utf8');
    assert.doesNotMatch(source,/\bbootstrapConfig\b|\bexecuteBootstrap\b|dotenv|console\.(error|warn)|error\.(message|stack|detail|hint)/);
  }
});
test('standalone real tsx CLI safely loads and refuses no-credential process with zero DB boundary calls',()=>{
  const require=createRequire(import.meta.url),dir=mkdtempSync(join(tmpdir(),'sec-probe-loading-'));
  try{
    const guard=join(dir,'guard.cjs');writeFileSync(guard,`const pg=require(${JSON.stringify(require.resolve('pg'))});let calls=0;
for(const type of [pg.Pool,pg.Client])for(const method of ['connect','query'])type.prototype[method]=function(){calls++;throw Error('Unexpected DB call');};
process.on('exit',()=>console.error('DB_BOUNDARY_CALLS='+calls));`);
    const env:NodeJS.ProcessEnv={NODE_ENV:'test',PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,LOCALAPPDATA:process.env.LOCALAPPDATA};
    const r=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs','--conditions=react-server','--import',pathToFileURL(guard).href,
      'scripts/sec-production-readonly-probe.ts','--read-only'],{cwd:resolve(import.meta.dirname,'../..'),env,encoding:'utf8',timeout:15000});
    assert.equal(r.status,1);assert.equal(r.error,undefined);assert.equal(r.stderr.trim(),'DB_BOUNDARY_CALLS=0');
    const result=JSON.parse(r.stdout);assert.equal(result.failedStage,'CONFIGURATION');assert.equal(result.cleanupCompleted,true);
    assert.doesNotMatch(r.stdout,/MODULE_NOT_FOUND|private-|postgresql:\/\//);
  }finally{assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('sec-probe-loading-'));rmSync(dir,{recursive:true,force:true});}
});
