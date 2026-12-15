// Two-filing operator pilot only; no environment files, Production URLs or retries.
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { resolveOwnershipXmlDocument } from '../lib/services/secOwnershipResolver';
import { prepareForm4Retention } from '../lib/services/form4RawRetention';
import { PostgresRawXmlStore } from '../lib/services/postgres/postgresRawXmlStore';
import { RawXmlReconciliation, rawProjection } from '../lib/services/postgres/rawXmlReconciliation';
import { parseForm4Xml } from '../lib/utils/secForm4Parser';
import { secAccessionDirectoryUrl } from '../lib/utils/secEndpoints';
import type { SecIngestedTransaction } from '../lib/types/secIngestion';
import manifest from '../lib/utils/fixtures/secForm4Real/manifest.json';
import expected from '../lib/utils/fixtures/secForm4Real/expected.json';

const selected=['docusign-director-sale.xml','victoria-amendment.xml'];
const filings=selected.map(file=>{
  const m=manifest.find(m=>m.file===file)!,e=expected.find(e=>e.file===file)!;
  const parts=new URL(m.sourceUrl).pathname.split('/');
  return {m,e,metadata:{cik:parts[4].padStart(10,'0'),accessionNumber:m.accession,
    primaryDocument:parts.at(-1)!,formType:m.documentType as '4'|'4/A',filingDate:m.filedAt},
    index:m.sourceUrl.slice(0,m.sourceUrl.lastIndexOf('/')+1)+'index.json'};
});
const approved=new Set(filings.flatMap(f=>[f.index,f.m.sourceUrl]));
let requestCount=0,lastStart=0,currentStage='configuration';
const requests:{url:string;status:number;contentType:string}[]=[];
const emit=(value:unknown)=>process.stdout.write(JSON.stringify(value)+'\n');

async function readSec(url:string,kind:'json'|'ownershipCandidate'){
  if(!approved.has(url)||requestCount>=4)throw Error('REQUEST_SCOPE_REFUSED');
  const wait=1000-(Date.now()-lastStart);if(wait>0)await new Promise(r=>setTimeout(r,wait));
  const userAgent=process.env.SEC_USER_AGENT;
  if(!userAgent||!/^Investment Dashboard [A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(userAgent))throw Error('USER_AGENT_CONFIGURATION');
  requestCount++;lastStart=Date.now();
  const response=await fetch(url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(15000),
    headers:{'User-Agent':userAgent,Accept:kind==='json'?'application/json':'application/xml, text/xml'}});
  const mime=(response.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
  requests.push({url,status:response.status,contentType:mime});
  emit({event:'sec_pilot_response',url,httpStatus:response.status,contentType:mime,requestCount});
  if(response.status!==200||response.redirected)throw Error('HTTP_OR_REDIRECT_STOP');
  if(kind==='json'?mime!=='application/json':!['application/xml','text/xml'].includes(mime))throw Error('CONTENT_TYPE_STOP');
  const reader=response.body?.getReader();if(!reader)throw Error('EMPTY_RESPONSE');
  const buffers:Uint8Array[]=[];let size=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>2*1024*1024)throw Error('RESPONSE_SIZE_STOP');buffers.push(value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  // Keep UTF-8 BOM/whitespace; never parse/reserialize the retained XML.
  const body=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(buffers));
  const contact=userAgent.slice('Investment Dashboard '.length);
  if(body.includes(contact))throw Error('CONTACT_IN_RESPONSE_STOP');
  return body;
}

function config(readonly=false){
  const port=Number(process.env.SEC_PILOT_PORT),marker=process.env.SEC_PILOT_MARKER;
  if(!Number.isInteger(port)||port<1024||port>65535||!marker||!/^[a-f0-9-]{36}$/.test(marker))throw Error('LOCAL_PILOT_CONFIGURATION');
  return {host:'127.0.0.1',port,database:'sec_form4_pilot',user:'postgres',ssl:false as const,max:2,
    connectionTimeoutMillis:3000,query_timeout:15000,idleTimeoutMillis:1000,
    ...(readonly?{options:'-c default_transaction_read_only=on'}:{})};
}
async function assertTarget(pool:Pool){
  const r=await pool.query('SELECT marker,current_database() AS db FROM public.sec_pilot_marker');
  assert.equal(r.rows.length,1);assert.equal(r.rows[0].marker,process.env.SEC_PILOT_MARKER);assert.equal(r.rows[0].db,'sec_form4_pilot');
  assert.equal(Math.floor(Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num)/10000),18);
}
async function readback(){
  const pool=new Pool(config(true));
  try{
    await assertTarget(pool);const checks=[];
    for(const f of filings){
      const raw=await new PostgresRawXmlStore(pool,'sec_pilot').get(f.m.accession);
      if(!raw)continue;
      const parsed=parseForm4Xml(raw.rawXml,{filingId:raw.accessionNumber,accessionNumber:raw.accessionNumber,
        sourceIdentifier:raw.sourceUrl,sourceUrl:raw.sourceUrl,filingUrl:raw.retention!.filingUrl,
        filedAt:raw.retention!.filingDate,retrievedAt:raw.retrievedAt,origin:'public'});
      const record=(await new RawXmlReconciliation(pool,'sec_pilot').inspect(raw.accessionNumber))[0];
      assert.ok(record?.projection);assert.deepEqual(rawProjection(raw,parsed),record.projection);
      assert.equal(createHash('sha256').update(raw.rawXml,'utf8').digest('hex'),raw.rawXmlHash);
      const rows=await pool.query('SELECT row_data,shares::text AS shares,price::text AS price,ownership_after::text AS ownership_after FROM sec_pilot.sec_raw_projection_transactions WHERE accession_number=$1 ORDER BY row_ordinal',[raw.accessionNumber]);
      assert.equal(rows.rowCount,record.projection.transactions.length);
      const numeric=(s:string|null)=>s===null?null:s.replace(/\.?(0+)$/,(match,zeros)=>s.includes('.')?match:'');
      for(const [i,row]of rows.rows.entries()){
        const source:SecIngestedTransaction=record.projection.transactions[i];assert.deepEqual(row.row_data,source);
        // Compare exact decimal values, allowing PostgreSQL numeric trailing-zero representation.
        for(const [column,key]of [['shares','shares'],['price','price'],['ownership_after','ownershipAfter']] as const){
          const lexeme=source.persistenceAmounts[key];assert.equal(numeric(row[column]),numeric(lexeme));
        }
      }
      checks.push({accession:raw.accessionNumber,hash:raw.rawXmlHash,state:record.state,rows:rows.rowCount,readback:true,reparse:true});
    }
    emit({event:'pilot_readback',checks});
  }finally{await pool.end();}
}
async function execute(){
  const admin=new Pool(config()),rawPool=new Pool({...config(),user:'sec_pilot_raw'}),worker=new Pool({...config(),user:'sec_pilot_worker'});
  try{
    currentStage='local_database_preflight';await assertTarget(admin);
    assert.equal((await admin.query("SELECT to_regnamespace('sec_pilot') AS present")).rows[0].present,null);
    const sql=await readFile(new URL('../lib/services/postgres/migrations/002_sec_raw_retention.sql',import.meta.url),'utf8');
    const c=await admin.connect();
    try{await c.query('BEGIN');await c.query('CREATE SCHEMA sec_pilot');await c.query('SET LOCAL search_path TO sec_pilot,pg_catalog');
      await c.query(sql);await c.query(`CREATE ROLE sec_pilot_raw LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
        CREATE ROLE sec_pilot_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
        GRANT USAGE ON SCHEMA sec_pilot TO sec_pilot_raw,sec_pilot_worker;
        GRANT SELECT,INSERT ON sec_pilot.sec_raw_documents TO sec_pilot_raw,sec_pilot_worker;
        GRANT SELECT,INSERT,UPDATE ON sec_pilot.sec_raw_processing TO sec_pilot_worker;
        GRANT SELECT,INSERT ON sec_pilot.sec_raw_projection_transactions TO sec_pilot_worker`);await c.query('COMMIT');
    }catch{await c.query('ROLLBACK');throw Error('LOCAL_MIGRATION_FAILED');}finally{c.release();}
    emit({event:'sec_pilot_start',userAgentConfigured:true,maxRequests:4,maxFilings:2,maxAttempts:1,production:false});
    const store=new PostgresRawXmlStore(rawPool,'sec_pilot'),service=new RawXmlReconciliation(worker,'sec_pilot');
    for(const f of filings){
      currentStage='sec_fetch_'+f.m.accession;
      const envelope=await resolveOwnershipXmlDocument(f.metadata,async(url,kind)=>{
        // Reject resolver fallback/discovery even if it proposes another approved filing's URL.
        assert.equal(url,kind==='json'?f.index:f.m.sourceUrl);
        const body=await readSec(url,kind);
        if(kind==='json'){
          const value=JSON.parse(body);
          assert.equal(value.directory?.name,new URL(secAccessionDirectoryUrl(f.metadata.cik,f.metadata.accessionNumber)).pathname.replace(/\/$/,''));
          assert.equal(value.directory.item.filter((x:{name?:string})=>x.name===f.metadata.primaryDocument).length,1);
        }
        return body;
      },Date.now);
      currentStage='validate_'+f.m.accession;
      const d=prepareForm4Retention(envelope),r=d.retention!;
      assert.equal(d.rawXmlHash,f.m.sha256);assert.equal(r.formType,f.e.form);assert.equal(r.issuerCik,f.e.issuerCik);
      assert.deepEqual(r.reportingOwnerCiks,f.e.owners.map(o=>o.cik));assert.equal(r.filingDate,f.m.filedAt);
      assert.equal(r.periodOfReport,f.e.period);assert.equal(r.isAmendment,f.m.documentType==='4/A');assert.notEqual(r.parserStatus,'unavailable');
      currentStage='retain_'+f.m.accession;
      assert.equal((await store.putImmutable(d)).status,'CREATED');
      assert.deepEqual(await store.get(d.accessionNumber),d);
      currentStage='reconcile_'+f.m.accession;
      const result=await service.reconcile(d.accessionNumber);assert.ok(result.status==='persisted'||result.status==='partial');
      if(!('record'in result))throw Error('PROJECTION_ABSENT');
      const p=result.record.projection!,rows=p.transactions;
      assert.equal(rows.length,f.e.rows.length);
      for(const [i,row]of rows.entries()){
        const e=f.e.rows[i];assert.equal(row.data.transactionCode,e.code);assert.equal(row.data.transactionDate,e.transactionDate);
        assert.equal(row.data.shares,e.shares);assert.equal(row.data.price,e.price);
        assert.deepEqual([...new Set(row.data.footnoteReferences.flatMap(r=>r.ids))].sort(),e.footnoteIds.slice().sort());
      }
      emit({event:'filing_verified',accession:d.accessionNumber,form:r.formType,issuerCik:r.issuerCik,ownerCiks:r.reportingOwnerCiks,
        filingDate:r.filingDate,filingDateBasis:'existing_SEC_fixture_provenance',periodOfReport:r.periodOfReport,
        amendment:r.isAmendment,sourceUrl:d.sourceUrl,hash:d.rawXmlHash,parserStatus:r.parserStatus,reconciliationState:result.status,
        rows:rows.length,issues:p.parsed!.issues.map(i=>i.code),unsupported:p.parsed!.unsupported});
    }
    currentStage='independent_process_readback';
    const child=spawnSync(process.execPath,['--conditions=react-server','--import','tsx',fileURLToPath(import.meta.url),'--readback'],
      {encoding:'utf8',timeout:30000,env:{NODE_ENV:'test',PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
        SEC_PILOT_PORT:process.env.SEC_PILOT_PORT,SEC_PILOT_MARKER:process.env.SEC_PILOT_MARKER}});
    if(child.status!==0)throw Error('READBACK_PROCESS_FAILED');
    const readbackResult=JSON.parse(child.stdout.trim());assert.equal(readbackResult.checks.length,2);emit(readbackResult);
    currentStage='local_idempotency';
    const before=await admin.query('SELECT count(*)::int AS rows FROM sec_pilot.sec_raw_projection_transactions');
    for(const f of filings){const d=(await store.get(f.m.accession))!;assert.equal((await store.putImmutable(d)).status,'ALREADY_EXISTS');
      const prior=(await service.inspect(f.m.accession))[0];const again=await service.reconcile(f.m.accession);assert.equal(again.status,prior.state);}
    const after=await admin.query('SELECT count(*)::int AS rows FROM sec_pilot.sec_raw_projection_transactions');
    assert.deepEqual(after.rows,before.rows);assert.equal(requestCount,4);
    emit({event:'sec_pilot_complete',status:'PASS',requestCount,requests,transactionRowsBefore:before.rows[0].rows,transactionRowsAfter:after.rows[0].rows,
      idempotency:true,additionalSecRequests:0});
  }finally{await rawPool.end();await worker.end();await admin.end();}
}
async function offline(){
  assert.equal(approved.size,4);
  for(const f of filings){
    const xml=await readFile(new URL(`../lib/utils/fixtures/secForm4Real/${f.m.file}`,import.meta.url),'utf8');
    let calls=0;const e=await resolveOwnershipXmlDocument(f.metadata,async(url,kind)=>{
      assert.ok(approved.has(url));calls++;
      return kind==='json'?JSON.stringify({directory:{name:new URL(f.index).pathname.replace(/\/index.json$/,''),item:[{name:f.metadata.primaryDocument}]}}):xml;
    },Date.now);
    assert.equal(calls,2);assert.equal(prepareForm4Retention(e).rawXmlHash,f.m.sha256);
  }
  emit({event:'offline_plan_check',status:'PASS',networkRequests:0});
}
async function main(){try{
  if(process.argv.includes('--offline-check'))await offline();
  else if(process.argv.includes('--readback'))await readback();
  else if(process.argv.includes('--execute'))await execute();
  else throw Error('EXPLICIT_MODE_REQUIRED');
}catch{
  emit({event:'sec_pilot_stopped',status:'FAIL',stage:currentStage,requestCount,requests});process.exitCode=1;
}}
void main();
