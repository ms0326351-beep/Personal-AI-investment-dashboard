import 'server-only';
import { createHash } from 'node:crypto';
import type { RawXmlDocument, RawXmlStore } from '../types/rawXmlStore';
import { SecTransportError, type SecResolvedXmlEnvelope } from '../types/secTransport';
import { secAccessionDirectoryUrl, secDocumentUrl, secFilingKey, validateSecMetadata } from '../utils/secEndpoints';
import { parseForm4Xml, SEC_FORM4_PARSER_VERSION } from '../utils/secForm4Parser';

/** Pure transport-to-retention boundary. Retention is not a successful ingestion. */
export function prepareForm4Retention(envelope:SecResolvedXmlEnvelope):RawXmlDocument {
  const metadata=validateSecMetadata(envelope);
  const directory=secAccessionDirectoryUrl(metadata.cik,metadata.accessionNumber);
  if(envelope.source!=='SEC' || envelope.filingKey!==secFilingKey(metadata.accessionNumber) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*\.xml$/.test(envelope.resolvedDocument) || envelope.resolvedDocument.includes('..') ||
    envelope.sourceUrl!==directory+envelope.resolvedDocument || envelope.indexUrl!==directory+'index.json' ||
    envelope.presentationUrl!==secDocumentUrl(metadata) || !Number.isFinite(Date.parse(envelope.retrievedAt)) ||
    !['index_primary_basename','index_unique_ownership'].includes(envelope.resolutionMethod) || typeof envelope.rawXml!=='string') {
    throw new Error('INVALID_RETENTION_ENVELOPE');
  }
  const parsed=parseForm4Xml(envelope.rawXml,{filingId:metadata.accessionNumber,accessionNumber:metadata.accessionNumber,
    sourceIdentifier:envelope.sourceUrl,sourceUrl:envelope.sourceUrl,filingUrl:envelope.presentationUrl,
    filedAt:metadata.filingDate,retrievedAt:envelope.retrievedAt,origin:'public'});
  if(parsed.source && parsed.source.filingType!==metadata.formType)throw new Error('RETENTION_FORM_MISMATCH');
  return {accessionNumber:metadata.accessionNumber,rawXml:envelope.rawXml,
    rawXmlHash:createHash('sha256').update(envelope.rawXml,'utf8').digest('hex'),hashBasis:'decoded_xml_utf8',
    sourceUrl:envelope.sourceUrl,retrievedAt:envelope.retrievedAt,
    retention:{schemaVersion:'raw-form4-v1',formType:metadata.formType,archiveCik:metadata.cik,
      primaryDocument:metadata.primaryDocument,filingUrl:envelope.presentationUrl,filingDate:metadata.filingDate,
      issuerCik:parsed.source?.issuer.identifier?.value??null,
      reportingOwnerCiks:parsed.source?.reportingOwners.map(o=>o.identity.identifier?.value??null)??[],
      periodOfReport:parsed.periodOfReport,parserVersion:SEC_FORM4_PARSER_VERSION,
      parserSchemaVersion:parsed.source?.schemaVersion??null,parserStatus:parsed.status,isAmendment:metadata.formType==='4/A',resolutionMethod:envelope.resolutionMethod}};
}

/** No client defaults, network side effects, repository writes or hidden retries. */
export async function retainForm4(store:RawXmlStore,fetchDocument:()=>Promise<SecResolvedXmlEnvelope>) {
  let document:RawXmlDocument;
  try {document=prepareForm4Retention(await fetchDocument());}
  catch(error){return {status:'FAILED' as const,category:error instanceof SecTransportError?'TRANSPORT' as const:'VALIDATION' as const};}
  try {
    const saved=await store.putImmutable(document);
    return {status:saved.status,reference:saved.reference,parserStatus:document.retention!.parserStatus,
      identifiersComplete:document.retention!.issuerCik!==null && document.retention!.reportingOwnerCiks.length>0 && document.retention!.reportingOwnerCiks.every(c=>c!==null)};
  } catch {return {status:'FAILED' as const,category:'STORAGE' as const};}
}
