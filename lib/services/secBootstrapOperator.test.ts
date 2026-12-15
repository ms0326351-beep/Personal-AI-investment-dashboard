import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient } from 'pg';
import { prepareBootstrap } from './postgres/productionBootstrap';
import { executeBootstrap, type BootstrapExecutionConfig } from './postgres/bootstrapExecution';
import { verifyBootstrap } from './postgres/bootstrapVerification';
import { executeProductionMigration } from './postgres/productionMigration';

const temporaryGrant='GRANT investment_dashboard_migrator TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;';
const removeGrant='REVOKE investment_dashboard_migrator FROM CURRENT_USER;';
const roles=['investment_dashboard_migrator','investment_dashboard_runtime'];
const config=():BootstrapExecutionConfig=>{
  const id=randomUUID();
  return {target:{environment:'production',databaseName:'neondb',databaseInstanceId:id},preparation:{
    environment:'production',database:'neondb',postgresMajor:18,instanceUuid:id,
    migratorPassword:randomBytes(32).toString('hex'),runtimePassword:randomBytes(32).toString('hex'),
    operatorTargetConfirmed:true,uuidStoredOutsideRepository:true,rolesReviewed:true,
    restoreCapabilityReviewed:true,restorePointReviewed:true,forwardFixReviewed:true}};
};

// Superuser is used ONLY to provision an empty local cluster and initial operator.
// Its pool is closed before returning. Every bootstrap/verification/failure/retry
// operation connects directly as the non-superuser operator, never SET ROLE from root.
async function fixture(){
  const name='investment-operator-'+randomUUID().replaceAll('-','');
  const docker=(args:string[])=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:45000}).trim();
  let made=false;let root:Pool|undefined;let operator:Pool|undefined;
  try{
    docker(['run','--pull=never','-d','--name',name,'--label','investment-dashboard.slice=bootstrap-operator',
      '--publish','127.0.0.1::5432','--tmpfs','/var/lib/postgresql','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=neondb',
      'postgres:18@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722']);made=true;
    let ready=false;for(let i=0;i<50;i++){try{docker(['exec',name,'pg_isready','-U','postgres','-d','neondb']);ready=true;break;}catch{}await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    const binding=docker(['port',name,'5432/tcp']);assert.match(binding,/^127\.0\.0\.1:\d+$/);
    const opts={host:'127.0.0.1',port:Number(binding.split(':')[1]),database:'neondb',ssl:false as const,
      max:1,connectionTimeoutMillis:2000,query_timeout:15000,idleTimeoutMillis:500};
    root=new Pool({...opts,user:'postgres'});
    await root.query(`CREATE ROLE neon_superuser NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB;
      CREATE ROLE neon_service NOLOGIN INHERIT;
      CREATE ROLE neondb_owner LOGIN NOSUPERUSER CREATEROLE CREATEDB INHERIT NOREPLICATION NOBYPASSRLS;
      GRANT neon_superuser TO neondb_owner,neon_service WITH INHERIT TRUE, SET TRUE;
      ALTER DATABASE neondb OWNER TO neondb_owner;
      GRANT CONNECT,CREATE,TEMPORARY ON DATABASE neondb TO neon_superuser;
      CREATE ROLE sec_preflight_ro LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
      GRANT CONNECT ON DATABASE neondb TO sec_preflight_ro;
      GRANT sec_preflight_ro TO neondb_owner WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
      ALTER ROLE sec_preflight_ro SET default_transaction_read_only=on;
      REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO PUBLIC;`);
    await root.end();root=undefined;
    operator=new Pool({...opts,user:'neondb_owner'});
    return {operator,opts,async cleanup(){await operator!.end();docker(['rm','-f',name]);}};
  }catch(error){if(operator)await operator.end();if(root)await root.end();if(made)docker(['rm','-f',name]);throw error;}
}

if(process.env.SEC_PROVISIONING_LOCAL==='1')test('successor bootstrap: observed non-superuser PG18 operator',{timeout:120000},async t=>{
  const f=await fixture(),op=f.operator,c=config(),plan=await prepareBootstrap(c.preparation);
  const absent=async()=>{
    assert.equal((await verifyBootstrap(op,c.target)).status,'NOT_BOOTSTRAPPED');
    assert.equal((await op.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname=ANY($1)',[roles])).rows[0].n,0);
    assert.equal((await op.query("SELECT has_database_privilege('sec_preflight_ro','neondb','TEMP') AS allowed")).rows[0].allowed,true);
  };
  const injected=(transform:(sql:string)=>string)=>({connect:async()=>{
    const client=await op.connect();return {query:(sql:string,args?:unknown[])=>client.query(transform(sql),args),
      release:(broken?:boolean)=>client.release(broken)} as PoolClient;
  }}) as Pool;
  try{
    await t.test('operator identity, empty self-grant, database ownership and no future-role memberships',async()=>{
      const r=(await op.query(`SELECT current_user AS current,session_user AS session,r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolinherit,
        current_setting('createrole_self_grant') AS self_grant,
        pg_get_userbyid(d.datdba) AS owner,pg_has_role(current_user,'pg_database_owner','USAGE') AS owner_usage,
        pg_has_role(current_user,'pg_database_owner','SET') AS owner_set FROM pg_roles r CROSS JOIN pg_database d
        WHERE r.rolname=current_user AND d.datname=current_database()`)).rows[0];
      assert.deepEqual(r,{current:'neondb_owner',session:'neondb_owner',rolsuper:false,rolcreaterole:true,rolcreatedb:true,rolinherit:true,
        self_grant:'',owner:'neondb_owner',owner_usage:true,owner_set:true});await absent();
    });
    await t.test('automatic creator ADMIN is not SET or INHERIT and cannot authorize cross-owner schema',async()=>{
      const client=await op.connect();
      try{
        await client.query(plan.sql.slice(0,plan.sql.indexOf(temporaryGrant)));
        const memberships=await client.query(`SELECT m.admin_option,m.inherit_option,m.set_option FROM pg_auth_members m
          JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname=ANY($1) AND m.member=current_user::regrole`,[roles]);
        assert.equal(memberships.rowCount,2);
        for(const m of memberships.rows)assert.deepEqual(m,{admin_option:true,inherit_option:false,set_option:false});
        await assert.rejects(client.query('CREATE SCHEMA sec_app AUTHORIZATION investment_dashboard_migrator'),e=>(e as {code:string}).code==='42501');
      }finally{await client.query('ROLLBACK');client.release();}await absent();
    });
    await t.test('frozen V3 actually fails under this operator, transaction fully rolls back',async()=>{
      const old=await readFile(new URL('./postgres/production/PRODUCTION_BOOTSTRAP_V3.sql',import.meta.url),'utf8');
      const sql=old.replaceAll('<LOCALLY_GENERATED_INSTANCE_UUID>',c.target.databaseInstanceId)
        .replaceAll('<GENERATE_MIGRATOR_PASSWORD_LOCALLY>',c.preparation.migratorPassword)
        .replaceAll('<GENERATE_RUNTIME_PASSWORD_LOCALLY>',c.preparation.runtimePassword)
        .replaceAll('<BOOTSTRAP_TEMPLATE_SHA256>','0'.repeat(64));
      const client=await op.connect();try{await assert.rejects(client.query(sql),e=>(e as {code:string}).code==='42501');}
      finally{await client.query('ROLLBACK');client.release();}await absent();
    });
    for(const [label,transform] of [
      ['missing explicit SET membership',(sql:string)=>sql.replace(temporaryGrant,'')],
      ['missing migrator execution context',(sql:string)=>sql.replace('SET LOCAL ROLE investment_dashboard_migrator;','')],
      ['missing temporary membership cleanup',(sql:string)=>sql.replace(removeGrant,'')],
      ['failure after temporary membership',(sql:string)=>sql.replace(temporaryGrant,temporaryGrant+' SELECT 1/0;')],
      ['failure while acting as migrator',(sql:string)=>sql.replace('SET LOCAL ROLE investment_dashboard_migrator;','SET LOCAL ROLE investment_dashboard_migrator; SELECT 1/0;')],
      ['failure after cleanup before history',(sql:string)=>sql.replace(removeGrant,removeGrant+' SELECT 1/0;')],
    ] as const)await t.test(label+' fails closed, rolls back and permits a later reviewed retry',async()=>{
      assert.equal((await executeBootstrap(injected(transform),c)).status,'FAILED_ROLLED_BACK');await absent();
    });
    await t.test('disconnect before COMMIT is UNKNOWN, fresh connection proves rollback without changing UUID',async()=>{
      const wrapped={connect:async()=>{
        const client=await op.connect();let destroyed=false;
        return {query:async(sql:string,args?:unknown[])=>{
          if(destroyed)throw Error('LOCAL_DISCONNECTED');
          if(sql.includes(temporaryGrant)){client.release(true);destroyed=true;throw Error('LOCAL_DISCONNECTED');}
          return client.query(sql,args);
        },release:(broken?:boolean)=>{if(!destroyed)client.release(broken);}} as PoolClient;
      }} as Pool;
      assert.equal((await executeBootstrap(wrapped,c)).status,'UNKNOWN_COMMIT');await absent();
    });
    await t.test('exact successor succeeds as non-superuser with unchanged empty self-grant',async()=>{
      assert.deepEqual(await executeBootstrap(op,c),{status:'SUCCESS_COMMITTED',verificationRequired:true,
        failureStage:null,validatedErrorCode:null,stageDurationMs:null});
      assert.equal((await verifyBootstrap(op,c.target)).status,'VERIFIED');
      assert.equal((await op.query("SHOW createrole_self_grant")).rows[0].createrole_self_grant,'');
      assert.equal((await op.query('SELECT current_user,session_user')).rows[0].current_user,'neondb_owner');
    });
    await t.test('only automatic creator ADMIN baseline remains, no persistent SET or INHERIT',async()=>{
      const memberships=await op.query(`SELECT r.rolname,m.admin_option,m.inherit_option,m.set_option,pg_get_userbyid(m.member) AS member
        FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname=ANY($1)`,[roles]);
      assert.equal(memberships.rowCount,2);
      for(const m of memberships.rows){assert.equal(m.member,'neondb_owner');assert.equal(m.admin_option,true);assert.equal(m.inherit_option,false);assert.equal(m.set_option,false);}
      const p=(await op.query(`SELECT pg_has_role(current_user,'investment_dashboard_migrator','SET') AS set_role,
        pg_has_role(current_user,'investment_dashboard_migrator','USAGE') AS usage`)).rows[0];
      assert.deepEqual(p,{set_role:false,usage:false});
      await assert.rejects(op.query('CREATE TABLE sec_app.operator_forbidden(id int)'),e=>(e as {code:string}).code==='42501');
      await assert.rejects(op.query('ALTER DEFAULT PRIVILEGES FOR ROLE investment_dashboard_migrator GRANT SELECT ON TABLES TO PUBLIC'),e=>(e as {code:string}).code==='42501');
    });
    await t.test('duplicate refusal and wrong UUID do not alter committed state',async()=>{
      assert.equal((await executeBootstrap(op,c)).status,'FAILED_ROLLED_BACK');
      assert.equal((await verifyBootstrap(op,{...c.target,databaseInstanceId:randomUUID()})).status,'IDENTITY_MISMATCH');
      assert.equal((await verifyBootstrap(op,c.target)).status,'VERIFIED');
    });
    await t.test('PUBLIC/managed ACLs and restricted preflight connection preserve accepted boundaries',async()=>{
      assert.equal((await op.query(`SELECT count(*)::int AS n FROM pg_database d
        CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
        WHERE d.datname=current_database() AND a.grantee=0`)).rows[0].n,0);
      const managed=(await op.query(`SELECT has_schema_privilege('neon_service','public','USAGE') AS usage,
        has_schema_privilege('neon_service','public','CREATE') AS create_schema,
        has_database_privilege('neon_service','neondb','CONNECT') AS connect,
        has_database_privilege('neon_service','neondb','TEMP') AS temp`)).rows[0];
      assert.deepEqual(managed,{usage:true,create_schema:false,connect:true,temp:true});
      const ro=new Pool({...f.opts,user:'sec_preflight_ro'});
      try{
        assert.equal((await ro.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only,'on');
        assert.equal((await ro.query("SELECT has_database_privilege(current_user,'neondb','TEMP') AS allowed")).rows[0].allowed,false);
        await assert.rejects(ro.query('SELECT * FROM sec_admin.database_identity'),e=>(e as {code:string}).code==='42501');
      }finally{await ro.end();}
    });
    await t.test('dedicated migrator applies 001 then 002, repeat is no-op without operator SET/INHERIT',async()=>{
      const migrator=new Pool({...f.opts,user:'investment_dashboard_migrator'});
      try{
        assert.equal((await migrator.query('SELECT rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0].rolsuper,false);
        const approval={writeApproved:true,restoreCapabilityReviewed:true,restorePointReviewed:true,forwardFixReviewed:true};
        assert.deepEqual(await executeProductionMigration(migrator,c.target,approval),{version:2,applied:2});
        assert.deepEqual(await executeProductionMigration(migrator,c.target,approval),{version:2,applied:0});
        assert.equal((await migrator.query("SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname='sec_app'")).rows[0].owner,'investment_dashboard_migrator');
        assert.equal((await migrator.query("SELECT has_database_privilege(current_user,'neondb','CREATE') AS allowed")).rows[0].allowed,false);
        await migrator.query("CREATE TABLE sec_app.default_probe(id bigint GENERATED ALWAYS AS IDENTITY); CREATE FUNCTION sec_app.default_probe_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'");
        try{
          const publicGrants=await migrator.query(`SELECT a.privilege_type FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))) a
            WHERE n.nspname IN ('sec_admin','sec_app') AND c.relkind IN ('r','p','S') AND a.grantee=0
            UNION ALL SELECT a.privilege_type FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
            WHERE n.nspname IN ('sec_admin','sec_app') AND a.grantee=0`);
          assert.equal(publicGrants.rowCount,0);
        }finally{await migrator.query('DROP TABLE sec_app.default_probe; DROP FUNCTION sec_app.default_probe_fn()');}
      }finally{await migrator.end();}
    });
    await t.test('retained creator ADMIN permits separately bounded ownership maintenance, then no SET/INHERIT remains',async()=>{
      const client=await op.connect();
      try{
        await client.query('BEGIN');
        await client.query(temporaryGrant);
        await client.query('SET LOCAL ROLE investment_dashboard_migrator');
        assert.equal((await client.query('SELECT rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0].rolsuper,false);
        await client.query('CREATE TABLE sec_app.maintenance_probe(id int); ALTER TABLE sec_app.maintenance_probe RENAME TO maintenance_done; DROP TABLE sec_app.maintenance_done');
        await client.query('SET LOCAL ROLE NONE');
        await client.query(removeGrant);
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
      const p=(await op.query("SELECT pg_has_role(current_user,'investment_dashboard_migrator','SET') AS set_role,pg_has_role(current_user,'investment_dashboard_migrator','USAGE') AS usage")).rows[0];
      assert.deepEqual(p,{set_role:false,usage:false});
    });
  }finally{await f.cleanup();}
});

if(process.env.SEC_PROVISIONING_LOCAL==='1')test('successor non-superuser UNKNOWN_COMMIT and fresh read-only recovery',{timeout:60000},async()=>{
  const f=await fixture(),c=config();let commits=0;
  try{
    const wrapped={connect:async()=>{const client=await f.operator.connect();return {
      query:async(sql:string,args?:unknown[])=>{const result=await client.query(sql,args);if(sql==='COMMIT'){commits++;throw Error('LOCAL_ACK_LOSS');}return result;},
      release:(broken?:boolean)=>client.release(broken)} as PoolClient;}} as Pool;
    assert.equal((await executeBootstrap(wrapped,c)).status,'UNKNOWN_COMMIT');assert.equal(commits,1);
    assert.equal((await verifyBootstrap(f.operator,c.target)).status,'VERIFIED');
    assert.equal((await executeBootstrap(f.operator,c)).status,'FAILED_ROLLED_BACK');
    assert.equal((await verifyBootstrap(f.operator,c.target)).status,'VERIFIED');
  }finally{await f.cleanup();}
});
