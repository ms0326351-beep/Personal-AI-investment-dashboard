import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, link, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { RawXmlDocument, RawXmlStore } from '../types/rawXmlStore';
import { secAccessionDirectoryUrl, secFilingKey } from '../utils/secEndpoints';
import { prepareForm4Retention } from './form4RawRetention';
import { isDeepStrictEqual } from 'node:util';

function validate(document:RawXmlDocument) {
  secFilingKey(document.accessionNumber);
  const r=document.retention;
  if(!r || createHash('sha256').update(document.rawXml,'utf8').digest('hex')!==document.rawXmlHash || document.hashBasis!=='decoded_xml_utf8')throw new Error('INVALID_RAW_RECORD');
  const rebuilt=prepareForm4Retention({source:'SEC',cik:r.archiveCik,accessionNumber:document.accessionNumber,
    primaryDocument:r.primaryDocument,formType:r.formType,filingDate:r.filingDate,
    filingKey:secFilingKey(document.accessionNumber),sourceUrl:document.sourceUrl,retrievedAt:document.retrievedAt,rawXml:document.rawXml,
    presentationUrl:r.filingUrl,indexUrl:secAccessionDirectoryUrl(r.archiveCik,document.accessionNumber)+'index.json',
    resolvedDocument:document.sourceUrl.split('/').at(-1)!,resolutionMethod:r.resolutionMethod??'index_unique_ownership'});
  if(!isDeepStrictEqual(document,rebuilt))throw new Error('RAW_RECORD_METADATA_MISMATCH');
}
/** Local durable filesystem only. Atomic no-replace hard-link publication after fsync.
 * Requires a trusted directory on a filesystem supporting hard links; never Netlify /tmp.
 * Does not claim host-loss durability, cloud retention, or atomicity with PostgreSQL.
 */
export class FileRawXmlStore implements RawXmlStore {
  constructor(private readonly directory:string){if(!isAbsolute(directory))throw new Error('ABSOLUTE_RETENTION_DIRECTORY_REQUIRED');}
  private path(accession:string){secFilingKey(accession);return join(this.directory,accession+'.json');}
  async get(accession:string):Promise<RawXmlDocument|null>{
    const path=this.path(accession);
    try {const document=JSON.parse(await readFile(path,'utf8')) as RawXmlDocument;validate(document);
      if(document.accessionNumber!==accession)throw new Error();return document;
    }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw new Error('RAW_RETENTION_READ_FAILED');}
  }
  async exists(accession:string){return (await this.get(accession))!==null;}
  async putImmutable(input:RawXmlDocument){
    const document=structuredClone(input);validate(document);
    await mkdir(this.directory,{recursive:true,mode:0o700});
    const target=this.path(document.accessionNumber),temporary=join(this.directory,randomUUID()+'.tmp');
    try {
      const file=await open(temporary,'wx',0o600);
      try {await file.writeFile(JSON.stringify(document),'utf8');await file.sync();}finally{await file.close();}
      let created=true;
      try {await link(temporary,target);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;created=false;}
      const stored=await this.get(document.accessionNumber);if(!stored)throw new Error();
      const status=stored.rawXmlHash!==document.rawXmlHash?'INTEGRITY_CONFLICT' as const:created?'CREATED' as const:'ALREADY_EXISTS' as const;
      // Equal content cannot silently replace conflicting provenance.
      if(status==='ALREADY_EXISTS' && !isDeepStrictEqual(stored.retention,{...document.retention}))throw new Error('RETENTION_METADATA_CONFLICT');
      return {status,reference:{key:secFilingKey(document.accessionNumber),rawXmlHash:stored.rawXmlHash,hashBasis:stored.hashBasis}};
    }catch {throw new Error('RAW_RETENTION_WRITE_FAILED');}
    finally {await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw new Error('RAW_RETENTION_TEMP_CLEANUP_FAILED');});}
  }
}
