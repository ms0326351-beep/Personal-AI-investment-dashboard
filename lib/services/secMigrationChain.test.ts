import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { loadBootstrapArtifact } from './postgres/productionBootstrap';
import { loadProductionMigrations } from './postgres/productionManifest';
import { executeProductionMigration } from './postgres/productionMigration';
import { runSecMigrations,migrationChecksum,type SecMigration } from './postgres/migrationRunner';
import { productionPreflight } from './postgres/productionPreflight';
import { PostgresRawXmlStore } from './postgres/postgresRawXmlStore';
import { RawXmlReconciliation } from './postgres/rawXmlReconciliation';
import { prepareForm4Retention } from './form4RawRetention';
import { PostgresSecIngestionRepository } from './postgres/secPostgresRepository';
import { createSecIngestionService } from './secIngestionService';
import { secContractInput as input,secContractEnvelope as envelope } from './testing/secIngestionContract';
import { form4Fixtures } from '../utils/fixtures/secForm4Xml';

if(process.env.SEC_FORMAL_PG_LOCAL==='1')test('formal Bootstrap V4 / 001 / 002 on real local PG18',{timeout:100000},async t=>{
  const port=Number(process.env.SEC_FORMAL_PG_PORT),marker=process.env.SEC_FORMAL_PG_MARKER;
  assert.ok(Number.isInteger(port)&&port>1024&&port<65536);assert.match(marker??'',/^[a-f0-9-]{36}$/);
  const opts={host:'127.0.0.1',port,database:'neondb',ssl:false as const,max:3,connectionTimeoutMillis:2000,query_timeout:15000,idleTimeoutMillis:500};
  const admin=new Pool({...opts,user:'postgres'}),migrator=new Pool({...opts,user:'investment_dashboard_migrator'});
  // Synthetic identity for THIS disposable database; not a Production instance UUID.
  const target={environment:'production' as const,databaseName:'neondb',databaseInstanceId:marker!};
  const approval={writeApproved:true,restoreCapabilityReviewed:true,restorePointReviewed:true,forwardFixReviewed:true};
  const {entries,migrations}=await loadProductionMigrations();
  async function safe(){const r=await admin.query('SELECT marker,current_database() AS db FROM public.sec_formal_test_marker');
    assert.equal(r.rows.length,1);assert.equal(r.rows[0].marker,marker);assert.equal(r.rows[0].db,'neondb');}
  async function reset(){await safe();await admin.query('DROP SCHEMA sec_app CASCADE; CREATE SCHEMA sec_app AUTHORIZATION investment_dashboard_migrator; GRANT USAGE ON SCHEMA sec_app TO investment_dashboard_runtime');}
  async function history(){return (await migrator.query('SELECT version,name,checksum FROM sec_app.sec_migration_history ORDER BY version')).rows;}
  async function absent(object:string){assert.equal((await admin.query('SELECT to_regclass($1) AS object',['sec_app.'+object])).rows[0].object,null);}
  async function run(list:SecMigration[]){return runSecMigrations(migrator,target,'sec_app',list,'direct');}
  try{
    await safe();assert.equal(Math.floor(Number((await admin.query('SHOW server_version_num')).rows[0].server_version_num)/10000),18);
    await t.test('manifest-pinned Bootstrap V4 bytes and restricted migrator baseline',async()=>{
      const artifact=await loadBootstrapArtifact();
      const sql=artifact.sql.replaceAll('<LOCALLY_GENERATED_INSTANCE_UUID>',marker!).replaceAll('<GENERATE_MIGRATOR_PASSWORD_LOCALLY>',randomBytes(32).toString('hex'))
        .replaceAll('<GENERATE_RUNTIME_PASSWORD_LOCALLY>',randomBytes(32).toString('hex')).replaceAll('<BOOTSTRAP_TEMPLATE_SHA256>',artifact.manifest.actions[0].sha256);
      await admin.query(sql);
      const acl=(await migrator.query("SELECT has_database_privilege(current_user,current_database(),'CREATE') AS db_create")).rows[0];
      assert.equal(acl.db_create,false);assert.equal((await productionPreflight(migrator,target)).migrationHistory.length,0);
    });
    await t.test('clean formal entry applies 001 then 002 with exact history checksums',async()=>{
      assert.deepEqual(await executeProductionMigration(migrator,target,approval),{version:2,applied:2});
      assert.deepEqual(await history(),migrations.map(m=>({version:m.version,name:m.name,checksum:migrationChecksum(m.sql)})));
      const tables=(await migrator.query("SELECT table_name FROM information_schema.tables WHERE table_schema='sec_app' ORDER BY table_name")).rows.map(r=>r.table_name);
      assert.deepEqual(tables,['sec_filings','sec_ingestion_attempts','sec_migration_history','sec_raw_documents','sec_raw_processing','sec_raw_projection_transactions','sec_schema_versions','sec_transactions']);
      const functions=(await admin.query("SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE pronamespace='sec_app'::regnamespace AND proname='refuse_sec_raw_mutation'")).rows;
      assert.equal(functions.length,1);assert.equal(functions[0].owner,'investment_dashboard_migrator');
      assert.equal((await admin.query("SELECT has_function_privilege('investment_dashboard_runtime','sec_app.refuse_sec_raw_mutation()','EXECUTE') AS allowed")).rows[0].allowed,false);
      assert.equal((await productionPreflight(migrator,target)).migrationHistory.length,2);
    });
    await t.test('formal rerun applies zero and preserves objects/data/checksums',async()=>{
      const before=await history();
      const d=prepareForm4Retention(envelope(form4Fixtures.purchase,input));
      await new PostgresRawXmlStore(migrator,'sec_app').putImmutable(d);
      assert.equal((await new RawXmlReconciliation(migrator,'sec_app').reconcile(input.accessionNumber)).status,'persisted');
      assert.deepEqual(await executeProductionMigration(migrator,target,approval),{version:2,applied:0});assert.deepEqual(await history(),before);
      assert.deepEqual(await new PostgresRawXmlStore(migrator,'sec_app').get(input.accessionNumber),d);
      assert.equal((await migrator.query('SELECT count(*)::int AS n FROM sec_app.sec_raw_projection_transactions')).rows[0].n,1);
    });
    await t.test('upgrade 001 to 002 once, preserving existing financial records',async()=>{
      await reset();assert.deepEqual(await run(migrations.slice(0,1)),{version:1,applied:1});
      const repository=new PostgresSecIngestionRepository(migrator,'sec_app');
      const result=await createSecIngestionService(repository,{fetchResolvedForm4Document:async m=>envelope(form4Fixtures.purchase,m)}).ingestForm4Filing(input);
      assert.equal(result.status,'CREATED');const before=await repository.getFilingByAccession(input.accessionNumber);
      assert.deepEqual(await executeProductionMigration(migrator,target,approval),{version:2,applied:1});
      assert.deepEqual(await repository.getFilingByAccession(input.accessionNumber),before);
      assert.deepEqual(await executeProductionMigration(migrator,target,approval),{version:2,applied:0});assert.equal((await history()).length,2);
    });
    await t.test('changed history checksum refuses before new SQL and preserves existing records',async()=>{
      const before=await history();await assert.rejects(run([{...migrations[0],sql:migrations[0].sql+' '},migrations[1]]));assert.deepEqual(await history(),before);
    });
    await t.test('unexpected existing 002 object rolls back earlier CREATEs and rerun succeeds after reviewed cleanup',async()=>{
      await reset();await run(migrations.slice(0,1));
      await migrator.query('CREATE TABLE sec_app.sec_raw_processing(existing_marker int)');
      await assert.rejects(executeProductionMigration(migrator,target,approval));
      assert.equal((await history()).length,1);await absent('sec_raw_documents');
      assert.equal((await migrator.query("SELECT to_regprocedure('sec_app.refuse_sec_raw_mutation()') AS f")).rows[0].f,null);
      // Explicit cleanup is only inside this isolated fixture, never runner auto-adoption.
      await migrator.query('DROP TABLE sec_app.sec_raw_processing');
      assert.deepEqual(await executeProductionMigration(migrator,target,approval),{version:2,applied:1});
    });
    await t.test('untracked partial schema refuses automatic adoption',async()=>{
      await reset();await migrator.query('CREATE TABLE sec_app.untracked_probe(id int)');
      await assert.rejects(executeProductionMigration(migrator,target,approval));await absent('sec_migration_history');
    });
    const bad=[
      ['malformed SQL','CREATE TABLE half_created(id int); THIS IS NOT SQL;'],
      ['failed function creation',"CREATE TABLE half_created(id int); CREATE FUNCTION broken() RETURNS trigger LANGUAGE plpgsql AS $body$ BEGIN THIS IS NOT PLPGSQL; END; $body$;"],
      ['failed trigger creation',"CREATE TABLE half_created(id int); CREATE FUNCTION probe_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$; CREATE TRIGGER bad BEFORE INSERT ON missing_table FOR EACH ROW EXECUTE FUNCTION probe_trigger();"],
    ];
    for(const [name,sql]of bad)await t.test(`${name}: transactional DDL/history rollback and corrected rerun`,async()=>{
      await reset();await run(migrations.slice(0,1));
      await assert.rejects(run([migrations[0],{version:2,name:'failure_probe',sql}]));
      assert.equal((await history()).length,1);await absent('half_created');
      assert.equal((await migrator.query("SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace='sec_app'::regnamespace AND proname IN ('broken','probe_trigger')")).rows[0].n,0);
      assert.deepEqual(await executeProductionMigration(migrator,target,approval),{version:2,applied:1});
    });
    await t.test('unterminated dollar quote rejected without history changes',async()=>{
      const before=await history();await assert.rejects(run([...migrations,{version:3,name:'unclosed',sql:'CREATE FUNCTION x() RETURNS void AS $body$ BEGIN END; $$ LANGUAGE plpgsql;'}]));assert.deepEqual(await history(),before);
    });
    await t.test('malformed PL/pgSQL during fresh chain rolls back 001 as well',async()=>{
      await reset();await assert.rejects(run([migrations[0],{version:2,name:'broken_function',sql:bad[1][1]}]));
      await absent('sec_filings');await absent('sec_migration_history');await absent('half_created');
      assert.deepEqual(await executeProductionMigration(migrator,target,approval),{version:2,applied:2});
    });
    await t.test('trigger installed through formal runner rejects raw mutation',async()=>{
      const d=prepareForm4Retention(envelope(form4Fixtures.purchase,input));await new PostgresRawXmlStore(migrator,'sec_app').putImmutable(d);
      await assert.rejects(migrator.query('UPDATE sec_app.sec_raw_documents SET raw_xml=raw_xml'),e=>(e as {code?:string}).code==='55000');
      await assert.rejects(migrator.query('DELETE FROM sec_app.sec_raw_documents'),e=>(e as {code?:string}).code==='55000');
      assert.deepEqual(await new PostgresRawXmlStore(migrator,'sec_app').get(input.accessionNumber),d);
    });
    await t.test('transaction escape after semicolon cannot commit a partial probe',async()=>{
      const before=await history();await assert.rejects(run([...migrations,{version:3,name:'escape',sql:'CREATE TABLE transaction_escape(id int); COMMIT;'}]));
      await absent('transaction_escape');assert.deepEqual(await history(),before);
    });
    await t.test('reviewed 001 and bootstrap artifacts remain unchanged',async()=>{
      assert.equal(entries[0].sha256,'eb321badf0a7159c79062328bc05555d6e1163951373464602e3e379372863e5');
      assert.equal(migrationChecksum(await readFile(new URL('./postgres/production/PRODUCTION_BOOTSTRAP_V2.sql',import.meta.url),'utf8')),
        'ef949df95ad681edf4c323b226e1077e9f7182338df91f37264b142be2915f8a');
    });
  }finally{await migrator.end();await admin.end();}
});
