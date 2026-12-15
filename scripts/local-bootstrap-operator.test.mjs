import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cleanEnvironment,proveTarget,localEnvironment,parseTerminal,withLocalOperator,runSupervisor,FROZEN_V4 } from './local-bootstrap-operator.mjs';

const target={host:'127.0.0.1',port:15432,database:'neondb',user:'neondb_owner'};
const proof={containerOwned:true,loopbackBinding:true,tmpfs:true,resolved:['127.0.0.1'],version:180006,database:'neondb',user:'neondb_owner',session:'neondb_owner',readOnly:'on',tlsAuthorized:true};
const terminal={status:'SUCCESS_COMMITTED',verificationRequired:true,failureStage:null,validatedErrorCode:null,stageDurationMs:null,cleanup:{status:'POOL_END_OK',validatedErrorCode:null,durationMs:2}};
const response=(value=terminal,status=0)=>({stdout:JSON.stringify(value)+'\n',stderr:'',status,signal:null});
const artifact=()=>readFile(new URL('../lib/services/postgres/production/PRODUCTION_BOOTSTRAP_V4.sql',import.meta.url));
function rig(changes={}){
  const state={created:0,cleaned:0,runs:0,env:null};
  const fixture={target,ca:'local-public-cert.pem',proof:async()=>proof,cleanup:async()=>{state.cleaned++;}};
  const deps={parent:{PATH:'safe'},artifact,create:async(_env,options)=>{state.created++;options.onContainer('OWNERSHIP_PROVEN');return fixture;},run:env=>{state.runs++;state.env=env;return terminal;},...changes};
  return {state,fixture,deps};
}
test('isolated environment never inherits Production credentials or dotenv/NODE_OPTIONS',()=>{
  const parent={PATH:'safe',DATABASE_DIRECT_URL:'PRIVATE',DB_EXPECTED_INSTANCE_ID:'PRIVATE',PRODUCTION_BOOTSTRAP_WRITE_APPROVED:'PRIVATE',BOOTSTRAP_MIGRATOR_PASSWORD:'PRIVATE',BOOTSTRAP_RUNTIME_PASSWORD:'PRIVATE',NODE_OPTIONS:'PRIVATE',DOTENV_CONFIG_PATH:'PRIVATE'};
  assert.deepEqual(cleanEnvironment(parent),{PATH:'safe'});
});
test('does not even read parent Production credential properties',()=>{
  const parent={PATH:'safe'};
  for(const key of ['DATABASE_DIRECT_URL','DB_EXPECTED_INSTANCE_ID','PRODUCTION_BOOTSTRAP_WRITE_APPROVED','BOOTSTRAP_MIGRATOR_PASSWORD','BOOTSTRAP_RUNTIME_PASSWORD'])Object.defineProperty(parent,key,{get(){throw Error('Must not read Production material');}});
  assert.deepEqual(cleanEnvironment(parent),{PATH:'safe'});
});
for(const value of ['postgresql://PRIVATE@remote/db','C:/PRIVATE.neon.tech/bin'])test('rejects remote material in allowed environment '+value.includes('postgresql'),()=>{
  assert.throws(()=>cleanEnvironment({PATH:value}));
});
for(const host of ['localhost','example.invalid','ep-example.neon.tech','::1'])test('reject non-exact loopback target '+host,()=>assert.throws(()=>proveTarget({...target,host},proof)));
for(const patch of [{version:170000},{version:190000},{containerOwned:false},{loopbackBinding:false},{tmpfs:false},{resolved:['192.0.2.1']},{database:'shared'},{user:'postgres'},{session:'postgres'},{readOnly:'off'},{tlsAuthorized:false}])test('runtime proof refuses '+Object.keys(patch)[0]+JSON.stringify(patch),()=>assert.throws(()=>proveTarget(target,{...proof,...patch})));
test('local UUID and distinct conforming secrets are fresh, never parent-derived',()=>{
  const a=localEnvironment({},target,'local-ca'),b=localEnvironment({},target,'local-ca');
  assert.ok(a.DB_EXPECTED_INSTANCE_ID!==b.DB_EXPECTED_INSTANCE_ID);assert.ok(a.BOOTSTRAP_MIGRATOR_PASSWORD!==b.BOOTSTRAP_MIGRATOR_PASSWORD);
  assert.ok(/^[a-f0-9-]{36}$/.test(a.DB_EXPECTED_INSTANCE_ID));assert.ok(/^[a-f0-9]{64}$/.test(a.BOOTSTRAP_MIGRATOR_PASSWORD));
  assert.ok(/^[a-f0-9]{64}$/.test(a.BOOTSTRAP_RUNTIME_PASSWORD));assert.ok(a.BOOTSTRAP_RUNTIME_PASSWORD!==a.BOOTSTRAP_MIGRATOR_PASSWORD);
  assert.equal(new URL(a.DATABASE_DIRECT_URL).hostname,'127.0.0.1');assert.equal(a.DATABASE_ENV,'production');
  assert.ok(a.PRODUCTION_BOOTSTRAP_WRITE_APPROVED===`BOOTSTRAP_V4:${FROZEN_V4}:${a.DB_EXPECTED_INSTANCE_ID}`);
  assert.equal(a.NODE_OPTIONS,undefined);
});
test('only supported supervisor is spawned, private worker output not inspected',async()=>{
  const source=await readFile(new URL('./local-bootstrap-operator.mjs',import.meta.url),'utf8');
  assert.ok(source.includes("['scripts/sec-production-bootstrap-supervisor.mjs','--execute']"));
  assert.ok(source.includes('await capture(process.execPath'));
  assert.ok(!source.includes('executeBootstrap('));assert.ok(!source.includes('console.'));
});
test('terminal exact shape and expected CLI exit accepted',()=>assert.deepEqual(parseTerminal(response()),terminal));
test('mocked subprocess receives the actual supervisor path and isolated env only',async()=>{
  const env=localEnvironment({},target,'local-ca');let calls=0;
  const result=await runSupervisor(env,{capture:async(executable,args,childEnv,options)=>{
    calls++;assert.equal(executable,process.execPath);assert.deepEqual(args,['scripts/sec-production-bootstrap-supervisor.mjs','--execute']);
    assert.equal(childEnv,env);assert.equal(childEnv.NODE_OPTIONS,undefined);assert.equal(options.signal,undefined);
    return response();
  }});assert.equal(calls,1);assert.deepEqual(result,terminal);
});
for(const patch of [{status:2},{signal:'SIGTERM'},{stderr:'PRIVATE'},{stdout:'PRIVATE\n'},{stdout:JSON.stringify({...terminal,secret:'PRIVATE'})},{stdout:JSON.stringify({...terminal,cleanup:{...terminal.cleanup,secret:'PRIVATE'}})},{stdout:JSON.stringify(terminal)+'\n'+JSON.stringify(terminal)}])test('bad terminal is rejected without echoing private output '+Object.keys(patch)[0],()=>{
  try{parseTerminal({...response(),...patch});assert.fail('Must reject');}catch(error){assert.ok(!String(error).includes('PRIVATE'));}
});
test('duplicate PRE_INSPECTION rollback exact exit 2 accepted',()=>{
  const value={...terminal,status:'FAILED_ROLLED_BACK',verificationRequired:false,failureStage:'PRE_INSPECTION',validatedErrorCode:'UNCLASSIFIED',stageDurationMs:1};
  assert.deepEqual(parseTerminal(response(value,2)),value);
});
test('proof precedes production-mode environment and supervisor; cleanup clears env',async()=>{
  const r=rig();r.fixture.proof=async()=>{assert.equal(r.state.runs,0);assert.equal(r.state.env,null);return proof;};
  const result=await withLocalOperator(r.deps,async({env,run})=>{assert.equal(env.DATABASE_ENV,'production');await run();});
  assert.equal(r.state.runs,1);assert.deepEqual(r.state.env,{});assert.equal(result.cleanupCompleted,true);assert.deepEqual(result.transaction,terminal);
});
test('bad runtime target proof stops before WRITE and still cleans fixture',async()=>{
  const r=rig();r.fixture.proof=async()=>({...proof,version:170006});
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()));assert.equal(r.state.runs,0);assert.equal(r.state.cleaned,1);
});
test('checksum mismatch stops before container creation or WRITE',async()=>{
  const r=rig({artifact:async()=>Buffer.from('changed')});
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()));assert.equal(r.state.created,0);assert.equal(r.state.runs,0);
});
test('body/verification failure always attempts cleanup and clears generated env',async()=>{
  const r=rig();let held;
  await assert.rejects(withLocalOperator(r.deps,async({env,run})=>{held=env;await run();throw Error('Controlled test failure');}));
  assert.equal(r.state.cleaned,1);assert.deepEqual(held,{});
});
test('supervisor failure always attempts cleanup',async()=>{
  const r=rig({run:()=>{throw Error('Controlled supervisor failure');}});
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()));assert.equal(r.state.cleaned,1);
});
test('cleanup failure reports separately and preserves observed transaction',async()=>{
  const r=rig();r.fixture.cleanup=async()=>{r.state.cleaned++;throw Error('PRIVATE');};
  await assert.rejects(withLocalOperator(r.deps,async({run})=>run()),error=>{
    assert.equal(error.metadata.cleanupStatus,'FAILED');assert.deepEqual(error.observedTransaction,terminal);return true;
  });assert.equal(r.state.cleaned,1);
});
