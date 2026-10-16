import 'server-only';
import type { Pool } from 'pg';
import type { RawXmlDocument } from '../../types/rawXmlStore';
import type { SecIngestionRecord } from '../../types/secIngestion';
import { SecRepositoryWriteError } from '../../types/secIngestion';
import { parseForm4Xml, SEC_FORM4_PARSER_VERSION } from '../../utils/secForm4Parser';
import { secPersistenceAmounts } from '../../utils/secPersistenceAmounts';
import { secAccessionDirectoryUrl, secFilingKey } from '../../utils/secEndpoints';
import { validateSecIngestionSnapshot } from '../secIngestionRepository';
import { secPostgresSchema } from './secPostgresRepository';
import { PostgresRawXmlStore, rawTransaction } from './postgresRawXmlStore';

export const RAW_PROCESSING_VERSION={parser:SEC_FORM4_PARSER_VERSION,normalization:'sec-raw-normalization-v1',schema:'sec-ingestion-v1'} as const;
export type RawProcessingState='fetched'|'raw_retained'|'parsed'|'normalized'|'persisted'|'partial'|'failed';
type Failure='PARSER_FAILED'|'IDENTIFIERS_MISSING'|'NORMALIZATION_FAILED'|'PROJECTION_WRITE_FAILED';
export interface RawProcessingRecord {
  accession_number:string;raw_xml_hash:string;parser_version:string;normalization_version:string;projection_schema_version:string;
  state:RawProcessingState;steps:RawProcessingState[];failure_code:Failure|null;projection:SecIngestionRecord|null;
}
const terminal=(s:string)=>s==='persisted'||s==='partial';
const key=(accession:string)=>[accession,RAW_PROCESSING_VERSION.parser,RAW_PROCESSING_VERSION.normalization,RAW_PROCESSING_VERSION.schema];

/** Pure projection. Does not use publicFilingNormalization's JS-number quantities
 * as a persistence boundary. Existing exact-decimal and snapshot validators apply.
 */
export function rawProjection(raw:RawXmlDocument,parsed:ReturnType<typeof parseForm4Xml>):SecIngestionRecord {
  const r=raw.retention!;
  if(!parsed.source || parsed.status==='unavailable')throw Error('PARSER_FAILED');
  if(!r.resolutionMethod)throw Error('RESOLVER_PROVENANCE_MISSING');
  const source=parsed.source,filingKey=secFilingKey(raw.accessionNumber);
  const metadata={cik:r.archiveCik,accessionNumber:raw.accessionNumber,primaryDocument:r.primaryDocument,formType:r.formType,filingDate:r.filingDate};
  const document=raw.sourceUrl.split('/').at(-1)!;
  return validateSecIngestionSnapshot({schemaVersion:'sec-ingestion-v1',filingKey,accessionNumber:raw.accessionNumber,metadata,
    state:parsed.status==='partial'?'PARTIAL':'PARSED',steps:['PENDING','FETCHED',parsed.status==='partial'?'PARTIAL':'PARSED'],
    provenance:{...metadata,source:'SEC',filingKey,sourceUrl:raw.sourceUrl,presentationUrl:r.filingUrl,
      indexUrl:secAccessionDirectoryUrl(r.archiveCik,raw.accessionNumber)+'index.json',resolvedDocument:document,
      resolutionMethod:r.resolutionMethod,retrievedAt:raw.retrievedAt,rawXmlHash:raw.rawXmlHash,hashAlgorithm:'sha256',
      hashBasis:raw.hashBasis,parserVersion:source.provenance.parserVersion,parserSchemaVersion:source.schemaVersion,
      rawXmlReference:{key:filingKey,rawXmlHash:raw.rawXmlHash,hashBasis:raw.hashBasis}},
    parsed,transactions:source.transactions.map((data,i)=>({id:`${filingKey}:non_derivative:${i+1}`,accessionNumber:raw.accessionNumber,
      table:'non_derivative',rowIndex:i+1,data,persistenceAmounts:secPersistenceAmounts(parsed,data)})),
    amendment:{isAmendment:r.isAmendment,amendsAccessionNumber:null,lineageStatus:r.isAmendment?'unknown':'not_applicable'},failure:null});
}

/** Operator-only library. No fetch, env defaults, scheduling, active-version
 * promotion, deletion, or writes into the legacy sec_filings/transactions tables.
 * Each revision is queryable explicitly; ordinary reconciliation never changes it.
 */
export class RawXmlReconciliation {
  private readonly schema:string;
  private readonly store:PostgresRawXmlStore;
  constructor(private readonly pool:Pool,schema:string){this.schema=secPostgresSchema(schema);this.store=new PostgresRawXmlStore(pool,schema);}
  async inspect(accession:string):Promise<RawProcessingRecord[]>{
    secFilingKey(accession);
    try{return (await this.pool.query<RawProcessingRecord>(`SELECT * FROM ${this.schema}.sec_raw_processing WHERE accession_number=$1
      ORDER BY parser_version,normalization_version,projection_schema_version`,[accession])).rows;}
    catch{throw Error('RAW_RECONCILIATION_READ_FAILED');}
  }
  async reconcile(accession:string,options:{reprocess?:boolean}={}){
    secFilingKey(accession);
    let raw:RawXmlDocument|null;
    try{raw=await this.store.get(accession);}catch{return {status:'STORAGE_UNAVAILABLE' as const};}
    if(!raw)return {status:'RAW_MISSING' as const};
    try{
      const records=await this.inspect(accession),current=records.find(r=>r.parser_version===RAW_PROCESSING_VERSION.parser&&
        r.normalization_version===RAW_PROCESSING_VERSION.normalization&&r.projection_schema_version===RAW_PROCESSING_VERSION.schema);
      if(current&&terminal(current.state))return {status:current.state as 'persisted'|'partial',record:current};
      if(!current&&records.length&&!options.reprocess)return {status:'REPROCESSING_REQUIRED' as const};
      await rawTransaction(this.pool,async c=>{
        await c.query(`INSERT INTO ${this.schema}.sec_raw_processing
          (accession_number,parser_version,normalization_version,projection_schema_version,raw_xml_hash,state,steps)
          VALUES ($1,$2,$3,$4,$5,'raw_retained','["fetched","raw_retained"]'::jsonb)
          ON CONFLICT DO NOTHING`,[...key(accession),raw!.rawXmlHash]);
      });
      // Replay computation from immutable source after crashes, never rely on a
      // remembered process state. No SQL transaction remains open while parsing.
      const parsed=parseForm4Xml(raw.rawXml,{filingId:accession,accessionNumber:accession,sourceIdentifier:raw.sourceUrl,
        sourceUrl:raw.sourceUrl,filingUrl:raw.retention!.filingUrl,filedAt:raw.retention!.filingDate,
        retrievedAt:raw.retrievedAt,origin:'public'});
      if(parsed.status==='unavailable'||!parsed.source||parsed.source.filingType!==raw.retention!.formType)return await this.failed(accession,'PARSER_FAILED');
      if(!parsed.source.issuer.identifier || !parsed.source.reportingOwners.length ||
        parsed.source.reportingOwners.some(o=>!o.identity.identifier))return await this.failed(accession,'IDENTIFIERS_MISSING');
      await this.advance(accession,'parsed');
      let projection:SecIngestionRecord;
      try{projection=rawProjection(raw,parsed);}catch{return await this.failed(accession,'NORMALIZATION_FAILED');}
      await this.advance(accession,'normalized');
      try{
        return await rawTransaction(this.pool,async c=>{
          const locked=await c.query<RawProcessingRecord>(`SELECT * FROM ${this.schema}.sec_raw_processing WHERE
            accession_number=$1 AND parser_version=$2 AND normalization_version=$3 AND projection_schema_version=$4 FOR UPDATE`,key(accession));
          const row=locked.rows[0];if(!row||row.raw_xml_hash!==raw!.rawXmlHash)throw Error();
          if(terminal(row.state))return {status:row.state as 'persisted'|'partial',record:row};
          for(const t of projection.transactions){const a=t.persistenceAmounts;
            await c.query(`INSERT INTO ${this.schema}.sec_raw_projection_transactions
              (accession_number,parser_version,normalization_version,projection_schema_version,row_ordinal,transaction_identity,shares,price,ownership_after,row_data)
              VALUES ($1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$9::numeric,$10::jsonb)`,
              [...key(accession),t.rowIndex,t.id,a.shares,a.price,a.ownershipAfter,JSON.stringify(t)]);
          }
          const state=projection.state==='PARTIAL'?'partial':'persisted';
          const result=await c.query<RawProcessingRecord>(`UPDATE ${this.schema}.sec_raw_processing SET
            state=$5,steps=$6::jsonb,failure_code=NULL,projection=$7::jsonb,updated_at=now() WHERE
            accession_number=$1 AND parser_version=$2 AND normalization_version=$3 AND projection_schema_version=$4 RETURNING *`,
            [...key(accession),state,JSON.stringify(['fetched','raw_retained','parsed','normalized',state]),JSON.stringify(projection)]);
          return {status:state as 'persisted'|'partial',record:result.rows[0]};
        });
      }catch(error){
        if(error instanceof SecRepositoryWriteError&&error.commitOutcome==='UNKNOWN')return {status:'ACKNOWLEDGEMENT_UNKNOWN' as const};
        return await this.failed(accession,'PROJECTION_WRITE_FAILED');
      }
    }catch(error){return {status:error instanceof SecRepositoryWriteError&&error.commitOutcome==='UNKNOWN'?'ACKNOWLEDGEMENT_UNKNOWN' as const:'STORAGE_UNAVAILABLE' as const};}
  }
  private async advance(accession:string,state:'parsed'|'normalized'){
    await rawTransaction(this.pool,async c=>{
      await c.query(`UPDATE ${this.schema}.sec_raw_processing SET state=$5,steps=$6::jsonb,failure_code=NULL,updated_at=now()
        WHERE accession_number=$1 AND parser_version=$2 AND normalization_version=$3 AND projection_schema_version=$4
        AND state IN ('raw_retained','failed'${state==='normalized'?",'parsed'":''})`,
        [...key(accession),state,JSON.stringify(state==='parsed'?['fetched','raw_retained','parsed']:['fetched','raw_retained','parsed','normalized'])]);
    });
  }
  private async failed(accession:string,code:Failure){
    await rawTransaction(this.pool,async c=>{
      await c.query(`UPDATE ${this.schema}.sec_raw_processing SET state='failed',failure_code=$5,
        steps=steps||'"failed"'::jsonb,failures=failures||jsonb_build_array(jsonb_build_object('code',$5::text,'at',now())),updated_at=now() WHERE accession_number=$1 AND parser_version=$2
        AND normalization_version=$3 AND projection_schema_version=$4 AND state NOT IN ('persisted','partial')`,[...key(accession),code]);
    });
    const row=(await this.inspect(accession)).find(r=>r.parser_version===RAW_PROCESSING_VERSION.parser&&r.normalization_version===RAW_PROCESSING_VERSION.normalization&&r.projection_schema_version===RAW_PROCESSING_VERSION.schema)!;
    return {status:row.state,record:row};
  }
}
