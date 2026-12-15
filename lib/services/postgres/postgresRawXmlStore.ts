import 'server-only';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolClient } from 'pg';
import type { RawXmlDocument, RawXmlStore } from '../../types/rawXmlStore';
import { SecRepositoryWriteError } from '../../types/secIngestion';
import { secAccessionDirectoryUrl, secDocumentUrl, secFilingKey, validateSecMetadata } from '../../utils/secEndpoints';
import { secPostgresSchema } from './secPostgresRepository';

export const MAX_RAW_XML_BYTES=2*1024*1024;

/** Validates retained evidence without invoking the currently installed parser.
 * Historical parser metadata is an observation, never a prerequisite to re-read XML.
 */
export function validateRetainedRaw(input:RawXmlDocument):RawXmlDocument {
  const d=structuredClone(input),r=d.retention;
  if(!r || r.schemaVersion!=='raw-form4-v1' || typeof d.rawXml!=='string' ||
    Buffer.byteLength(d.rawXml,'utf8')>MAX_RAW_XML_BYTES || d.hashBasis!=='decoded_xml_utf8' ||
    createHash('sha256').update(d.rawXml,'utf8').digest('hex')!==d.rawXmlHash ||
    !Number.isFinite(Date.parse(d.retrievedAt)))throw Error('INVALID_RAW_EVIDENCE');
  const metadata=validateSecMetadata({accessionNumber:d.accessionNumber,cik:r.archiveCik,
    primaryDocument:r.primaryDocument,formType:r.formType,filingDate:r.filingDate});
  const base=secAccessionDirectoryUrl(metadata.cik,metadata.accessionNumber);
  const name=d.sourceUrl.startsWith(base)?d.sourceUrl.slice(base.length):'';
  const cik=(value:unknown)=>value===null||typeof value==='string'&&/^\d{1,10}$/.test(value)&&/[1-9]/.test(value);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]*\.xml$/.test(name)||name.includes('..')||
    r.filingUrl!==secDocumentUrl(metadata)||r.isAmendment!==(r.formType==='4/A')||
    !cik(r.issuerCik)||!Array.isArray(r.reportingOwnerCiks)||!r.reportingOwnerCiks.every(cik)||
    !['parsed','partial','unavailable'].includes(r.parserStatus)||
    typeof r.parserVersion!=='string'||!r.parserVersion.trim()||r.parserVersion.length>120||
    !(r.parserSchemaVersion===null||typeof r.parserSchemaVersion==='string')||
    !(r.periodOfReport===null||typeof r.periodOfReport==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(r.periodOfReport)))throw Error('INVALID_RAW_EVIDENCE');
  return d;
}

/** One connection per transaction. No hidden retry after uncertain COMMIT. */
export async function rawTransaction<T>(pool:Pool,action:(client:PoolClient)=>Promise<T>):Promise<T>{
  let client:PoolClient;
  try{client=await pool.connect();}catch{throw new SecRepositoryWriteError('NOT_COMMITTED');}
  let commitStarted=false,broken=false;
  try{
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='10s'; SET LOCAL idle_in_transaction_session_timeout='15s'; SET LOCAL transaction_timeout='30s'");
    const value=await action(client);commitStarted=true;await client.query('COMMIT');return value;
  }catch{
    let rollback=false;
    if(!commitStarted){try{await client.query('ROLLBACK');rollback=true;}catch{broken=true;}}else broken=true;
    throw new SecRepositoryWriteError(rollback?'NOT_COMMITTED':'UNKNOWN');
  }finally{client.release(broken);}
}

export class PostgresRawXmlStore implements RawXmlStore {
  private readonly schema:string;
  constructor(private readonly pool:Pool,schema:string){this.schema=secPostgresSchema(schema);}
  async get(accession:string):Promise<RawXmlDocument|null>{
    secFilingKey(accession);
    try{
      const result=await this.pool.query<{raw_xml:string;raw_xml_hash:string;evidence:RawXmlDocument;content_length_bytes:number}>(
        `SELECT raw_xml,raw_xml_hash,evidence,content_length_bytes FROM ${this.schema}.sec_raw_documents WHERE accession_number=$1`,[accession]);
      const row=result.rows[0];if(!row)return null;
      const d=validateRetainedRaw({...row.evidence,rawXml:row.raw_xml,rawXmlHash:row.raw_xml_hash});
      if(d.accessionNumber!==accession||Buffer.byteLength(d.rawXml,'utf8')!==row.content_length_bytes)throw Error();return d;
    }catch{throw Error('RAW_RETENTION_READ_FAILED');}
  }
  async exists(accession:string){return (await this.get(accession))!==null;}
  async putImmutable(input:RawXmlDocument){
    const document=validateRetainedRaw(input),{rawXml,...evidence}=document;
    return rawTransaction(this.pool,async client=>{
      const inserted=await client.query(`INSERT INTO ${this.schema}.sec_raw_documents
        (accession_number,raw_xml,raw_xml_hash,content_length_bytes,evidence) VALUES ($1,$2,$3,$4,$5::jsonb)
        ON CONFLICT (accession_number) DO NOTHING RETURNING accession_number`,
        [document.accessionNumber,rawXml,document.rawXmlHash,Buffer.byteLength(rawXml,'utf8'),JSON.stringify(evidence)]);
      const existing=await client.query<{raw_xml_hash:string;evidence:RawXmlDocument}>(
        `SELECT raw_xml_hash,evidence FROM ${this.schema}.sec_raw_documents WHERE accession_number=$1`,[document.accessionNumber]);
      const row=existing.rows[0];if(!row)throw Error();
      const status=row.raw_xml_hash!==document.rawXmlHash?'INTEGRITY_CONFLICT' as const:inserted.rowCount?'CREATED' as const:'ALREADY_EXISTS' as const;
      if(status==='ALREADY_EXISTS'){
        // Retrieval/version changes are observations; source facts must not change.
        const facts=(d:Omit<RawXmlDocument,'rawXml'>)=>({accession:d.accessionNumber,sourceUrl:d.sourceUrl,
          formType:d.retention?.formType,archiveCik:d.retention?.archiveCik,filingDate:d.retention?.filingDate,
          primaryDocument:d.retention?.primaryDocument,filingUrl:d.retention?.filingUrl});
        if(!isDeepStrictEqual(facts(row.evidence),facts(evidence)))throw Error('RAW_METADATA_CONFLICT');
      }
      return {status,reference:{key:secFilingKey(document.accessionNumber),rawXmlHash:row.raw_xml_hash,hashBasis:'decoded_xml_utf8' as const}};
    });
  }
}
