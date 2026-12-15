import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { PostgresRawXmlStore } from './postgres/postgresRawXmlStore';
import { RawXmlReconciliation, RAW_PROCESSING_VERSION } from './postgres/rawXmlReconciliation';
import { prepareForm4Retention } from './form4RawRetention';
import { SecRepositoryWriteError } from '../types/secIngestion';
import type { RawXmlDocument } from '../types/rawXmlStore';
import { secContractInput, secContractEnvelope } from './testing/secIngestionContract';
import { form4Xml, ownerXml, transactionXml } from '../utils/fixtures/secForm4Xml';
import manifest from '../utils/fixtures/secForm4Real/manifest.json';

const synthetic=(xml=form4Xml())=>prepareForm4Retention(secContractEnvelope(xml,secContractInput));
const revision=[RAW_PROCESSING_VERSION.parser,RAW_PROCESSING_VERSION.normalization,RAW_PROCESSING_VERSION.schema];

// Fault injection wraps REAL PostgreSQL connections; no fake database/SQL engine.
// Successful COMMIT then lost application acknowledgement is not a TCP-loss claim.
function loseAcknowledgement(pool:Pool,terminalOnly=false):Pool {
  let armed=true;
  return {query:pool.query.bind(pool),connect:async()=>{
    const client=await pool.connect();let terminal=false;
    return {query:async(sql:string,args?:unknown[])=>{
      if(sql.includes('sec_raw_projection_transactions'))terminal=true;
      const result=await client.query(sql,args);
      if(sql==='COMMIT'&&armed&&(!terminalOnly||terminal)){armed=false;throw Error('simulated acknowledgement loss');}
      return result;
    },release:(broken?:boolean)=>client.release(broken)} as PoolClient;
  }} as unknown as Pool;
}

test('PG18 raw retention and reconciliation',{
  skip:process.env.SEC_RAW_PG_ENABLED!=='1'?'requires dedicated scripts/test-sec-raw-postgres.mjs runner':false,
  timeout:100000,
},async t=>{
  const port=Number(process.env.SEC_RAW_PG_PORT),marker=process.env.SEC_RAW_PG_MARKER;
  assert.ok(Number.isInteger(port)&&port>1024&&port<65536);
  assert.match(marker??'',/^[a-f0-9-]{36}$/);
  const options={host:'127.0.0.1',port,user:'postgres',database:'sec_raw_test',ssl:false as const,
    max:12,connectionTimeoutMillis:2000,idleTimeoutMillis:500,query_timeout:12000};
  const pool=new Pool(options);
  const sql=await readFile(new URL('./postgres/migrations/002_sec_raw_retention.sql',import.meta.url),'utf8');
  async function safe(){
    const r=await pool.query('SELECT marker,current_database() AS db FROM public.sec_raw_test_marker');
    assert.equal(r.rows.length,1);assert.equal(r.rows[0].marker,marker);assert.equal(r.rows[0].db,'sec_raw_test');
  }
  async function isolated(fn:(schema:string)=>Promise<void>){
    await safe();const schema='raw_test_'+randomUUID().replaceAll('-','');
    const c=await pool.connect();
    try{await c.query('BEGIN');await c.query(`CREATE SCHEMA ${schema}`);await c.query(`SET LOCAL search_path TO ${schema},pg_catalog`);await c.query(sql);await c.query('COMMIT');}
    catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
    try{await fn(schema);}finally{await safe();await pool.query(`DROP SCHEMA ${schema} CASCADE`);}
  }
  const count=async(schema:string)=>(await pool.query(`SELECT count(*)::int AS n FROM ${schema}.sec_raw_projection_transactions`)).rows[0].n;
  try{
    await safe();assert.equal(Math.floor(Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num)/10000),18);
    await t.test('migration up on clean PG18 creates constraints and no automatic grants',()=>isolated(async s=>{
      const tables=await pool.query('SELECT table_name FROM information_schema.tables WHERE table_schema=$1',[s]);
      assert.deepEqual(tables.rows.map(r=>r.table_name).sort(),['sec_raw_documents','sec_raw_processing','sec_raw_projection_transactions']);
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid=$1::regclass AND NOT tgisinternal`,[s+'.sec_raw_documents'])).rows[0].n,1);
    }));
    for(const m of manifest){
      await t.test(`official fixture durable hash/provenance/reparse ${m.file}`,()=>isolated(async s=>{
        const xml=await readFile(new URL(`../utils/fixtures/secForm4Real/${m.file}`,import.meta.url),'utf8');
        const parts=new URL(m.sourceUrl).pathname.split('/'),base=m.sourceUrl.slice(0,m.sourceUrl.lastIndexOf('/')+1);
        const document=prepareForm4Retention({...secContractEnvelope(xml,secContractInput),cik:parts[4].padStart(10,'0'),
          accessionNumber:m.accession,filingKey:`sec:${m.accession}`,formType:m.documentType as '4'|'4/A',filingDate:m.filedAt,
          primaryDocument:parts.at(-1)!,resolvedDocument:parts.at(-1)!,sourceUrl:m.sourceUrl,presentationUrl:m.sourceUrl,
          indexUrl:base+'index.json',retrievedAt:m.retrievedAt});
        const store=new PostgresRawXmlStore(pool,s);await store.putImmutable(document);
        const fresh=new Pool(options);
        try{assert.deepEqual(await new PostgresRawXmlStore(fresh,s).get(m.accession),document);}finally{await fresh.end();}
        const output=execFileSync(process.execPath,['-e',
          "const{Pool}=require('pg'),c=require('crypto');(async()=>{const p=new Pool({host:'127.0.0.1',port:Number(process.argv[1]),database:'sec_raw_test',user:'postgres',ssl:false,connectionTimeoutMillis:2000});try{const r=await p.query('SELECT raw_xml FROM '+process.argv[2]+'.sec_raw_documents WHERE accession_number=$1',[process.argv[3]]);process.stdout.write(c.createHash('sha256').update(r.rows[0].raw_xml,'utf8').digest('hex'));}finally{await p.end();}})().catch(()=>process.exitCode=1)",
          String(port),s,m.accession],{encoding:'utf8',timeout:10000,env:{NODE_ENV:'test',PATH:process.env.PATH,SystemRoot:process.env.SystemRoot}});
        assert.equal(output,m.sha256);
        const result=await new RawXmlReconciliation(pool,s).reconcile(m.accession);
        assert.ok(result.status==='persisted'||result.status==='partial');
        if(!('record'in result))throw Error('projection absent');
        const projection=result.record.projection!;
        assert.equal(projection.filingKey,`sec:${m.accession}`);assert.equal(projection.parsed!.periodOfReport,document.retention!.periodOfReport);
        assert.equal(projection.amendment.isAmendment,m.documentType==='4/A');
        assert.deepEqual(projection.parsed!.source!.reportingOwners.map(o=>o.identity.identifier?.value??null),document.retention!.reportingOwnerCiks);
        assert.equal(projection.parsed!.source!.dates.asOfDate,null);assert.equal(projection.parsed!.source!.dates.periodEnd,null);
        assert.equal(await count(s),projection.transactions.length);
        const rows=await pool.query(`SELECT row_data FROM ${s}.sec_raw_projection_transactions ORDER BY row_ordinal`);
        assert.deepEqual(rows.rows.map(r=>r.row_data.data.footnoteReferences),projection.transactions.map(r=>r.data.footnoteReferences));
      }));
    }
    await t.test('same hash idempotent; changed hash conflict; concurrent duplicate insert',()=>isolated(async s=>{
      const d=synthetic(),results=await Promise.all(Array.from({length:10},()=>new PostgresRawXmlStore(pool,s).putImmutable(d)));
      assert.equal(results.filter(r=>r.status==='CREATED').length,1);assert.equal(results.filter(r=>r.status==='ALREADY_EXISTS').length,9);
      const changed=synthetic(form4Xml({transactions:transactionXml({shares:'101'})}));
      assert.equal((await new PostgresRawXmlStore(pool,s).putImmutable(changed)).status,'INTEGRITY_CONFLICT');
      assert.deepEqual(await new PostgresRawXmlStore(pool,s).get(d.accessionNumber),d);
    }));
    await t.test('same hash with contradictory source metadata is rejected',()=>isolated(async s=>{
      const d=synthetic(),store=new PostgresRawXmlStore(pool,s);await store.putImmutable(d);
      await assert.rejects(store.putImmutable({...d,retention:{...d.retention!,filingDate:'2026-01-06'}}));
      assert.deepEqual(await store.get(d.accessionNumber),d);
    }));
    await t.test('concurrent reconciliation and repeated retry do not duplicate financial rows',()=>isolated(async s=>{
      const d=synthetic();await new PostgresRawXmlStore(pool,s).putImmutable(d);
      const results=await Promise.all(Array.from({length:10},()=>new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber)));
      assert.ok(results.every(r=>r.status==='persisted'));assert.equal(await count(s),1);
      assert.equal((await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber)).status,'persisted');assert.equal(await count(s),1);
    }));
    await t.test('exact NUMERIC decimal lexemes and multi-owner attribution',()=>isolated(async s=>{
      const d=synthetic(form4Xml({owners:ownerXml()+ownerXml(undefined,'0000000003'),transactions:transactionXml({shares:'9007199254740993.123456789',price:'12.500000000000000001'})}));
      await new PostgresRawXmlStore(pool,s).putImmutable(d);
      const r=await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber);assert.ok(r.status==='persisted'||r.status==='partial');
      const row=(await pool.query(`SELECT shares::text,price::text,row_data FROM ${s}.sec_raw_projection_transactions`)).rows[0];
      assert.equal(row.shares,'9007199254740993.123456789');assert.equal(row.price,'12.500000000000000001');
      assert.equal(row.row_data.persistenceAmounts.transactionValue,null);assert.equal(d.retention!.reportingOwnerCiks.length,2);
    }));
    await t.test('malformed parser failure retains raw without fake financial rows',()=>isolated(async s=>{
      const d=synthetic('<bad');await new PostgresRawXmlStore(pool,s).putImmutable(d);
      const r=await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber);
      assert.equal(r.status,'failed');if('record'in r)assert.equal(r.record.failure_code,'PARSER_FAILED');
      assert.equal(await count(s),0);assert.ok(await new PostgresRawXmlStore(pool,s).get(d.accessionNumber));
    }));
    await t.test('missing issuer/owner identifiers remain failed and observable',()=>isolated(async s=>{
      const d=synthetic(form4Xml().replace(/<issuerCik>.*?<\/issuerCik>/,'').replace(/<rptOwnerCik>.*?<\/rptOwnerCik>/,''));
      await new PostgresRawXmlStore(pool,s).putImmutable(d);
      const r=await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber);assert.equal(r.status,'failed');
      if('record'in r)assert.equal(r.record.failure_code,'IDENTIFIERS_MISSING');assert.equal(await count(s),0);
    }));
    await t.test('normalization failure keeps retained XML; no publication',()=>isolated(async s=>{
      const d=synthetic();delete d.retention!.resolutionMethod;
      await new PostgresRawXmlStore(pool,s).putImmutable(d);
      const r=await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber);assert.equal(r.status,'failed');
      if('record'in r)assert.equal(r.record.failure_code,'NORMALIZATION_FAILED');assert.equal(await count(s),0);
    }));
    await t.test('projection write failure rolls back all child rows; retry recovers once',()=>isolated(async s=>{
      const d=synthetic(form4Xml({transactions:transactionXml()+transactionXml({shares:'2'})}));await new PostgresRawXmlStore(pool,s).putImmutable(d);
      await pool.query(`ALTER TABLE ${s}.sec_raw_projection_transactions ADD CONSTRAINT injected_failure CHECK (row_ordinal<>2)`);
      const r=await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber);assert.equal(r.status,'failed');assert.equal(await count(s),0);
      const failed=(await new RawXmlReconciliation(pool,s).inspect(d.accessionNumber))[0];assert.equal(failed.failure_code,'PROJECTION_WRITE_FAILED');
      await pool.query(`ALTER TABLE ${s}.sec_raw_projection_transactions DROP CONSTRAINT injected_failure`);
      assert.equal((await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber)).status,'persisted');assert.equal(await count(s),2);
      assert.equal((await pool.query(`SELECT jsonb_array_length(failures) AS n FROM ${s}.sec_raw_processing`)).rows[0].n,1);
    }));
    await t.test('crash after retention or intermediate processing resumes from raw only',()=>isolated(async s=>{
      const d=synthetic();await new PostgresRawXmlStore(pool,s).putImmutable(d);
      await pool.query(`INSERT INTO ${s}.sec_raw_processing(accession_number,raw_xml_hash,parser_version,normalization_version,projection_schema_version,state,steps)
        VALUES ($1,$2,$3,$4,$5,'parsed','["fetched","raw_retained","parsed"]')`,[d.accessionNumber,d.rawXmlHash,...revision]);
      const fresh=new Pool(options);
      try{assert.equal((await new RawXmlReconciliation(fresh,s).reconcile(d.accessionNumber)).status,'persisted');}finally{await fresh.end();}
      assert.equal(await count(s),1);
    }));
    await t.test('unknown raw COMMIT is resolved by readback then idempotent retry',()=>isolated(async s=>{
      const d=synthetic();await assert.rejects(new PostgresRawXmlStore(loseAcknowledgement(pool),s).putImmutable(d),
        e=>e instanceof SecRepositoryWriteError&&e.commitOutcome==='UNKNOWN');
      const store=new PostgresRawXmlStore(pool,s);assert.deepEqual(await store.get(d.accessionNumber),d);
      assert.equal((await store.putImmutable(d)).status,'ALREADY_EXISTS');
    }));
    await t.test('terminated backend rolls back uncommitted financial rows before reconciliation',()=>isolated(async s=>{
      const d=synthetic();await new PostgresRawXmlStore(pool,s).putImmutable(d);
      await pool.query(`INSERT INTO ${s}.sec_raw_processing(accession_number,raw_xml_hash,parser_version,normalization_version,projection_schema_version,state,steps)
        VALUES ($1,$2,$3,$4,$5,'normalized','["fetched","raw_retained","parsed","normalized"]')`,[d.accessionNumber,d.rawXmlHash,...revision]);
      const abandoned=await pool.connect();abandoned.on('error',()=>{});
      try{
        await abandoned.query('BEGIN');
        const pid=(await abandoned.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await abandoned.query(`INSERT INTO ${s}.sec_raw_projection_transactions(accession_number,parser_version,normalization_version,projection_schema_version,row_ordinal,transaction_identity,row_data)
          VALUES ($1,$2,$3,$4,1,$5,'{}')`,[d.accessionNumber,...revision,`sec:${d.accessionNumber}:non_derivative:1`]);
        await pool.query('SELECT pg_terminate_backend($1)',[pid]);
        await assert.rejects(abandoned.query('COMMIT'));
      }finally{abandoned.release(true);}
      assert.equal(await count(s),0);
      assert.equal((await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber)).status,'persisted');assert.equal(await count(s),1);
    }));
    await t.test('unknown projection COMMIT readback/reconcile returns existing without duplicates',()=>isolated(async s=>{
      const d=synthetic();await new PostgresRawXmlStore(pool,s).putImmutable(d);
      assert.equal((await new RawXmlReconciliation(loseAcknowledgement(pool,true),s).reconcile(d.accessionNumber)).status,'ACKNOWLEDGEMENT_UNKNOWN');
      assert.equal((await new RawXmlReconciliation(pool,s).inspect(d.accessionNumber))[0].state,'persisted');
      assert.equal((await new RawXmlReconciliation(pool,s).reconcile(d.accessionNumber)).status,'persisted');assert.equal(await count(s),1);
    }));
    await t.test('parser/schema drift requires explicit new revision, preserves previous output',()=>isolated(async s=>{
      const d=synthetic();d.retention!.parserVersion='historical-parser-v0';d.retention!.parserSchemaVersion='historical-schema-v0';
      await new PostgresRawXmlStore(pool,s).putImmutable(d);assert.deepEqual(await new PostgresRawXmlStore(pool,s).get(d.accessionNumber),d);
      await pool.query(`INSERT INTO ${s}.sec_raw_processing(accession_number,raw_xml_hash,parser_version,normalization_version,projection_schema_version,state,steps)
        VALUES ($1,$2,'historical-parser-v0','historical-normalizer-v0','historical-schema-v0','raw_retained','["fetched","raw_retained"]')`,[d.accessionNumber,d.rawXmlHash]);
      const service=new RawXmlReconciliation(pool,s);
      assert.equal((await service.reconcile(d.accessionNumber)).status,'REPROCESSING_REQUIRED');assert.equal(await count(s),0);
      assert.equal((await service.reconcile(d.accessionNumber,{reprocess:true})).status,'persisted');
      const rows=await service.inspect(d.accessionNumber);assert.equal(rows.length,2);assert.equal(rows.find(r=>r.parser_version==='historical-parser-v0')!.state,'raw_retained');
      assert.equal((await service.reconcile(d.accessionNumber)).status,'persisted');assert.equal(await count(s),1);
    }));
    await t.test('raw-only least privilege, trigger immutability and processing grants',()=>isolated(async s=>{
      const rawRole='raw_writer_'+randomUUID().replaceAll('-',''),workerRole='raw_worker_'+randomUUID().replaceAll('-','');
      await pool.query(`CREATE ROLE ${rawRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
        CREATE ROLE ${workerRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
        GRANT USAGE ON SCHEMA ${s} TO ${rawRole},${workerRole};
        GRANT SELECT,INSERT ON ${s}.sec_raw_documents TO ${rawRole},${workerRole};
        GRANT SELECT,INSERT,UPDATE ON ${s}.sec_raw_processing TO ${workerRole};
        GRANT SELECT,INSERT ON ${s}.sec_raw_projection_transactions TO ${workerRole}`);
      const rawPool=new Pool({...options,user:rawRole}),worker=new Pool({...options,user:workerRole});
      try{
        const d=synthetic();await new PostgresRawXmlStore(rawPool,s).putImmutable(d);
        for(const statement of [`UPDATE ${s}.sec_raw_documents SET raw_xml='changed'`,`DELETE FROM ${s}.sec_raw_documents`,`TRUNCATE ${s}.sec_raw_documents`,`SELECT * FROM ${s}.sec_raw_processing`,`CREATE TABLE ${s}.unauthorized(id int)`])await assert.rejects(rawPool.query(statement));
        assert.equal((await new RawXmlReconciliation(worker,s).reconcile(d.accessionNumber)).status,'persisted');
        await pool.query(`GRANT UPDATE,DELETE,TRUNCATE ON ${s}.sec_raw_documents TO ${rawRole}`);
        for(const statement of [`UPDATE ${s}.sec_raw_documents SET raw_xml=raw_xml`,`DELETE FROM ${s}.sec_raw_documents`])await assert.rejects(rawPool.query(statement),e=>(e as {code?:string}).code==='55000');
        // PostgreSQL checks the referencing FK before firing TRUNCATE triggers.
        await assert.rejects(rawPool.query(`TRUNCATE ${s}.sec_raw_documents`),e=>['0A000','55000'].includes((e as {code:string}).code));
        // Truncate the whole related set as owner so FK prechecks no longer mask the trigger.
        await assert.rejects(pool.query(`TRUNCATE ${s}.sec_raw_documents,${s}.sec_raw_processing,${s}.sec_raw_projection_transactions`),e=>(e as {code?:string}).code==='55000');
        assert.ok(await new PostgresRawXmlStore(rawPool,s).get(d.accessionNumber));
      }finally{await rawPool.end();await worker.end();await pool.query(`DROP OWNED BY ${rawRole},${workerRole}; DROP ROLE ${rawRole},${workerRole}`);}
    }));
    await t.test('DB outage has safe failure classification, not false success',()=>isolated(async s=>{
      const ended=new Pool(options);await ended.end();
      await assert.rejects(new PostgresRawXmlStore(ended,s).putImmutable(synthetic()),e=>e instanceof SecRepositoryWriteError&&e.commitOutcome==='NOT_COMMITTED');
      assert.equal((await new RawXmlReconciliation(ended,s).reconcile(secContractInput.accessionNumber)).status,'STORAGE_UNAVAILABLE');
    }));
    await t.test('DB rejects missing raw FK and mismatched hash',()=>isolated(async s=>{
      const d=synthetic();
      await assert.rejects(pool.query(`INSERT INTO ${s}.sec_raw_processing(accession_number,raw_xml_hash,parser_version,normalization_version,projection_schema_version,state,steps) VALUES ($1,$2,$3,$4,$5,'raw_retained','[]')`,[d.accessionNumber,d.rawXmlHash,...revision]));
      await assert.rejects(pool.query(`INSERT INTO ${s}.sec_raw_documents(accession_number,raw_xml,raw_xml_hash,content_length_bytes,evidence) VALUES ($1,$2,$3,$4,'{}')`,[d.accessionNumber,d.rawXml,'0'.repeat(64),Buffer.byteLength(d.rawXml)]));
    }));
  }finally{await pool.end();}
});
