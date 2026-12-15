import type { ExposureDataset } from '../types/exposure';
import { DEMAND_KINDS, NEWS_RELATION_TYPES, type NewsExposureCatalog, type NewsExposureEvent } from '../types/newsExposure';
import { validDate, validateExposureDataset } from './exposureValidation';
import { NEWS_CANDIDATE_RELATION_TYPES, type NewsRelationValidationScope } from '../types/newsExposure';
import { selectNewsAnalysisInput } from './newsAnalysisInput';

const check=(ok:boolean,field:string)=>{if(!ok) throw new Error(`Invalid news exposure: ${field}`);};
const nonempty=(s:string)=>typeof s==='string' && s.trim().length>0;
export function validateNewsExposureCatalog(catalog:NewsExposureCatalog,foundation:ExposureDataset) {
  validateExposureDataset(foundation);
  check(nonempty(catalog.version),'version');
  const ids=new Set(foundation.entities.map(e=>e.id)), bindings=new Set<string>();
  const aliasOwners=new Map<string,string>();
  const edges=new Map(foundation.relationships.map(e=>[e.id,e]));
  const sources=new Set(foundation.sources.map(s=>s.id)), evidence=new Map(foundation.evidence.map(e=>[e.id,e]));
  for(const b of catalog.bindings) {
    check(ids.has(b.entityId) && !bindings.has(b.entityId) && b.aliases.length>0 && b.aliases.every(nonempty),'entity binding'); bindings.add(b.entityId);
    for(const alias of b.aliases) {
      const key=alias.trim().toLowerCase();
      check(!aliasOwners.has(key) || aliasOwners.get(key)===b.entityId,'ambiguous alias');aliasOwners.set(key,b.entityId);
    }
  }
  for(const r of catalog.rules) {
    check(edges.has(r.relationshipId),'relationship reference');
    check(['forward','reverse'].includes(r.traversal) && NEWS_RELATION_TYPES.includes(r.relationshipType),'traversal/type');
    if(['supplier_to_customer','customer_to_supplier'].includes(r.relationshipType)) {
      const edge=edges.get(r.relationshipId)!;
      const supplierToCustomer=(edge.type==='SUPPLIES' && r.traversal==='forward') || (edge.type==='CUSTOMER_OF' && r.traversal==='reverse');
      check(['SUPPLIES','CUSTOMER_OF'].includes(edge.type) && (r.relationshipType==='supplier_to_customer')===supplierToCustomer,'supplier direction mismatch');
    }
    check(!['ETF_holding','portfolio_holding'].includes(r.relationshipType),'ownership must use look-through');
    check(['same','opposite','mixed','unknown'].includes(r.sensitivity),'sensitivity');
    check(['high','medium','low','unknown'].includes(r.confidence),'confidence');
    check(nonempty(r.rationale) && validDate(r.asOf) && r.invalidationConditions.length>0 && r.invalidationConditions.every(nonempty),'rule metadata');
    check(r.sourceIds.every(id=>sources.has(id)) && r.evidenceIds.every(id=>evidence.has(id) && r.sourceIds.includes(evidence.get(id)!.sourceId)),'rule evidence');
    if(r.scenario) check(nonempty(r.scenario.condition) && DEMAND_KINDS.includes(r.scenario.demandKind),'scenario');
  }
}
export function validateNewsExposureEvent(event:NewsExposureEvent) {
  check(nonempty(event.news.id) && validDate(event.news.publishedAt) && validDate(event.observedAt) && Date.parse(event.observedAt)>=Date.parse(event.news.publishedAt),'news metadata');
  for(const a of event.anchors) check(nonempty(a.entityId) && nonempty(a.mention) && ['positive','negative','mixed','uncertain'].includes(a.direction) && ['high','medium','low','unknown'].includes(a.confidence),'anchor');
  if(event.scenario) check(nonempty(event.scenario.condition) && DEMAND_KINDS.includes(event.scenario.demandKind),'event scenario');
}

/** Separate, opt-in boundary. Does not alter validateNewsExposureEvent or publish relations.
 * Only ordinary data is supported. Proxy traps may throw; callers must treat rejection as refusal.
 */
export async function validateNewsRelationCandidates(event:unknown,scope:unknown):Promise<void> {
  const fail=()=>{throw new Error('Invalid news relation candidates');};
  const record=(v:unknown):Record<string,unknown>=>{
    if(!v || typeof v!=='object' || Array.isArray(v) || ![Object.prototype,null].includes(Object.getPrototypeOf(v))) return fail();
    return v as Record<string,unknown>;
  };
  const own=(v:unknown,key:string):unknown=>{
    const d=Object.getOwnPropertyDescriptor(record(v),key);
    if(!d || !d.enumerable || !('value' in d)) return fail();
    return d.value;
  };
  const array=(v:unknown):unknown[]=>{
    if(!Array.isArray(v) || Object.getPrototypeOf(v)!==Array.prototype) return fail();
    for(let i=0;i<v.length;i++) {
      const d=Object.getOwnPropertyDescriptor(v,String(i));
      if(!d || !d.enumerable || !('value' in d)) return fail();
    }
    return v;
  };
  // Reject accessors, cycles, inherited fields and non-JSON values before reading data.
  const seen=new Set<object>();
  const data=(v:unknown):void=>{
    if(v===null || typeof v==='string' || typeof v==='boolean' || (typeof v==='number' && Number.isFinite(v))) return;
    if(typeof v!=='object' || seen.has(v)) return fail();
    seen.add(v);
    if(Array.isArray(v)) array(v); else record(v);
    for(const key of Reflect.ownKeys(v)) {
      if(Array.isArray(v) && key==='length') continue;
      if(typeof key!=='string') return fail();
      const d=Object.getOwnPropertyDescriptor(v,key);
      if(!d || !d.enumerable || !('value' in d)) return fail();
      data(d.value);
    }
    seen.delete(v);
  };
  const text=(v:unknown):string=>typeof v==='string' && v.trim().length>0?v:fail();
  const strings=(v:unknown):string[]=>{
    const result=array(v).map(text);
    if(new Set(result).size!==result.length) return fail();
    return result;
  };
  const member=(v:unknown,values:readonly string[])=>{if(typeof v!=='string' || !values.includes(v)) fail();};
  const keys=(v:unknown,allowed:string[])=>{if(Object.keys(record(v)).some(k=>!allowed.includes(k))) fail();};
  if(!Object.hasOwn(record(event),'relations')) return;
  data(event);
  data(scope);
  // Snapshot before the first await: callers cannot change validated evidence mid-digest.
  event=structuredClone(event);
  scope=structuredClone(scope);
  const e=record(event);
  const relations=array(own(e,'relations'));
  const news=array(own(scope,'news'));
  const newsById=new Map<string,ReturnType<typeof selectNewsAnalysisInput>>();
  for(const item of news) {
    const id=text(own(item,'id'));
    for(const k of ['title','summary','source','publishedAt']) if(typeof own(item,k)!=='string') fail();
    for(const k of ['articleText','rssContent','contentSnippet']) if(Object.hasOwn(record(item),k) && typeof own(item,k)!=='string') fail();
    if(newsById.has(id)) fail();
    newsById.set(id,selectNewsAnalysisInput(item as NewsRelationValidationScope['news'][number]));
  }
  const eventNewsId=text(own(own(e,'news'),'id'));
  if(!newsById.has(eventNewsId)) fail();
  const eventInput=selectNewsAnalysisInput(own(e,'news') as NewsRelationValidationScope['news'][number]);
  const scopeInput=newsById.get(eventNewsId);
  if(!eventInput || !scopeInput || eventInput.basis!==scopeInput.basis || eventInput.item.title!==scopeInput.item.title || eventInput.item.summary!==scopeInput.item.summary) fail();
  const eventUrl=own(own(e,'news'),'url'),scopeUrl=own(scopeInput?.item,'url');
  if(typeof eventUrl!=='string' || typeof scopeUrl!=='string' || eventUrl!==scopeUrl ||
    !/^https?:\/\//i.test(eventUrl) || /[\s\u0000-\u001f\u007f\\]/u.test(eventUrl)) return fail();
  // Parse only to validate; compare and retain the original strings, never normalized URLs.
  const parsedEventUrl=new URL(eventUrl);
  if(!['https:','http:'].includes(parsedEventUrl.protocol) || !parsedEventUrl.hostname || parsedEventUrl.username || parsedEventUrl.password) fail();
  const ids={news:new Set(newsById.keys()),foundation:new Set(strings(own(scope,'foundationEntityIds'))),
    registry:new Set(strings(own(scope,'registryEntityIds'))),mention:new Set(strings(own(scope,'mentionIds')))};
  const sourceIds=new Set<string>();
  const sourceUrls=new Map<string,string>();
  for(const source of array(own(scope,'sources'))) {
    const id=text(own(source,'id'));
    if(sourceIds.has(id)) fail();
    sourceIds.add(id);
    text(own(source,'title'));
    const url=new URL(text(own(source,'url')));
    if(!['https:','http:'].includes(url.protocol) || url.username || url.password) fail();
    sourceUrls.set(id,text(own(source,'url')));
    if(!validDate(text(own(source,'retrievedAt')))) fail();
    if(Object.hasOwn(record(source),'publishedAt') && !validDate(text(own(source,'publishedAt')))) fail();
  }
  const evidenceIds=new Set<string>();
  for(const evidence of array(own(scope,'evidence'))) {
    const id=text(own(evidence,'id'));
    if(evidenceIds.has(id) || !sourceIds.has(text(own(evidence,'sourceId')))) fail();
    evidenceIds.add(id);
    if(!validDate(text(own(evidence,'observedAt')))) fail();
    const version=own(evidence,'contentVersion'),newsId=text(own(version,'newsId'));
    const selected=newsById.get(newsId);
    if(!selected) return fail();
    if(typeof selected.item.url!=='string' || sourceUrls.get(text(own(evidence,'sourceId')))!==selected.item.url) fail();
    const basis=own(evidence,'inputBasis');
    if(basis!==selected.basis || own(version,'format')!=='selected-news-v1') fail();
    const digest=text(own(version,'sha256'));
    if(!/^[a-f0-9]{64}$/.test(digest)) fail();
    const bytes=new TextEncoder().encode(JSON.stringify(['selected-news-v1',newsId,basis,selected.item.title,selected.item.summary]));
    const hash=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!==digest) fail();
    const locator=own(evidence,'locator'),field=own(locator,'field'),start=own(locator,'start'),end=own(locator,'end');
    member(field,['title','excerpt']);
    const content=field==='title'?selected.item.title:selected.item.summary;
    if(typeof start!=='number' || typeof end!=='number' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start || end>content.length) return fail();
    if(text(own(evidence,'excerpt'))!==content.slice(start,end)) fail();
  }
  const relationIds=new Set<string>();
  for(const relation of relations) {
    keys(relation,['id','newsId','source','target','relationType','nature','basis','evidenceIds','counterEvidenceIds','reasoning','limitations','verificationStatus']);
    const id=text(own(relation,'id'));
    if(relationIds.has(id) || own(relation,'newsId')!==eventNewsId) fail();
    relationIds.add(id);
    for(const key of ['source','target']) {
      const ref=own(relation,key),namespace=own(ref,'namespace');
      keys(ref,['namespace','id']);
      member(namespace,['news','foundation','registry','mention']);
      if(!ids[namespace as keyof typeof ids].has(text(own(ref,'id')))) fail();
    }
    const source=own(relation,'source');
    if(own(source,'namespace')==='news' && own(source,'id')!==eventNewsId) fail();
    member(own(relation,'relationType'),NEWS_CANDIDATE_RELATION_TYPES);
    member(own(relation,'nature'),['direct','indirect']);
    member(own(relation,'basis'),['reported','inferred','unknown']);
    member(own(relation,'verificationStatus'),['unreviewed','insufficient']);
    text(own(relation,'reasoning'));
    const limitations=strings(own(relation,'limitations'));
    if(own(relation,'verificationStatus')==='insufficient' && limitations.length===0) fail();
    const supporting=strings(own(relation,'evidenceIds')),counter=strings(own(relation,'counterEvidenceIds'));
    if([...supporting,...counter].some(id=>!evidenceIds.has(id)) || counter.some(id=>supporting.includes(id))) fail();
    if(own(relation,'relationType')==='inferred_security' && own(relation,'basis')!=='inferred') fail();
  }
}
