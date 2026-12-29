import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Holding, NewsItem } from '../types';
import type { CachedNewsAnalysis, MarketImpactAnalysis, NewsAIAnalysis } from '../types/newsAnalysis';
import { peopleRegistry } from '../data/peopleRegistry';
import { symbolAliases } from '../data/symbolAliases';
import { computeNewsPortfolioImpact } from '../calculations/newsRelevance';
import { createNewsAnalysisCache, newsAnalysisCache, buildCacheKey, requiresSharedAnalysisCoordination, AnalysisCoordinationUnavailableError } from './ai/newsAnalysisCache';
import { newsAnalysisProvider, getNewsAIModel, constrainMarketImpact, createNewsAnalysisProviderWithProvenance } from './ai/newsAnalysisProvider';
import { OUTPUT_GUARD_MESSAGE, isDeepMarketImpact } from '../utils/deepNewsAnalysis';
import { classifyAnalysisError } from './ai/newsAnalysisError';
import { selectNewsAnalysisInput, type NewsInputBasis } from '../utils/newsAnalysisInput';
import type { NewsProviderProvenance } from '../utils/newsProviderProvenance';

export const NEWS_ANALYSIS_SCHEMA_VERSION='v2';
export const NEWS_AI_DISCLAIMER='AI 分析，非投資建議；僅描述可能影響與不確定性，非事實斷言。AI 推論可能有誤。';
export const NEWS_AI_UNAVAILABLE='AI 分析暫時無法使用，請稍後再試';
const OK_TTL=14*86400;
const FAILURE_TTL=15*60;
const OUTPUT_GUARD_TTL=24*60*60;
let warnedInvalidDailyLimit=false;
export function getNewsAIDailyLimit() {
  const raw=process.env.NEWS_AI_DAILY_LIMIT?.trim();
  // Research MVP: paid analysis requires an explicit positive daily limit.
  if (!raw) return 0;
  const value=Number(raw);
  if (/^\d+$/.test(raw) && Number.isSafeInteger(value)) return value;
  if (!warnedInvalidDailyLimit) {
    warnedInvalidDailyLimit=true;
    console.warn('[news-ai] Invalid NEWS_AI_DAILY_LIMIT; new analyses disabled. Check server configuration.');
  }
  return 0;
}
export function unavailableNewsAnalysis(newsId:string, reason=NEWS_AI_UNAVAILABLE, modelVersion='server-managed', now=Date.now()): NewsAIAnalysis {
  return {newsId,status:'unavailable',schemaVersion:NEWS_ANALYSIS_SCHEMA_VERSION,modelVersion,market:null,portfolio:null,disclaimer:NEWS_AI_DISCLAIMER,analyzedAt:new Date(now).toISOString(),unavailableReason:reason};
}
export function pausedNewsAnalysis(newsId:string, now=Date.now()):NewsAIAnalysis {
  return {...unavailableNewsAnalysis(newsId,'AI 分析目前暫停；原始新聞仍可正常閱讀。','server-managed',now),errorCode:'ai_paused'};
}
type NewsAnalysisServiceOptions = {
  cache?:typeof newsAnalysisCache;
  provider?:typeof newsAnalysisProvider;
  model?:()=>string;
  dailyLimit?:()=>number;
  now?:()=>number;
  schemaVersion?:string;
  wait?:()=>Promise<void>;
  requireSharedCoordination?:()=>boolean;
};
export type NewsAnalysisResultOrigin = 'provider' | 'cache' | 'lease-wait-cache' | 'provider-failure' | 'not-analyzed' | 'coordination-unavailable';
export interface NewsAnalysisSourceContext {
  originalNews: NewsItem;
  selectedInput: NonNullable<ReturnType<typeof selectNewsAnalysisInput>>;
}
export interface NewsAnalysisServiceWithProvenanceResult {
  /** This is the Service-constrained result, not the preimage of the J2 result hash. */
  analysis: NewsAIAnalysis;
  providerProvenance: NewsProviderProvenance;
  origin: NewsAnalysisResultOrigin;
  /** Initiator context only; never substituted with a waiting caller's news. */
  sourceContext?: NewsAnalysisSourceContext;
}
interface PendingNewsAnalysis {
  cached: CachedNewsAnalysis;
  providerProvenance: NewsProviderProvenance;
  origin: NewsAnalysisResultOrigin;
  sourceContext?: NewsAnalysisSourceContext;
}
type ProvenanceProvider = ReturnType<typeof createNewsAnalysisProviderWithProvenance>;
function missingProvenance():NewsProviderProvenance {return {status:'unavailable',reason:'capture_failed'};}
/** Copy only J2 metadata; malformed optional metadata must never fail analysis. */
function copyProviderProvenance(value:unknown):NewsProviderProvenance {
  try {
    const own=(object:unknown,key:string):unknown=>{
      if(!object || typeof object!=='object' || Array.isArray(object)) throw new Error('Invalid metadata');
      const d=Object.getOwnPropertyDescriptor(object,key);
      if(!d || !d.enumerable || !('value' in d)) throw new Error('Invalid metadata');
      return d.value;
    };
    if(own(value,'status')!=='captured') return missingProvenance();
    const record=own(value,'record');
    if(own(record,'format')!=='news-provider-provenance-j2-v1' || own(record,'assurance')!=='provider-local-execution-chain' ||
      own(record,'algorithm')!=='SHA-256' || own(record,'requestEncoding')!=='utf8-exact-body' ||
      own(record,'resultEncoding')!=='utf8-json-provider-constrained-v1' || own(record,'resultStage')!=='provider-constrained') return missingProvenance();
    const hash=(key:string):string=>{
      const v=own(record,key);
      if(typeof v!=='string' || !/^[a-f0-9]{64}$/.test(v)) throw new Error('Invalid metadata');
      return v;
    };
    return {status:'captured',record:{format:'news-provider-provenance-j2-v1',assurance:'provider-local-execution-chain',
      algorithm:'SHA-256',requestEncoding:'utf8-exact-body',resultEncoding:'utf8-json-provider-constrained-v1',resultStage:'provider-constrained',
      requestBodySha256:hash('requestBodySha256'),resultSha256:hash('resultSha256'),correspondenceSha256:hash('correspondenceSha256')}};
  } catch {return missingProvenance();}
}
function createNewsAnalysisServiceExecution(options:NewsAnalysisServiceOptions,provenanceProvider?:ProvenanceProvider) {
  const cache=options.cache ?? newsAnalysisCache;
  const provider=options.provider ?? newsAnalysisProvider;
  const now=options.now ?? Date.now;
  const schemaVersion=options.schemaVersion ?? NEWS_ANALYSIS_SCHEMA_VERSION;
  const requireSharedCoordination=options.requireSharedCoordination ?? requiresSharedAnalysisCoordination;
  const fallback=createNewsAnalysisCache(()=>{throw new Error('Memory only')},now,()=>{});
  const inFlight=new Map<string,Promise<PendingNewsAnalysis>>();
  const paired=(cached:CachedNewsAnalysis,origin:NewsAnalysisResultOrigin,providerProvenance:NewsProviderProvenance=missingProvenance(),sourceContext?:NewsAnalysisSourceContext):PendingNewsAnalysis=>
    ({cached,origin,providerProvenance,...(sourceContext?{sourceContext}:{})});
  const safe=async<T>(operation:()=>Promise<T>, backup:()=>Promise<T>):Promise<T>=>{try{return await operation()}catch{return backup()}};
  const coordinate=async<T>(operation:()=>Promise<T>, backup:()=>Promise<T>):Promise<T>=>{
    try{return await operation();}catch(error){
      if(requireSharedCoordination() || error instanceof AnalysisCoordinationUnavailableError) throw error;
      return backup();
    }
  };
  const unavailable=(id:string,model:string,reason=NEWS_AI_UNAVAILABLE):CachedNewsAnalysis=>{
    const {portfolio:_,...result}=unavailableNewsAnalysis(id,reason,model,now());
    return {...result,schemaVersion};
  };
  async function read(key:string,item:NewsItem,model:string,retry=false):Promise<CachedNewsAnalysis|null> {
    const cached=await safe(()=>cache.getCachedAnalysis(key),()=>fallback.getCachedAnalysis(key)) ?? await fallback.getCachedAnalysis(key);
    if (!cached || cached.newsId!==item.id || cached.schemaVersion!==schemaVersion || cached.modelVersion!==model) return null;
    if (cached.status==='unavailable' && cached.market===null && typeof cached.unavailableReason==='string') {
      if(cached.errorCode==='output_guard') return {...cached,unavailableReason:OUTPUT_GUARD_MESSAGE,retryAt:undefined};
      const retryAt=Date.parse(cached.retryAt ?? '') || Date.parse(cached.analyzedAt)+30000;
      if(retry && cached.errorCode!=='daily_limit' && cached.unavailableReason!=='今日 AI 分析次數已達上限' && now()>=retryAt) return null;
      return cached;
    }
    if (cached.status==='ok') {
      if(schemaVersion===NEWS_ANALYSIS_SCHEMA_VERSION && !isDeepMarketImpact(cached.market,item)) return null;
      try { return {...cached,market:constrainMarketImpact(cached.market,item,Object.keys(symbolAliases))}; } catch {return null;}
    }
    return null;
  }
  async function save(key:string,value:CachedNewsAnalysis) {
    const ttl=value.status==='ok'?OK_TTL:value.errorCode==='output_guard'?OUTPUT_GUARD_TTL:FAILURE_TTL;
    // Extra memory copy also protects callers using a faulty/injected cache adapter.
    await fallback.setCachedAnalysis(key,value,ttl);
    await safe(()=>cache.setCachedAnalysis(key,value,ttl),async()=>{});
  }
  async function create(item:NewsItem,key:string,model:string,inputBasis:NewsInputBasis,retry:boolean,capture:boolean,sourceContext?:NewsAnalysisSourceContext):Promise<PendingNewsAnalysis> {
    const cached=await read(key,item,model,retry); if(cached) return paired(cached,'cache');
    const token=randomUUID();
    const leaseStarted=now();
    const acquired=await coordinate(()=>cache.acquireLease(key,token),()=>fallback.acquireLease(key,token));
    if(!acquired) {
      // Another function owns this news. Read its result, never issue a second GPT call.
      for(let attempt=0;attempt<20;attempt++) {
        await (options.wait ?? (()=>new Promise<void>(resolve=>setTimeout(resolve,250))))();
        const result=await read(key,item,model,retry); if(result) return paired(result,'lease-wait-cache');
      }
      return paired(unavailable(item.id,model,'此新聞正在分析中，請稍後重新開啟頁面查看'),'not-analyzed');
    }
    let reserved=false,success=false,attempted=false,providerSlot='';
    const day=new Date(now()+8*3600000).toISOString().slice(0,10); // Asia/Taipei calendar day
    try {
      const again=await read(key,item,model,retry); if(again) return paired(again,'cache');
      const limit=(options.dailyLimit ?? getNewsAIDailyLimit)();
      reserved=await coordinate(()=>cache.reserveBudget(day,limit,token),()=>fallback.reserveBudget(day,limit,token));
      if(!reserved) {
        const result={...unavailable(item.id,model,'今日 AI 分析次數已達上限'),errorCode:'daily_limit'}; await save(key,result); return paired(result,'not-analyzed');
      }
      if(requireSharedCoordination() && limit>0) {
        for(let i=0;i<2;i++) {
          const slot=`provider-capacity:${i}`;
          if(await coordinate(()=>cache.acquireLease(slot,token),()=>fallback.acquireLease(slot,token))) {providerSlot=slot;break;}
        }
        if(!providerSlot) return paired({...unavailable(item.id,model,'AI 分析繁忙，請稍後重試'),errorCode:'rate_limit',retryAt:new Date(now()+30000).toISOString()},'not-analyzed');
      }
      // Do not start a 30s provider call near the expiry of a 90s article lease.
      if(requireSharedCoordination() && now()-leaseStarted>45000) return paired(unavailable(item.id,model,'分析協調等待逾時，請稍後重試'),'not-analyzed');
      let result:CachedNewsAnalysis;
      let providerProvenance=missingProvenance();
      let origin:NewsAnalysisResultOrigin='provider-failure';
      try {
        const candidatePersons=peopleRegistry.filter(p=>(item.relatedPersonIds ?? []).includes(p.id)).map(({id,name,title,organization})=>({id,name,title,organization}));
        const tracked=Object.keys(symbolAliases);
        attempted=true;
        // Exactly one Provider branch per actual attempt; never fall back by calling again.
        const providerResult:{analysis:MarketImpactAnalysis;provenance?:NewsProviderProvenance}=capture && provenanceProvider
          ?await provenanceProvider.analyzeNewsWithProvenance(item,candidatePersons,tracked,model)
          :{analysis:await provider.analyzeNews(item,candidatePersons,tracked,model)};
        const market=constrainMarketImpact(providerResult.analysis,item,tracked);
        if(schemaVersion===NEWS_ANALYSIS_SCHEMA_VERSION && !isDeepMarketImpact(market,item)) throw new Error('Incomplete deep analysis');
        success=true;
        result={newsId:item.id,status:'ok',schemaVersion,modelVersion:model,market,disclaimer:NEWS_AI_DISCLAIMER,analyzedAt:new Date(now()).toISOString(),inputBasis};
        origin='provider';
        // Optional metadata failure must not turn a successful analysis into failure.
        if(sourceContext && capture && provenanceProvider) {
          try {providerProvenance=copyProviderProvenance(providerResult.provenance);} catch {providerProvenance=missingProvenance();}
        }
      } catch(error) {
        const failure=classifyAnalysisError(error);
        console.warn('[news-ai] Analysis failed',JSON.stringify({newsId:item.id,code:failure.code,upstreamStatus:failure.httpStatus,fields:failure.fields}));
        result=failure.code==='output_guard'
          ? {...unavailable(item.id,model,OUTPUT_GUARD_MESSAGE),errorCode:failure.code}
          : {...unavailable(item.id,model,failure.userMessage),errorCode:failure.code,retryAt:new Date(now()+failure.retryDelaySeconds*1000).toISOString()};
      }
      await save(key,result);
      return paired(result,origin,providerProvenance,origin==='provider'?sourceContext:undefined);
    } finally {
      // A failed/ambiguous provider response can still be billable. Production
      // caps attempts, not just successfully validated analysis results.
      try {
        if(reserved) await coordinate(()=>cache.finishBudget(day,token,success || attempted && requireSharedCoordination()),()=>fallback.finishBudget(day,token,success));
      } finally {
        try {
          if(providerSlot) await coordinate(()=>cache.releaseLease(providerSlot,token),()=>fallback.releaseLease(providerSlot,token));
        } finally {await coordinate(()=>cache.releaseLease(key,token),()=>fallback.releaseLease(key,token));}
      }
    }
  }
  return {
    async getOrCreateAnalysis(item:NewsItem,holdings:Holding[],watchlist:string[],retry=false,capture=false):Promise<NewsAnalysisServiceWithProvenanceResult> {
      try {
        if((options.dailyLimit ?? getNewsAIDailyLimit)()===0) {
          return {analysis:pausedNewsAnalysis(item.id,now()),providerProvenance:missingProvenance(),origin:'not-analyzed'};
        }
        if(item.origin!=='rss') return {analysis:unavailableNewsAnalysis(item.id,'模擬備援新聞不進行 AI 分析'),providerProvenance:missingProvenance(),origin:'not-analyzed'};
        let originalNews:NewsItem|undefined;
        if(capture && provenanceProvider) {
          try {originalNews=structuredClone(item);item=structuredClone(originalNews);} catch {originalNews=undefined;}
        }
        const input=selectNewsAnalysisInput(item);
        if(!input) return {analysis:unavailableNewsAnalysis(item.id,'找不到可供分析的新聞內容'),providerProvenance:missingProvenance(),origin:'not-analyzed'};
        let sourceContext:NewsAnalysisSourceContext|undefined;
        if(originalNews) {
          try {sourceContext={originalNews,selectedInput:structuredClone(input)};} catch { /* Analysis still proceeds. */ }
        }
        item=input.item;
        const model=(options.model ?? getNewsAIModel)();
        const key=buildCacheKey(item.id,schemaVersion,model);
        let pending=inFlight.get(key);
        if(!pending) {
          // Only the initiator selects the Provider mode and supplies sourceContext.
          pending=create(item,key,model,input.basis,retry,capture,sourceContext).catch(()=>paired(unavailable(item.id,model,'分析快取或協調服務暫時異常，請稍後重試'),'coordination-unavailable'));
          inFlight.set(key,pending);
          void pending.finally(()=>inFlight.delete(key));
        }
        const pair=await pending;
        const result=pair.cached;
        // Copy only initiator metadata for each recipient, preventing callers from
        // mutating the pending pair seen by another inFlight waiter.
        let providerProvenance=missingProvenance();
        let initiatorContext:NewsAnalysisSourceContext|undefined;
        if(capture && pair.origin==='provider') {
          try {
            const metadata=structuredClone({providerProvenance:pair.providerProvenance,sourceContext:pair.sourceContext});
            providerProvenance=metadata.providerProvenance;
            initiatorContext=metadata.sourceContext;
          } catch { /* Missing metadata does not invalidate analysis. */ }
        }
        // Never reuse a cached/pending caller's portfolio. Recompute for each request.
        return {analysis:{...result,portfolio:result.status==='ok' && result.market ? computeNewsPortfolioImpact(result.market,holdings,watchlist) : null},
          providerProvenance,origin:pair.origin,...(initiatorContext?{sourceContext:initiatorContext}:{})};
      } catch { return {analysis:unavailableNewsAnalysis(item.id),providerProvenance:missingProvenance(),origin:'not-analyzed'}; }
    },
  };
}
type NewsAnalysisCoordinationOptions = NewsAnalysisServiceOptions & {provenanceProvider?:ProvenanceProvider};
export interface NewsAnalysisCoordinationScope {
  readonly legacy: {
    getOrCreateAnalysis(item:NewsItem,holdings:Holding[],watchlist:string[],retry?:boolean):Promise<NewsAIAnalysis>;
  };
  readonly withProvenance: {
    getOrCreateAnalysisWithProvenance(item:NewsItem,holdings:Holding[],watchlist:string[],retry?:boolean):Promise<NewsAnalysisServiceWithProvenanceResult>;
  };
}
type ExistingNewsAnalysisScope = {coordinationScope:NewsAnalysisCoordinationScope};
/** Explicit sharing only: one closure owns cache fallback, budgets and inFlight.
 * Separate scopes never merge merely because news IDs or cache keys coincide.
 */
export function createNewsAnalysisCoordinationScope(options:NewsAnalysisCoordinationOptions = {}):NewsAnalysisCoordinationScope {
  const {provenanceProvider,...serviceOptions}=options;
  // A custom legacy Provider without a paired J2 Provider must not silently switch
  // to a real/default Provider when the provenance view is used.
  const captureProvider=provenanceProvider ?? (serviceOptions.provider?undefined:createNewsAnalysisProviderWithProvenance());
  const service=createNewsAnalysisServiceExecution(serviceOptions,captureProvider);
  return Object.freeze({
    legacy:{
      async getOrCreateAnalysis(item:NewsItem,holdings:Holding[],watchlist:string[],retry=false):Promise<NewsAIAnalysis> {
        return (await service.getOrCreateAnalysis(item,holdings,watchlist,retry,false)).analysis;
      },
    },
    withProvenance:{
      async getOrCreateAnalysisWithProvenance(item:NewsItem,holdings:Holding[],watchlist:string[],retry=false):Promise<NewsAnalysisServiceWithProvenanceResult> {
        return service.getOrCreateAnalysis(item,holdings,watchlist,retry,true);
      },
    },
  });
}
function resolveNewsAnalysisScope(options:NewsAnalysisCoordinationOptions|ExistingNewsAnalysisScope):NewsAnalysisCoordinationScope {
  if('coordinationScope' in options) {
    // Configuration belongs to the scope; do not merge in a different cache/Mock.
    if(!Object.hasOwn(options,'coordinationScope') || Object.keys(options).length!==1) throw new Error('Conflicting news analysis scope options');
    return options.coordinationScope;
  }
  return createNewsAnalysisCoordinationScope(options);
}
export function createNewsAnalysisService(options:NewsAnalysisServiceOptions|ExistingNewsAnalysisScope = {}) {
  const scope=resolveNewsAnalysisScope(options);
  return scope.legacy;
}
/** Opt-in, memory-only interface. Pass the same explicit scope to both factories
 * to share requests. Calls with independent options intentionally remain isolated.
 */
export function createNewsAnalysisServiceWithProvenance(options:NewsAnalysisCoordinationOptions|ExistingNewsAnalysisScope = {}) {
  const scope=resolveNewsAnalysisScope(options);
  return scope.withProvenance;
}
const defaultNewsAnalysisScope=createNewsAnalysisCoordinationScope();
export const newsAnalysisService=createNewsAnalysisService({coordinationScope:defaultNewsAnalysisScope});
export const newsAnalysisServiceWithProvenance=createNewsAnalysisServiceWithProvenance({coordinationScope:defaultNewsAnalysisScope});
