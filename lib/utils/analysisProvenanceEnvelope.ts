import type { NewsItem } from '../types';
import { selectNewsAnalysisInput, type NewsInputBasis } from './newsAnalysisInput';

export interface RawNewsVersion {
  format: 'raw-news-v1'; algorithm: 'SHA-256'; sha256: string;
  newsId: string; snapshotId: string; sourceUrl: string;
  sourceObservedAt: string | null; capturedAt: string; news: NewsItem;
}
export interface SelectedNewsVersion {
  format: 'selected-news-v1'; algorithm: 'SHA-256'; sha256: string;
  rawSha256: string; newsId: string; title: string; excerpt: string; inputBasis: NewsInputBasis;
}
/** Deliberately bounded J1 fixture body, NOT the full production Provider schema.
 * Only these fields are accepted. No HTTP wrapper, headers, tools or arbitrary metadata.
 * Both message strings must be caller-supplied non-secret fixture text.
 */
export interface ProvenanceRequestBody {
  model: string;
  max_completion_tokens: number;
  messages: [{ role: 'system'; content: string }, { role: 'user'; content: string }];
}
export interface ProviderNewsVersion {
  format: 'provider-input-v1'; algorithm: 'SHA-256'; sha256: string;
  selectedSha256: string; requestBodySha256: string;
  newsId: string; title: string; summary: string; source: string; publishedAt: string; informationScope: string;
  transformation: 'utf16-prefix-500-400-v1';
  differences: { titleTruncated: boolean; excerptTruncated: boolean };
}
export interface AnalysisConsistencyLink {
  callId: string; model: string; schemaVersion: string; startedAt: string; completedAt: string;
  providerSha256: string;
  result: { algorithm: 'SHA-256'; sha256: string; stage: 'provider-constrained' | 'service-constrained' };
}
export interface AnalysisProvenanceEnvelope {
  format: 'analysis-provenance-j1-v1';
  assurance: 'caller-data-consistency-only';
  raw: RawNewsVersion; selected: SelectedNewsVersion; provider: ProviderNewsVersion;
  analysisLink?: AnalysisConsistencyLink;
}
export interface AnalysisProvenanceInput {
  raw: Omit<RawNewsVersion, 'algorithm' | 'sha256'> & { sha256?: string };
  selected: Omit<SelectedNewsVersion, 'algorithm' | 'sha256'> & { sha256?: string };
  provider: Omit<ProviderNewsVersion, 'algorithm' | 'sha256' | 'requestBodySha256' | 'differences'> & {
    requestBody: ProvenanceRequestBody; sha256?: string; requestBodySha256?: string;
  };
  /** An unverified caller assertion. The result preimage is intentionally not retained. */
  analysisLink?: AnalysisConsistencyLink;
}
export type AnalysisProvenanceResult =
  | { status: 'consistent'; envelope: AnalysisProvenanceEnvelope }
  | { status: 'unavailable'; reason: 'invalid_or_inconsistent_data' };

const rawFields=['id','title','summary','source','url','publishedAt','relatedSymbols','relatedPersonIds',
  'origin','fallbackReason','rssContent','contentSnippet','articleText'] as const;
function refuse():never {throw new Error('Invalid provenance data');}
function object(value:unknown):Record<string,unknown> {
  if(!value || typeof value!=='object' || Array.isArray(value) ||
    ![Object.prototype,null].includes(Object.getPrototypeOf(value))) refuse();
  return value as Record<string,unknown>;
}
function fields(value:unknown,required:readonly string[],optional:readonly string[]=[]):Record<string,unknown> {
  const result=object(value);
  if(required.some(key=>!Object.hasOwn(result,key)) || Object.keys(result).some(key=>![...required,...optional].includes(key))) refuse();
  return result;
}
function text(value:unknown,nonempty=true):asserts value is string {
  if(typeof value!=='string' || (nonempty && !value.trim())) refuse();
}
function date(value:unknown):asserts value is string {
  text(value);
  if(!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value) || !Number.isFinite(Date.parse(value))) refuse();
}
function digest(value:unknown):asserts value is string {
  if(typeof value!=='string' || !/^[a-f0-9]{64}$/.test(value)) refuse();
}
/** Reject exotic objects/accessors before clone. Proxy traps remain outside this guarantee. */
function snapshot(value:unknown):unknown {
  const active=new Set<object>();
  const inspect=(v:unknown):void=>{
    if(v===null || typeof v==='string' || typeof v==='boolean' || (typeof v==='number' && Number.isFinite(v))) return;
    if(!v || typeof v!=='object' || active.has(v)) refuse();
    if(Array.isArray(v)) {
      if(Object.getPrototypeOf(v)!==Array.prototype) refuse();
      for(let i=0;i<v.length;i++) if(!Object.hasOwn(v,i)) refuse();
      if(Reflect.ownKeys(v).length!==v.length+1) refuse();
    } else object(v);
    active.add(v);
    for(const key of Reflect.ownKeys(v)) {
      if(Array.isArray(v) && key==='length') continue;
      const d=Object.getOwnPropertyDescriptor(v,key);
      if(typeof key!=='string' || !d || !d.enumerable || !('value' in d)) refuse();
      inspect(d.value);
    }
    active.delete(v);
  };
  inspect(value);
  return structuredClone(value);
}
function newsItem(value:unknown):asserts value is NewsItem {
  const n=fields(value,['id','title','summary','source','publishedAt','relatedSymbols'],rawFields);
  for(const key of ['id','title','summary','source','publishedAt']) text(n[key],false);
  text(n.id); date(n.publishedAt);
  for(const key of ['relatedSymbols','relatedPersonIds']) {
    if(!Object.hasOwn(n,key)) continue;
    const list=n[key];
    if(!Array.isArray(list)) refuse();
    for(const item of list) text(item,false);
  }
  for(const key of ['url','fallbackReason','rssContent','contentSnippet','articleText']) if(Object.hasOwn(n,key)) text(n[key],false);
  if(Object.hasOwn(n,'origin') && n.origin!=='rss' && n.origin!=='mock') refuse();
}
async function sha(value:unknown):Promise<string> {
  const bytes=new TextEncoder().encode(JSON.stringify(value));
  return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}
function optionalHash(record:Record<string,unknown>,key:string,computed:string):void {
  if(Object.hasOwn(record,key)) {digest(record[key]);if(record[key]!==computed) refuse();}
}

/** No network/clock/IO. Consistency does not attest delivery, model receipt or origin.
 * Accepts only the bounded non-secret fixture request body above; unknown fields are rejected,
 * never filtered. Arbitrary text cannot be certified secret-free by this utility.
 */
export async function buildAnalysisProvenanceEnvelope(input:unknown):Promise<AnalysisProvenanceResult> {
  try {
    const captured=snapshot(input); // All caller data captured before the first await.
    const root=fields(captured,['raw','selected','provider'],['analysisLink']);
    const a=fields(root.raw,['format','newsId','snapshotId','sourceUrl','sourceObservedAt','capturedAt','news'],['sha256']);
    newsItem(a.news); const news=a.news;
    if(a.format!=='raw-news-v1' || a.newsId!==news.id) refuse();
    text(a.snapshotId); text(a.sourceUrl); date(a.capturedAt);
    if(Date.parse(a.capturedAt)<Date.parse(news.publishedAt)) refuse();
    if(news.url!==a.sourceUrl || !/^https?:\/\//i.test(a.sourceUrl) || /[\s\u0000-\u001f\u007f\\]/u.test(a.sourceUrl)) refuse();
    const url=new URL(a.sourceUrl);
    if(!['https:','http:'].includes(url.protocol) || !url.hostname || url.username || url.password) refuse();
    const sourceObservedAt=a.sourceObservedAt;
    if(sourceObservedAt!==null) {
      date(sourceObservedAt);
      if(Date.parse(sourceObservedAt)>Date.parse(a.capturedAt) || Date.parse(sourceObservedAt)<Date.parse(news.publishedAt)) refuse();
    }
    const b=fields(root.selected,['format','rawSha256','newsId','title','excerpt','inputBasis'],['sha256']);
    const selected=selectNewsAnalysisInput(news);
    if(!selected || b.format!=='selected-news-v1' || b.newsId!==news.id || b.title!==selected.item.title ||
      b.excerpt!==selected.item.summary || b.inputBasis!==selected.basis) refuse();
    const c=fields(root.provider,['format','selectedSha256','newsId','title','summary','source','publishedAt','informationScope','transformation','requestBody'],['sha256','requestBodySha256']);
    if(c.format!=='provider-input-v1' || c.newsId!==news.id || c.transformation!=='utf16-prefix-500-400-v1' ||
      c.title!==selected.item.title.slice(0,500) || c.summary!==selected.item.summary.slice(0,400) ||
      c.source!==news.source || c.publishedAt!==news.publishedAt) refuse();
    text(c.informationScope);
    const body=fields(c.requestBody,['model','max_completion_tokens','messages']);
    text(body.model);
    if(typeof body.max_completion_tokens!=='number' || !Number.isSafeInteger(body.max_completion_tokens) || body.max_completion_tokens<=0) refuse();
    if(!Array.isArray(body.messages) || body.messages.length!==2) refuse();
    const system=fields(body.messages[0],['role','content']),user=fields(body.messages[1],['role','content']);
    if(system.role!=='system' || user.role!=='user') refuse();
    text(system.content); text(user.content);
    // The user message is a bounded JSON news object, not arbitrary HTTP or metadata.
    const supplied=fields(snapshot(JSON.parse(user.content)),['title','summary','source','publishedAt','informationScope']);
    for(const key of ['title','summary','source','publishedAt','informationScope']) if(supplied[key]!==c[key]) refuse();
    // Positional encoding fixes field order, independent of input property insertion order.
    const rawHash=await sha(['raw-news-v1',news.id,a.sourceUrl,a.snapshotId,a.sourceObservedAt,a.capturedAt,
      rawFields.map(key=>Object.hasOwn(news,key)?[key,'present',news[key]]:[key,'missing'])]);
    optionalHash(a,'sha256',rawHash);
    if(b.rawSha256!==rawHash) refuse();
    const selectedHash=await sha(['selected-news-v1',news.id,selected.basis,selected.item.title,selected.item.summary]);
    optionalHash(b,'sha256',selectedHash);
    if(c.selectedSha256!==selectedHash) refuse();
    // Retain exact caller-provided message strings; do not reconstruct their JSON whitespace.
    const bodyHash=await sha(['provider-request-body-v1',body.model,body.max_completion_tokens,
      [['system',system.content],['user',user.content]]]);
    optionalHash(c,'requestBodySha256',bodyHash);
    const providerHash=await sha(['provider-input-v1',news.id,selectedHash,c.transformation,
      c.title,c.summary,c.source,c.publishedAt,c.informationScope,bodyHash]);
    optionalHash(c,'sha256',providerHash);
    let link:AnalysisConsistencyLink|undefined;
    if(Object.hasOwn(root,'analysisLink')) {
      const l=fields(root.analysisLink,['callId','model','schemaVersion','startedAt','completedAt','providerSha256','result']);
      text(l.callId);text(l.model);text(l.schemaVersion);date(l.startedAt);date(l.completedAt);
      if(l.model!==body.model || l.providerSha256!==providerHash || Date.parse(l.startedAt)>Date.parse(l.completedAt) ||
        Date.parse(l.startedAt)<Date.parse(a.capturedAt)) refuse();
      const result=fields(l.result,['algorithm','sha256','stage']);
      digest(result.sha256);
      if(result.algorithm!=='SHA-256' || (result.stage!=='provider-constrained' && result.stage!=='service-constrained')) refuse();
      link={callId:l.callId,model:l.model,schemaVersion:l.schemaVersion,startedAt:l.startedAt,completedAt:l.completedAt,
        providerSha256:providerHash,result:{algorithm:'SHA-256',sha256:result.sha256,stage:result.stage}};
    }
    return {status:'consistent',envelope:{format:'analysis-provenance-j1-v1',assurance:'caller-data-consistency-only',
      raw:{format:'raw-news-v1',algorithm:'SHA-256',sha256:rawHash,newsId:news.id,snapshotId:a.snapshotId,
        sourceUrl:a.sourceUrl,sourceObservedAt,capturedAt:a.capturedAt,news},
      selected:{format:'selected-news-v1',algorithm:'SHA-256',sha256:selectedHash,rawSha256:rawHash,newsId:news.id,
        title:selected.item.title,excerpt:selected.item.summary,inputBasis:selected.basis},
      provider:{format:'provider-input-v1',algorithm:'SHA-256',sha256:providerHash,selectedSha256:selectedHash,
        requestBodySha256:bodyHash,newsId:news.id,title:selected.item.title.slice(0,500),summary:selected.item.summary.slice(0,400),
        source:news.source,publishedAt:news.publishedAt,informationScope:c.informationScope,transformation:'utf16-prefix-500-400-v1',
        differences:{titleTruncated:c.title!==selected.item.title,excerptTruncated:c.summary!==selected.item.summary}},
      ...(link?{analysisLink:link}:{})}};
  } catch {
    return {status:'unavailable',reason:'invalid_or_inconsistent_data'};
  }
}
