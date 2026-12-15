export interface RawXmlDocument {
  accessionNumber:string;
  rawXml:string;
  rawXmlHash:string;
  hashBasis:'decoded_xml_utf8';
  sourceUrl:string;
  retrievedAt:string;
  /** Enriched retention contract; legacy callers may still retain opaque XML. */
  retention?: {
    schemaVersion:'raw-form4-v1';
    formType:'4'|'4/A';
    archiveCik:string;
    primaryDocument:string;
    filingUrl:string;
    filingDate:string;
    issuerCik:string|null;
    reportingOwnerCiks:(string|null)[];
    periodOfReport:string|null;
    parserVersion:string;
    parserSchemaVersion:string|null;
    parserStatus:'parsed'|'partial'|'unavailable';
    isAmendment:boolean;
    /** Observed resolver decision; never reconstructed from the filename. */
    resolutionMethod?:'index_primary_basename'|'index_unique_ownership';
  };
}
export interface RawXmlReference {key:string;rawXmlHash:string;hashBasis:'decoded_xml_utf8'}
export interface RawXmlStore {
  putImmutable(document:RawXmlDocument):Promise<{status:'CREATED'|'ALREADY_EXISTS'|'INTEGRITY_CONFLICT';reference:RawXmlReference}>;
  get(accessionNumber:string):Promise<RawXmlDocument|null>;
  exists(accessionNumber:string):Promise<boolean>;
}
