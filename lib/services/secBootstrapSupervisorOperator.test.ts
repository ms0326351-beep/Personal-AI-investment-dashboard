import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve,dirname,basename,join } from 'node:path';
import type { Pool } from 'pg';
import { createLocalPg18 } from '../../scripts/local-bootstrap-pg18-fixture.mjs';
import { verifyBootstrap } from './postgres/bootstrapVerification';
// Optional fixed milestones exist only under the deterministic blocking preload.
const startupRecord=(stage:string)=>(globalThis as any).__localBootstrapStartupRecord?.(stage);
startupRecord('MODULE_LOADED');

// Deliberately separate from the preserved direct-runner integration tests.
if(process.env.SEC_PROVISIONING_LOCAL==='1')test('LOCAL PG18 actual supervisor first bootstrap and duplicate',async t=>{
  startupRecord('CALLBACK_ENTERED');
  const abortFile=process.env.LOCAL_OPERATOR_ABORT_FILE;
  const report=abortFile?async(value:unknown)=>{
    const dir=dirname(resolve(abortFile));
    assert.equal(dirname(dir),resolve(tmpdir()));assert.ok(basename(dir).startsWith('local-operator-control-'));
    await writeFile(join(dir,'result.json'),JSON.stringify(value),{mode:0o600,flag:'wx'});
  }:undefined;
  // tsx loads this .ts test as CJS. Defer the async ESM supervisor graph until
  // node:test has registered and entered this callback; keep the real implementation.
  const {withLocalOperator,FROZEN_V4}=await import('../../scripts/local-bootstrap-operator.mjs');
  startupRecord('ASYNC_IMPORT_LOADED');
  // Startup regression only: never enter the fixture or supervisor path in this mode.
  // The real entry's clean environment never forwards this switch.
  if(Object.hasOwn(process.env,'LOCAL_OPERATOR_STARTUP_ONLY')||Object.hasOwn(process.env,'LOCAL_OPERATOR_STARTUP_BOUNDARIES')){
    assert.equal(process.env.LOCAL_OPERATOR_STARTUP_ONLY,'1');
    assert.equal(process.env.NODE_ENV,'test');
    assert.equal(process.env.LOCAL_OPERATOR_STARTUP_BOUNDARIES,'BLOCKED');
    assert.ok(report);
    for(const key of ['DATABASE_DIRECT_URL','DB_EXPECTED_INSTANCE_ID','PRODUCTION_BOOTSTRAP_WRITE_APPROVED','BOOTSTRAP_MIGRATOR_PASSWORD','BOOTSTRAP_RUNTIME_PASSWORD'])assert.equal(Object.hasOwn(process.env,key),false);
    startupRecord('GATE_ACCEPTED');
    let fixtureBoundaryReached=false,reportReached=false;
    await assert.rejects(withLocalOperator({parent:process.env,signal:t.signal,
      create:async()=>{fixtureBoundaryReached=true;startupRecord('FIXTURE_BLOCKED');throw new Error('Startup fixture blocked');},
      report:async(value:unknown)=>{reportReached=true;startupRecord('REPORT_REACHED');await report(value);startupRecord('REPORT_WRITTEN');},
    },async()=>{assert.fail('Startup must not reach operator body');}),
      (error:any)=>error.harnessResult?.harnessStage==='FIXTURE'&&error.harnessResult?.bootstrapExecution==='NOT_STARTED');
    assert.equal(fixtureBoundaryReached,true);
    assert.equal(reportReached,true);
    return;
  }
  await withLocalOperator({parent:process.env,create:createLocalPg18,signal:t.signal,
    report,shouldAbort:abortFile?()=>existsSync(abortFile):undefined},async({fixture,env,run,step,check,accepted}:any)=>{
    const result=await run();
    assert.deepEqual(result,{status:'SUCCESS_COMMITTED',verificationRequired:true,failureStage:null,
      validatedErrorCode:null,stageDurationMs:null,cleanup:{status:'POOL_END_OK',validatedErrorCode:null,durationMs:result.cleanup.durationMs}},'Supervisor first-run contract');
    const target={environment:'production' as const,databaseName:'neondb',databaseInstanceId:env.DB_EXPECTED_INSTANCE_ID};
    // Independent fresh connection after supervisor/worker exit; never reuse worker pool.
    step('VERIFICATION');
    const verification=fixture.newPool({...fixture.opts,user:'neondb_owner'});
    const query=(c:any,sql:string,params?:unknown[])=>{check();return c.query(sql,params);};
    const inspectionPool={connect:async()=>{
      check();const c=await verification.connect();
      return {query:(sql:string,params?:unknown[])=>query(c,sql,params),release:(broken?:boolean)=>c.release(broken)};
    }} as Pool;
    try{
      assert.equal((await verifyBootstrap(inspectionPool,target)).status,'VERIFIED');
      const c=await verification.connect();
      try{
        await query(c,'BEGIN READ ONLY');
        // Boolean SQL comparisons prevent assert diagnostics from printing local UUIDs.
        const identity=(await query(c,`SELECT count(*)=1 AND bool_and(singleton AND environment='production' AND database_instance_id=$1::uuid AND created_at IS NOT NULL) AS ok FROM sec_admin.database_identity`,[target.databaseInstanceId])).rows[0];
        assert.equal(identity.ok,true,'Local identity structure');
        assert.equal((await query(c,`SELECT count(*)=1 AND bool_and(version=4 AND template_sha256=$1 AND status='COMPLETE' AND completed_at IS NOT NULL) AS ok FROM sec_admin.bootstrap_history`,[FROZEN_V4])).rows[0].ok,true);
        const memberships=await query(c,`SELECT m.admin_option,m.inherit_option,m.set_option,pg_get_userbyid(m.member) AS member FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname IN ('investment_dashboard_migrator','investment_dashboard_runtime')`);
        assert.equal(memberships.rowCount,2);
        for(const m of memberships.rows)assert.deepEqual(m,{admin_option:true,inherit_option:false,set_option:false,member:'neondb_owner'});
        assert.equal((await query(c,`SELECT count(*)::int AS n FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname IN ('sec_admin','sec_app') AND NOT (n.nspname='sec_admin' AND t.typname IN ('database_identity','_database_identity','bootstrap_history','_bootstrap_history'))`)).rows[0].n,0);
      }finally{try{await c.query('ROLLBACK');}finally{c.release();}}
      // Actual default-privilege effects, using the dedicated local migrator.
      step('DEFAULT_PRIVILEGES');
      const migrator=fixture.newPool({...fixture.opts,user:'investment_dashboard_migrator',password:env.BOOTSTRAP_MIGRATOR_PASSWORD});
      try{
        const c=await migrator.connect();
        try{
          await query(c,'BEGIN');
          await query(c,"CREATE TABLE sec_app.local_default_probe(id bigint GENERATED ALWAYS AS IDENTITY); CREATE FUNCTION sec_app.local_default_probe_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'");
          const grants=await query(c,`SELECT a.grantee FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))) a WHERE n.nspname='sec_app' AND c.relkind IN ('r','S') AND a.grantee<>c.relowner UNION ALL SELECT a.grantee FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname='sec_app' AND a.grantee<>p.proowner`);
          assert.equal(grants.rowCount,0,'No accidental default grants');
        }finally{try{await c.query('ROLLBACK');}finally{c.release();}}
      }finally{await fixture.closePool(migrator);}
      accepted('FIRST_VERIFIED');
      step('DUPLICATE');const duplicate=await run();
      assert.equal(duplicate.status,'FAILED_ROLLED_BACK');assert.equal(duplicate.verificationRequired,false);
      assert.equal(duplicate.failureStage,'PRE_INSPECTION');assert.equal(duplicate.validatedErrorCode,'UNCLASSIFIED');
      assert.equal(duplicate.cleanup.status,'POOL_END_OK');
      accepted('DUPLICATE_VERIFIED');
      check();assert.equal((await verifyBootstrap(inspectionPool,target)).status,'VERIFIED');
      accepted('COMPLETED');
    }finally{await fixture.closePool(verification);}
  });
});
