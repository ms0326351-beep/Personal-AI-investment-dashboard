import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID,randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Pool,PoolClient } from 'pg';
import { bootstrapDurationMs,bootstrapErrorCode,endBootstrapPool,executeBootstrap,type BootstrapStage,type BootstrapExecutionConfig } from './postgres/bootstrapExecution';
import { loadBootstrapArtifact,prepareBootstrap } from './postgres/productionBootstrap';
import { inspectBootstrap } from './postgres/bootstrapVerification';

// All pg boundaries below are in-process fakes: no sockets or SQL execution.
async function fixture(failure?:BootstrapStage,rollbackFails=false,refusal:boolean|'pre'=false,reuse?:BootstrapExecutionConfig){
  const id=reuse?.target.databaseInstanceId??randomUUID(),{manifest}=await loadBootstrapArtifact();
  const config=reuse??{target:{environment:'production' as const,databaseName:'neondb',databaseInstanceId:id},preparation:{
    environment:'production' as const,database:'neondb' as const,postgresMajor:18 as const,instanceUuid:id,
    migratorPassword:randomBytes(32).toString('hex'),runtimePassword:randomBytes(32).toString('hex'),
    operatorTargetConfirmed:true,uuidStoredOutsideRepository:true,rolesReviewed:true,restoreCapabilityReviewed:true,
    restorePointReviewed:true,forwardFixReviewed:true}};
  const secretError=()=>Object.assign(new Error('PRIVATE_MESSAGE'),{code:'42501',stack:'PRIVATE_STACK',detail:'PRIVATE_DETAIL',hint:'PRIVATE_HINT',where:'PRIVATE_CONTEXT'});
  let inspection=0,written=false,connects=0,released:boolean|undefined;
  const sqls:string[]=[];
  const query=async(sql:string,args?:unknown[])=>{
    sqls.push(sql);
    if(sql==='ROLLBACK'){if(rollbackFails)throw secretError();return {rows:[]};}
    let stage:BootstrapStage;
    if(sql==='BEGIN')stage='BEGIN';
    else if(sql==='COMMIT')stage='COMMIT';
    else if(sql.includes('CREATE SCHEMA sec_admin;')){stage='BOOTSTRAP_SQL';written=true;}
    else if(sql.includes('SET LOCAL lock_timeout'))stage='PREAMBLE';
    else {
      if(sql.startsWith('SELECT current_database() AS name'))inspection++;
      stage=inspection===1?'PRE_INSPECTION':'POST_INSPECTION';
    }
    if(stage===failure)throw secretError();
    const rows:Record<string,unknown>[]=[];
    if(sql.startsWith('SELECT current_database() AS name'))rows.push({name:'neondb',admin:'neondb_owner',version:180006});
    else if(refusal==='pre'&&sql.includes('FROM pg_namespace WHERE'))rows.push({oid:10,nspname:'sec_admin',owner:'neondb_owner'});
    else if(!written||refusal)return {rows};
    else if(sql.includes('FROM pg_namespace WHERE'))rows.push({oid:10,nspname:'sec_admin',owner:'neondb_owner'},{oid:11,nspname:'sec_app',owner:'investment_dashboard_migrator'});
    else if(sql.includes('FROM pg_roles WHERE'))for(const [oid,rolname] of [[20,'investment_dashboard_runtime'],[21,'investment_dashboard_migrator']])rows.push({oid,rolname,rolcanlogin:true,rolinherit:false,rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false,rolbypassrls:false});
    else if(sql.startsWith('SELECT n.nspname,c.relname'))for(const relname of ['database_identity','database_identity_pkey','database_identity_database_instance_id_key','bootstrap_history','bootstrap_history_pkey'])rows.push({nspname:'sec_admin',relname,relkind:relname==='database_identity'||relname==='bootstrap_history'?'r':'i',owner:'neondb_owner'});
    else if(sql.startsWith('SELECT singleton'))rows.push({singleton:true,environment:'production',database_instance_id:id,created_at:new Date()});
    else if(sql.startsWith('SELECT version,template'))rows.push({version:4,template_sha256:manifest.actions[0].sha256,status:'COMPLETE',completed_at:new Date()});
    else if(sql.includes('SELECT count(*)'))rows.push({n:0});
    else if(sql.includes("'database' AS kind"))rows.push({kind:'schema',object:'public',grantee:'0',grantee_name:null,privilege_type:'USAGE',is_grantable:false});
    else if(sql.startsWith('SELECT has_database_privilege'))rows.push({connect:true,create_db:false,temp_db:false,public_create:false,admin_usage:true,admin_create:false,app_usage:true,app_create:args?.[0]==='investment_dashboard_migrator',identity_select:true});
    else if(sql.startsWith('SELECT has_table_privilege'))rows.push({granted:args?.[1]==='sec_admin.database_identity'&&args?.[2]==='SELECT'});
    else if(sql.startsWith('SELECT defaclnamespace'))rows.push({defaclnamespace:0,defaclobjtype:'f',defaclacl:[]});
    return {rows};
  };
  const pool={connect:async()=>{connects++;if(failure==='CONNECT')throw secretError();return {query,release:(broken:boolean)=>{released=broken;}};},
    end:async()=>{if(failure==='POOL_END')throw secretError();}} as unknown as Pool;
  return {config,pool,sqls,id,stats:()=>({connects,released})};
}

for(const stage of ['CONNECT','BEGIN','PREAMBLE','PRE_INSPECTION','BOOTSTRAP_SQL','POST_INSPECTION','COMMIT'] as const){
  test(`observability: ${stage} preserves first failure and sanitized output`,async()=>{
    const f=await fixture(stage),r=await executeBootstrap(f.pool,f.config);
    assert.equal(r.status,stage==='COMMIT'?'UNKNOWN_COMMIT':'FAILED_ROLLED_BACK');
    assert.equal(r.verificationRequired,stage==='COMMIT');assert.equal(r.failureStage,stage);assert.equal(r.validatedErrorCode,'42501');
    assert.ok(r.stageDurationMs!==null&&r.stageDurationMs>=0);assert.equal(f.stats().connects,1);
    assert.equal(f.sqls.includes('ROLLBACK'),stage!=='CONNECT'&&stage!=='COMMIT');
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE_|postgres|PASSWORD|CREATE SCHEMA/);assert.ok(!JSON.stringify(r).includes(f.id));
  });
}
test('verifier classification refusal is distinct from inspection exception',async()=>{
  const f=await fixture(undefined,false,true),r=await executeBootstrap(f.pool,f.config);
  assert.equal(r.status,'FAILED_ROLLED_BACK');assert.equal(r.failureStage,'VERIFICATION_CLASSIFICATION');assert.equal(r.validatedErrorCode,'UNCLASSIFIED');
});
test('rollback and shutdown failures preserve original stage/code and UNKNOWN classification',async()=>{
  const f=await fixture('BOOTSTRAP_SQL',true),r=await executeBootstrap(f.pool,f.config);
  assert.equal(r.status,'UNKNOWN_COMMIT');assert.equal(r.failureStage,'BOOTSTRAP_SQL');assert.equal(r.validatedErrorCode,'42501');
  assert.equal(f.stats().released,true);
  assert.equal((await endBootstrapPool({end:async()=>{throw {code:'ECONNRESET'};}} as unknown as Pool))?.failureStage,'POOL_END');
  assert.equal(r.failureStage,'BOOTSTRAP_SQL');assert.equal(r.validatedErrorCode,'42501');
});
test('success preserves exact SQL ordering and one unsplit bootstrap body',async()=>{
  const f=await fixture(),r=await executeBootstrap(f.pool,f.config);
  assert.deepEqual(r,{status:'SUCCESS_COMMITTED',verificationRequired:true,failureStage:null,validatedErrorCode:null,stageDurationMs:null});
  assert.equal(f.sqls[0],'BEGIN');assert.ok(f.sqls[1].includes('SET LOCAL lock_timeout'));
  assert.equal(f.sqls.filter(s=>s.includes('CREATE SCHEMA sec_admin;')).length,1);
  assert.equal(f.sqls.at(-1),'COMMIT');assert.equal(f.stats().released,false);
  assert.equal(await endBootstrapPool(f.pool),null);assert.equal(r.failureStage,null);
});
test('pool shutdown failure preserves committed status, records shutdown metadata',async()=>{
  const f=await fixture('POOL_END'),r=await executeBootstrap(f.pool,f.config);
  const shutdown=await endBootstrapPool(f.pool);assert.equal(r.status,'SUCCESS_COMMITTED');
  assert.equal(r.failureStage,null);assert.equal(r.validatedErrorCode,null);
  assert.equal(shutdown?.failureStage,'POOL_END');assert.equal(shutdown?.validatedErrorCode,'42501');
});
test('SQLSTATE syntax/network allowlist only; never read other error properties',()=>{
  for(const code of ['42501','28P01','57014','ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT']){
    assert.equal(bootstrapErrorCode({code,get message(){throw Error();},get stack(){throw Error();},get detail(){throw Error();}}),code);
  }
  for(const code of [undefined,null,123,'PRIVATE_MESSAGE','42501\n','ERR_TLS_CERT_ALTNAME_INVALID'])assert.equal(bootstrapErrorCode({code}),'UNCLASSIFIED');
  assert.equal(bootstrapErrorCode({get code(){throw Error();}}),'UNCLASSIFIED');
});

// Reference semantics from the pre-observability runner. Executes only our fake Pool.
async function referenceRunner(pool:Pool,config:BootstrapExecutionConfig){
  const {sql}=await prepareBootstrap(config.preparation),start='\nBEGIN;\n',end='\nCOMMIT;';
  const body=sql.slice(sql.indexOf(start)+start.length,sql.lastIndexOf(end)),index=body.indexOf('CREATE SCHEMA sec_admin;');
  let c:PoolClient|undefined,commitSent=false,broken=false;
  try{
    c=await pool.connect();await c.query('BEGIN');await c.query(body.slice(0,index));
    if((await inspectBootstrap(c,config.target)).status!=='NOT_BOOTSTRAPPED')throw Error();
    await c.query(body.slice(index));
    if((await inspectBootstrap(c,config.target)).status!=='VERIFIED')throw Error();
    commitSent=true;await c.query('COMMIT');return {status:'SUCCESS_COMMITTED',verificationRequired:true};
  }catch{
    if(commitSent){broken=true;return {status:'UNKNOWN_COMMIT',verificationRequired:true};}
    if(c)try{await c.query('ROLLBACK');}catch{broken=true;return {status:'UNKNOWN_COMMIT',verificationRequired:true};}
    return {status:'FAILED_ROLLED_BACK',verificationRequired:false};
  }finally{c?.release(broken);}
}
for(const failure of [undefined,'CONNECT','BEGIN','PREAMBLE','PRE_INSPECTION','BOOTSTRAP_SQL','POST_INSPECTION','VERIFICATION_CLASSIFICATION','COMMIT'] as const){
  for(const rollbackFails of [false,true])test(`differential old/new ${failure??'SUCCESS'} rollbackFailure=${rollbackFails}`,async()=>{
    const refusal=failure==='VERIFICATION_CLASSIFICATION',a=await fixture(failure,rollbackFails,refusal),b=await fixture(failure,rollbackFails,refusal,a.config);
    const old=await referenceRunner(a.pool,a.config),current=await executeBootstrap(b.pool,b.config);
    assert.deepEqual({status:current.status,verificationRequired:current.verificationRequired},old);
    assert.deepEqual(b.sqls,a.sqls);assert.deepEqual(b.stats(),a.stats());
    assert.ok(b.sqls.filter(s=>s.includes('CREATE SCHEMA sec_admin;')).length<=1);
  });
}
test('duration clamps zero, negative/nonfinite anomalies and rounds milliseconds',()=>{
  assert.equal(bootstrapDurationMs(100,100),0);assert.equal(bootstrapDurationMs(100,90),0);
  assert.equal(bootstrapDurationMs(100,101.6),2);assert.equal(bootstrapDurationMs(NaN,1),0);
  assert.equal(bootstrapDurationMs(0,Infinity),0);
});
test('failure duration excludes delayed rollback and delayed pool shutdown',async t=>{
  const f=await fixture('BOOTSTRAP_SQL');let clock=100;
  t.mock.method(performance,'now',()=>clock);
  const connect=f.pool.connect.bind(f.pool);
  t.mock.method(f.pool,'connect',async()=>{
    const client=await connect(),query=client.query.bind(client);
    return {...client,query:async(sql:string)=>{
      if(sql.includes('CREATE SCHEMA sec_admin;'))clock=120;
      if(sql==='ROLLBACK'){await new Promise(r=>setTimeout(r,5));clock=600;}
      return query(sql);
    }};
  });
  const result=await executeBootstrap(f.pool,f.config);
  assert.equal(result.failureStage,'BOOTSTRAP_SQL');assert.equal(result.stageDurationMs,20);
  const p={end:async()=>{await new Promise(r=>setTimeout(r,5));clock=900;throw {code:'ECONNRESET'};}} as unknown as Pool;
  const shutdown=await endBootstrapPool(p);assert.equal(shutdown?.stageDurationMs,300);assert.equal(result.stageDurationMs,20);
});
test('failure metadata and cleanup reset between invocations in same process',async()=>{
  const failed=await fixture('COMMIT'),first=await executeBootstrap(failed.pool,failed.config);
  assert.equal(first.failureStage,'COMMIT');
  await endBootstrapPool({end:async()=>{throw {code:'42501'};}} as unknown as Pool);
  const success=await fixture(),second=await executeBootstrap(success.pool,success.config);
  assert.deepEqual(second,{status:'SUCCESS_COMMITTED',verificationRequired:true,failureStage:null,validatedErrorCode:null,stageDurationMs:null});
  assert.equal(await endBootstrapPool(success.pool),null);
});
test('preexisting partial bootstrap refusal preserves old trace/classification without body execution',async()=>{
  const a=await fixture(undefined,false,'pre'),b=await fixture(undefined,false,'pre',a.config);
  const old=await referenceRunner(a.pool,a.config),result=await executeBootstrap(b.pool,b.config);
  assert.deepEqual({status:result.status,verificationRequired:result.verificationRequired},old);
  assert.equal(result.failureStage,'PRE_INSPECTION');assert.equal(result.validatedErrorCode,'UNCLASSIFIED');
  assert.deepEqual(b.sqls,a.sqls);assert.equal(b.sqls.some(s=>s.includes('CREATE SCHEMA sec_admin;')),false);
});
test('actual CONNECT diagnostics allow network codes and refuse unknown codes without raw errors',async t=>{
  for(const code of ['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT','PRIVATE_SECRET']){
    const f=await fixture();t.mock.method(f.pool,'connect',async()=>{throw Object.assign(Error('PRIVATE_MESSAGE'),{code});});
    const result=await executeBootstrap(f.pool,f.config);
    assert.equal(result.validatedErrorCode,code==='PRIVATE_SECRET'?'UNCLASSIFIED':code);
    assert.equal(result.failureStage,'CONNECT');assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  }
});
for(const [name,section,key,value] of [
  ['preparation environment','preparation','environment','test'],
  ['preparation database','preparation','database','other'],
  ['preparation major','preparation','postgresMajor',17],
  ['missing UUID','preparation','instanceUuid',''],
  ['malformed UUID','preparation','instanceUuid','invalid'],
  ['target confirmation','preparation','operatorTargetConfirmed',false],
  ['UUID storage','preparation','uuidStoredOutsideRepository',false],
  ['role review','preparation','rolesReviewed',false],
  ['restore review','preparation','restoreCapabilityReviewed',false],
  ['restore point','preparation','restorePointReviewed',false],
  ['recovery procedure','preparation','forwardFixReviewed',false],
  ['migrator password','preparation','migratorPassword','invalid'],
  ['runtime password','preparation','runtimePassword','invalid'],
  ['target environment','target','environment','test'],
  ['target database','target','databaseName','other'],
  ['target UUID mismatch','target','databaseInstanceId','00000000-0000-4000-8000-000000000000'],
] as const)test(`PRE_EXECUTION_REFUSAL: ${name}, no connect or SQL`,async()=>{
  const f=await fixture(),config=structuredClone(f.config);
  Object.assign(config[section],{[key]:value});
  assert.deepEqual(await executeBootstrap(f.pool,config),{status:'REFUSED',verificationRequired:false,
    failureStage:null,validatedErrorCode:'UNCLASSIFIED',stageDurationMs:null});
  assert.equal(f.stats().connects,0);assert.equal(f.sqls.length,0);assert.equal(f.stats().released,undefined);
});
test('PRE_EXECUTION_REFUSAL: identical role secrets never reaches connect',async()=>{
  const f=await fixture();f.config.preparation.runtimePassword=f.config.preparation.migratorPassword;
  assert.equal((await executeBootstrap(f.pool,f.config)).status,'REFUSED');assert.equal(f.stats().connects,0);assert.equal(f.sqls.length,0);
});
