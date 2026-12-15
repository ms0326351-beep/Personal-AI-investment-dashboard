import type { NewsItem } from '../types';
import type { MarketImpactAnalysis } from '../types/newsAnalysis';
import type { NewsContentVersion, NewsExposureEvent, NewsRelationCandidate, NewsRelationReference, NewsRelationValidationScope } from '../types/newsExposure';
import { selectNewsAnalysisInput, type NewsInputBasis } from './newsAnalysisInput';
import { validateNewsExposureEvent, validateNewsRelationCandidates } from './newsExposureValidation';

type CandidateKind = 'person' | 'security' | 'inferred_security' | 'company' | 'industry' | 'technology';
export interface LocatedNewsCandidate {
  id: string;
  kind: CandidateKind;
  /** Exact key from the corresponding AI list, not a newly resolved identity. */
  candidateKey: string;
  target: NewsRelationReference;
  contentVersion: NewsContentVersion;
  evidenceIds: string[];
  counterEvidenceIds: string[];
  reasoning: string;
  limitations: string[];
}
export interface CandidateAdapterInput {
  originalNews: NewsItem;
  observedAt: string;
  selected: { title: string; excerpt: string; inputBasis: NewsInputBasis; contentVersion: NewsContentVersion };
  ai: {
    contentVersion: NewsContentVersion;
    market: Pick<MarketImpactAnalysis, 'relatedPersonIds' | 'explicitlyMentionedSymbols' | 'inferredSymbols' | 'relatedTopics'>;
    candidates: LocatedNewsCandidate[];
  };
  /** Supplied entity mappings and source observations; never inferred from aliases. */
  scope: NewsRelationValidationScope;
}
export type CandidateAdapterResult =
  | { status: 'ready'; event: NewsExposureEvent; scope: NewsRelationValidationScope; omitted: { candidateId: string; reason: 'missing_evidence' | 'locator_mismatch' }[] }
  | { status: 'unavailable'; reason: 'invalid_input_or_evidence' };

/** Only ordinary caller-supplied data; no IO, current clock, model calls or identity resolution.
 * A supplied generation version is a caller assertion, not proof of when a model ran.
 */
export async function buildNewsRelationCandidates(input: CandidateAdapterInput): Promise<CandidateAdapterResult> {
  try {
    function refuse():never {throw new Error('Invalid candidate adapter input');}
    // Inspect descriptors before cloning: cloning must not invoke input getters.
    const active=new Set<object>();
    const inspect=(v:unknown):void=>{
      if(v===null || typeof v==='string' || typeof v==='boolean' || (typeof v==='number' && Number.isFinite(v))) return;
      if(!v || typeof v!=='object' || active.has(v)) refuse();
      const object=v as object;
      const proto=Object.getPrototypeOf(object);
      if(Array.isArray(v)) {
        if(proto!==Array.prototype) refuse();
        for(let i=0;i<v.length;i++) if(!Object.hasOwn(v,i)) refuse();
      } else if(proto!==Object.prototype && proto!==null) refuse();
      active.add(object);
      for(const key of Reflect.ownKeys(object)) {
        if(Array.isArray(v) && key==='length') continue;
        const d=Object.getOwnPropertyDescriptor(object,key);
        if(typeof key!=='string' || !d || !d.enumerable || !('value' in d)) refuse();
        if(key==='review' || key==='verificationStatus') refuse();
        inspect(d.value);
      }
      active.delete(object);
    };
    inspect(input);
    const snapshot=structuredClone(input); // Entire input captured before the first await.
    const {originalNews,selected,ai}=snapshot;
    const scope=snapshot.scope;
    // Validate the actual objects returned as NewsItem, not just fields used by selection.
    function validateNewsItem(value:unknown):asserts value is NewsItem {
      if(!value || typeof value!=='object' || Array.isArray(value)) refuse();
      const ownValue=(key:string):unknown=>{
        const d=Object.getOwnPropertyDescriptor(value,key);
        if(!d || !d.enumerable || !('value' in d)) refuse();
        return d.value;
      };
      const stringArray=(values:unknown):void=>{
        if(!Array.isArray(values)) refuse();
        for(let i=0;i<values.length;i++) {
          const d=Object.getOwnPropertyDescriptor(values,String(i));
          if(!d || !d.enumerable || !('value' in d) || typeof d.value!=='string') refuse();
        }
      };
      for(const key of ['id','title','summary','source','publishedAt']) if(typeof ownValue(key)!=='string') refuse();
      stringArray(ownValue('relatedSymbols'));
      for(const key of ['url','fallbackReason','rssContent','contentSnippet','articleText']) {
        if(Object.hasOwn(value,key) && typeof ownValue(key)!=='string') refuse();
      }
      if(Object.hasOwn(value,'relatedPersonIds')) stringArray(ownValue('relatedPersonIds'));
      if(Object.hasOwn(value,'origin')) {
        const origin=ownValue('origin');
        if(origin!=='rss' && origin!=='mock') refuse();
      }
    }
    validateNewsItem(originalNews);
    if(!Array.isArray(scope.news)) refuse();
    for(const item of scope.news) validateNewsItem(item);
    const unique=(values:string[])=>{
      if(!Array.isArray(values) || values.some(v=>typeof v!=='string' || !v.trim()) || new Set(values).size!==values.length) refuse();
    };
    const sameVersion=(v:NewsContentVersion)=>{
      if(!v || v.newsId!==originalNews.id || v.format!=='selected-news-v1' || v.sha256!==selected.contentVersion.sha256) refuse();
    };
    const actual=selectNewsAnalysisInput(originalNews);
    if(!actual || actual.basis!==selected.inputBasis || actual.item.title!==selected.title || actual.item.summary!==selected.excerpt) refuse();
    sameVersion(selected.contentVersion);
    sameVersion(ai.contentVersion); // Missing legacy generation evidence is never filled in.
    if(!/^[a-f0-9]{64}$/.test(selected.contentVersion.sha256)) refuse();
    unique(ai.candidates.map(c=>c.id));
    unique(scope.evidence.map(e=>e.id));
    unique(scope.sources.map(s=>s.id));
    for(const key of ['relatedPersonIds','explicitlyMentionedSymbols','inferredSymbols','relatedTopics'] as const) unique(ai.market[key]);
    const evidence=new Map(scope.evidence.map(e=>[e.id,e]));
    const sourceIds=new Set(scope.sources.map(s=>s.id));
    const sources=new Map(scope.sources.map(s=>[s.id,s]));
    for(const item of scope.evidence) {
      sameVersion(item.contentVersion);
      if(item.inputBasis!==selected.inputBasis || !sources.has(item.sourceId) ||
        typeof originalNews.url!=='string' || sources.get(item.sourceId)?.url!==originalNews.url) refuse();
    }
    const omissions:Extract<CandidateAdapterResult,{status:'ready'}>['omitted']=[];
    const relations:NewsRelationCandidate[]=[];
    const usedEvidence=new Set<string>();
    for(const candidate of ai.candidates) {
      sameVersion(candidate.contentVersion);
      unique(candidate.evidenceIds);
      unique(candidate.counterEvidenceIds);
      if(candidate.counterEvidenceIds.length) refuse(); // Conflict handling is not enabled.
      const list=candidate.kind==='person'?ai.market.relatedPersonIds:
        candidate.kind==='security'?ai.market.explicitlyMentionedSymbols:
        candidate.kind==='inferred_security'?ai.market.inferredSymbols:ai.market.relatedTopics;
      if(!['person','security','inferred_security','company','industry','technology'].includes(candidate.kind) || !list.includes(candidate.candidateKey)) refuse();
      if(candidate.kind==='person' ? candidate.target.namespace!=='mention' : candidate.target.namespace!=='foundation') refuse();
      const targetIds=candidate.kind==='person'?scope.mentionIds:scope.foundationEntityIds;
      if(!targetIds.includes(candidate.target.id)) refuse();
      if(!candidate.evidenceIds.length) {
        omissions.push({candidateId:candidate.id,reason:'missing_evidence'}); continue;
      }
      let located=true;
      for(const id of candidate.evidenceIds) {
        const item=evidence.get(id);
        if(!item || !sourceIds.has(item.sourceId)) refuse();
        sameVersion(item.contentVersion);
        if(item.inputBasis!==selected.inputBasis) refuse();
        const {field,start,end}=item.locator;
        if(!['title','excerpt'].includes(field)) refuse();
        const content=field==='title'?selected.title:selected.excerpt;
        if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start || end>content.length ||
          typeof item.excerpt!=='string' || !item.excerpt.trim() || content.slice(start,end)!==item.excerpt) located=false;
      }
      if(!located) {omissions.push({candidateId:candidate.id,reason:'locator_mismatch'});continue;}
      const inferred=['inferred_security','industry','technology'].includes(candidate.kind);
      const relationType=candidate.kind==='person'?'person_mention':candidate.kind==='security'?'security_mention':
        candidate.kind==='inferred_security'?'inferred_security':candidate.kind==='company'?'news_mention':
        candidate.kind==='industry'?'demand_driver':'technology_dependency';
      relations.push({id:candidate.id,newsId:originalNews.id,source:{namespace:'news',id:originalNews.id},target:candidate.target,
        relationType,nature:inferred?'indirect':'direct',basis:inferred?'inferred':'reported',evidenceIds:candidate.evidenceIds,
        counterEvidenceIds:[],reasoning:candidate.reasoning,limitations:candidate.limitations,verificationStatus:'unreviewed'});
      for(const id of candidate.evidenceIds) usedEvidence.add(id);
    }
    // Reject dangling scope references even when their candidate would be omitted.
    for(const item of scope.evidence) if(!sourceIds.has(item.sourceId)) refuse();
    const bytes=new TextEncoder().encode(JSON.stringify(['selected-news-v1',originalNews.id,selected.inputBasis,selected.title,selected.excerpt]));
    const hash=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!==selected.contentVersion.sha256) refuse();
    const event:NewsExposureEvent={news:originalNews,observedAt:snapshot.observedAt,anchors:[],relations};
    validateNewsExposureEvent(event);
    // Only evidence actually used by emitted relations is returned; never invent evidence.
    const outputScope:NewsRelationValidationScope={...scope,evidence:scope.evidence.filter(e=>usedEvidence.has(e.id))};
    await validateNewsRelationCandidates(event,outputScope);
    return {status:'ready',event,scope:outputScope,omitted:omissions};
  } catch {
    return {status:'unavailable',reason:'invalid_input_or_evidence'};
  }
}
