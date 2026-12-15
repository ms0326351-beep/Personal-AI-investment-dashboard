import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { FileRawXmlStore } from './fileRawXmlStore';
import { prepareForm4Retention, retainForm4 } from './form4RawRetention';
import { parseForm4Xml } from '../utils/secForm4Parser';
import { secPersistenceAmounts } from '../utils/secPersistenceAmounts';
import manifest from '../utils/fixtures/secForm4Real/manifest.json';
import { secContractInput, secContractEnvelope } from './testing/secIngestionContract';
import { form4Xml, ownerXml, transactionXml } from '../utils/fixtures/secForm4Xml';
import { SecTransportError } from '../types/secTransport';

async function isolated(run:(directory:string)=>Promise<void>){const d=await mkdtemp(join(tmpdir(),'form4-retention-'));try{await run(d);}finally{await rm(d,{recursive:true,force:true});}}
const synthetic=(xml=form4Xml())=>secContractEnvelope(xml,secContractInput);
for(const m of manifest){
  test(`durable official SEC round-trip: ${m.file}`,()=>isolated(async directory=>{
    const xml=await readFile(new URL(`../utils/fixtures/secForm4Real/${m.file}`,import.meta.url),'utf8');
    const url=new URL(m.sourceUrl),parts=url.pathname.split('/');
    const envelope={...synthetic(xml),cik:parts[4].padStart(10,'0'),accessionNumber:m.accession,filingKey:`sec:${m.accession}`,
      formType:m.documentType as '4'|'4/A',filingDate:m.filedAt,primaryDocument:parts.at(-1)!,resolvedDocument:parts.at(-1)!,
      sourceUrl:m.sourceUrl,presentationUrl:m.sourceUrl,indexUrl:m.sourceUrl.slice(0,m.sourceUrl.lastIndexOf('/')+1)+'index.json',retrievedAt:m.retrievedAt};
    const document=prepareForm4Retention(envelope),store=new FileRawXmlStore(directory);
    assert.equal((await store.putImmutable(document)).status,'CREATED');
    const loaded=await new FileRawXmlStore(directory).get(m.accession);assert.deepEqual(loaded,document);assert.equal(loaded!.rawXmlHash,m.sha256);
    const parse=(raw:string)=>parseForm4Xml(raw,{filingId:m.accession,accessionNumber:m.accession,sourceIdentifier:m.sourceUrl,
      sourceUrl:m.sourceUrl,filingUrl:m.sourceUrl,filedAt:m.filedAt,retrievedAt:m.retrievedAt,origin:'public'});
    const before=parse(xml),after=parse(loaded!.rawXml);assert.deepEqual(after,before);assert.ok(after.source);
    assert.equal(after.source.dates.asOfDate,null);assert.equal(after.source.dates.periodEnd,null);
    assert.deepEqual(after.source.transactions.map(t=>t.footnoteReferences),before.source!.transactions.map(t=>t.footnoteReferences));
    assert.equal(document.retention!.isAmendment,m.documentType==='4/A');
    // A separate Node process reads the actual disk record, not a shared Map.
    const hash=execFileSync(process.execPath,['-e',"const f=require('fs'),c=require('crypto');const d=JSON.parse(f.readFileSync(process.argv[1],'utf8'));process.stdout.write(c.createHash('sha256').update(d.rawXml,'utf8').digest('hex'))",join(directory,m.accession+'.json')],{encoding:'utf8'});
    assert.equal(hash,m.sha256);
  }));
}
test('independent adapters publish one winner and preserve conflicting content',()=>isolated(async d=>{
  const doc=prepareForm4Retention(synthetic());
  const results=await Promise.all(Array.from({length:10},()=>new FileRawXmlStore(d).putImmutable(doc)));
  assert.equal(results.filter(r=>r.status==='CREATED').length,1);
  assert.equal(results.filter(r=>r.status==='ALREADY_EXISTS').length,9);
  const changed=prepareForm4Retention(synthetic(form4Xml({transactions:transactionXml({shares:'101'})})));
  assert.equal((await new FileRawXmlStore(d).putImmutable(changed)).status,'INTEGRITY_CONFLICT');
  assert.deepEqual(await new FileRawXmlStore(d).get(doc.accessionNumber),doc);
  assert.deepEqual(await readdir(d),[doc.accessionNumber+'.json']);
}));
test('joint owners and exact decimal lexemes survive disk retention',()=>isolated(async d=>{
  const xml=form4Xml({owners:ownerXml()+ownerXml(undefined,'0000000003'),transactions:transactionXml({shares:'9007199254740993.123456789',price:'12.500000000000000001'})});
  const doc=prepareForm4Retention(synthetic(xml));await new FileRawXmlStore(d).putImmutable(doc);
  assert.equal(doc.retention!.reportingOwnerCiks.length,2);
  const loaded=(await new FileRawXmlStore(d).get(doc.accessionNumber))!;
  const parsed=parseForm4Xml(loaded.rawXml,{filingId:doc.accessionNumber,sourceIdentifier:doc.sourceUrl,retrievedAt:doc.retrievedAt,origin:'public'});
  assert.equal(secPersistenceAmounts(parsed,parsed.source!.transactions[0]).shares,'9007199254740993.123456789');
  assert.equal(secPersistenceAmounts(parsed,parsed.source!.transactions[0]).price,'12.500000000000000001');
}));
test('malformed and missing identifiers remain explicit, never success ingestion',()=>isolated(async d=>{
  for(const xml of ['<bad',form4Xml().replace(/<issuerCik>.*?<\/issuerCik>/,'').replace(/<rptOwnerCik>.*?<\/rptOwnerCik>/,'')]){
    const result=await retainForm4(new FileRawXmlStore(d),async()=>synthetic(xml));
    assert.notEqual(result.status,'FAILED');
    if('identifiersComplete' in result)assert.equal(result.identifiersComplete,false);
    if(xml==='<bad')assert.equal('parserStatus' in result&&result.parserStatus,'unavailable');
    // Separate directory iteration avoids treating two different inputs as overwrite.
    await rm(join(d,secContractInput.accessionNumber+'.json'));
  }
}));
test('transport vs storage failures are safe and distinguishable',()=>isolated(async d=>{
  const store=new FileRawXmlStore(d);
  assert.deepEqual(await retainForm4(store,async()=>{throw new SecTransportError('NETWORK_ERROR');}),{status:'FAILED',category:'TRANSPORT'});
  assert.deepEqual(await readdir(d),[]);
  const file=join(d,'not-directory');await writeFile(file,'occupied');
  const result=await retainForm4(new FileRawXmlStore(file),async()=>synthetic());
  assert.deepEqual(result,{status:'FAILED',category:'STORAGE'});
}));
test('tampering hash or metadata fails closed on read/write',()=>isolated(async d=>{
  const store=new FileRawXmlStore(d),doc=prepareForm4Retention(synthetic());
  await assert.rejects(store.putImmutable({...doc,rawXmlHash:'0'.repeat(64)}));
  await store.putImmutable(doc);
  await writeFile(join(d,doc.accessionNumber+'.json'),JSON.stringify({...doc,rawXml:doc.rawXml+' '}));
  await assert.rejects(store.get(doc.accessionNumber),/RAW_RETENTION_READ_FAILED/);
}));
test('missing filing date cannot be replaced by periodOfReport',()=>{
  assert.throws(()=>prepareForm4Retention({...synthetic(),filingDate:''}));
});
