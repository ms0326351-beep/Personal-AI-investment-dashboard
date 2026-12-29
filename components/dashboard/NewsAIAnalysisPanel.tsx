'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { computeNews0050Impact, type News0050Impact } from '@/lib/calculations/news0050Impact';
import { computeNewsPortfolioImpact } from '@/lib/calculations/newsRelevance';
import { securities } from '@/lib/mock/data';
import { createPersonalInvestmentRepository, type PersonalStorage } from '@/lib/services/personalInvestmentRepository';
import Link from 'next/link';
import type { NewsAIAnalysis } from '@/lib/types/newsAnalysis';
import { peopleRegistry } from '@/lib/data/peopleRegistry';
import { isNewsAIResponse } from '@/lib/utils/newsAnalysisValidation';
import { OUTPUT_GUARD_MESSAGE, type QuoteSource } from '@/lib/utils/deepNewsAnalysis';
import { newsInputNotice } from '@/lib/utils/newsAnalysisInput';
import { AnalysisLimitations, DeepEventSummary, DeepImpactChain, DeepScenarios, InvestmentSummary, PortfolioOverview, WatchFactors } from './DeepNewsAnalysis';

// Share only pending requests (e.g. the same news in the top and full lists).
// Each panel retains its own result; a new request recomputes current holdings.
const pending=new Map<string,Promise<NewsAIAnalysis>>();
export async function requestAnalysis(newsId:string,retry=false,source?:QuoteSource):Promise<NewsAIAnalysis> {
  const existing=pending.get(newsId); if(existing) {
    const shared=await existing;
    if(!isNewsAIResponse(shared,source)) throw new Error('Invalid analysis response');
    return shared;
  }
  const request=(async():Promise<NewsAIAnalysis>=>{
    const response=await fetch(`/api/news/${encodeURIComponent(newsId)}/analysis`,{method:'POST',headers:{'X-News-Analysis-Request':'1',...(retry?{'X-News-Analysis-Retry':'1'}:{})},signal:AbortSignal.timeout(45000)});
    if(!response.ok) {
      if(response.status===503) {
        try {
          const paused:unknown=await response.json();
          if(isNewsAIResponse(paused) && paused.newsId===newsId && paused.status==='unavailable' && paused.errorCode==='ai_paused') return paused;
        } catch { /* Preserve the generic 503 fallback. */ }
      }
      if(![403,413,429,503].includes(response.status)) throw new Error('Analysis request failed');
      const retryAfter=Number(response.headers.get('Retry-After'));
      return {newsId,status:'unavailable',schemaVersion:'v2',modelVersion:'server-managed',market:null,portfolio:null,disclaimer:'AI 分析，非投資建議',analyzedAt:new Date().toISOString(),
        unavailableReason:response.status===429?'分析請求過於頻繁，請稍後重試':response.status===503?'分析協調服務暫時無法使用，原始新聞仍可閱讀':'分析請求未通過驗證，請重新整理頁面',
        ...(response.status===429?{errorCode:'rate_limit' as const}:{}),
        ...(Number.isFinite(retryAfter)&&retryAfter>0&&retryAfter<=120?{retryAt:new Date(Date.now()+retryAfter*1000).toISOString()}:{}),};
    }
    const result:unknown=await response.json();
    if(!isNewsAIResponse(result,source) || result.newsId!==newsId) throw new Error('Invalid analysis response');
    return result;
  })();
  pending.set(newsId,request);
  try {return await request} finally {pending.delete(newsId)}
}
type PanelAnalysis = {result:NewsAIAnalysis|null; personalStatus?:'empty'|'error'; indirect0050?:News0050Impact};

// Only the public analysis is shared. Read the browser snapshot after the request completes.
export async function requestPersonalAnalysis(newsId:string,retry=false,storage:()=>PersonalStorage=()=>window.localStorage,source?:QuoteSource):Promise<PanelAnalysis> {
  const result=await requestAnalysis(newsId,retry,source);
  if(result.status!=='ok' || !result.market) return {result};
  const repo=createPersonalInvestmentRepository(storage,securities.map(s=>s.symbol));
  if(!repo.load().ok) return {result:{...result,portfolio:null},personalStatus:'error'};
  const {holdings,watchlist}=repo.getState().snapshot;
  const indirect0050=computeNews0050Impact(result.market,holdings,Date.now());
  const portfolio=computeNewsPortfolioImpact(result.market,holdings,watchlist,indirect0050);
  return {result:{...result,portfolio},indirect0050,personalStatus:holdings.length || watchlist.length ? undefined : 'empty'};
}

function SymbolTags({symbols,inferred=false}:{symbols:string[];inferred?:boolean}) {
  return <div className={`news-ai-tags ${inferred?'news-ai-inferred':''}`}>{symbols.map(s=><Link key={s} href={`/stock/${encodeURIComponent(s)}`}>{inferred?'AI 推論：':''}{s}</Link>)}</div>;
}
export function NewsAIAnalysisPanel({newsId,price0050,source}:{newsId:string;source?:QuoteSource;price0050?:number}) {
  const started=useRef(false);
  const busy=useRef(false);
  const [loading,setLoading]=useState(false);
  const [analysis,setAnalysis]=useState<PanelAnalysis>({result:null});
  const [failed,setFailed]=useState(false);
  async function loadAnalysis(retry=false) {
    // Guard immediately, before React renders the disabled retry button.
    if(busy.current) return;
    busy.current=true; started.current=true; setLoading(true); setFailed(false);
    try {setAnalysis(await requestPersonalAnalysis(newsId,retry,undefined,source))} catch {setFailed(true)} finally {busy.current=false; setLoading(false)}
  }
  return <details className="news-ai-panel" onToggle={event=>{
    if(event.target===event.currentTarget && event.currentTarget.open) {
      if(!started.current) void loadAnalysis();
    }
  }}>
    <summary>AI 影響分析 ▾</summary>
    <NewsAIAnalysisContent {...analysis} price0050={price0050} loading={loading} failed={failed} onRetry={()=>void loadAnalysis(true)}/>
  </details>;
}

export function NewsAIAnalysisContent({result,personalStatus,indirect0050,price0050,loading=false,failed=false,onRetry,intelligence}:PanelAnalysis & {price0050?:number;loading?:boolean;failed?:boolean;onRetry?:()=>void;intelligence?:ReactNode}) {
  const paused=result?.status==='unavailable' && result.errorCode==='ai_paused';
  const guarded=result?.status==='unavailable' && result.errorCode==='output_guard';
  const retryable=!paused && !guarded;
  const [clock,setClock]=useState(()=>Date.now());
  const retryAt=!retryable?NaN:Date.parse(result?.retryAt ?? '');
  const remaining=Number.isFinite(retryAt)?Math.max(0,Math.ceil((retryAt-clock)/1000)):0;
  useEffect(()=>{
    if(!Number.isFinite(retryAt)) return;
    setClock(Date.now());
    const timer=setInterval(()=>setClock(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[retryAt]);
  const market=result?.status==='ok'?result.market:null;
  const portfolio=result?.status==='ok'?result.portfolio:null;
  return <div className="news-ai-content" aria-live="polite" aria-busy={loading}>
      <p className="news-ai-notice">AI 分析，非投資建議</p>
      {loading && <p role="status">分析中…</p>}
      {guarded && <p role="status">{OUTPUT_GUARD_MESSAGE}</p>}
      {paused && <p role="status">AI 分析目前暫停；原始新聞仍可正常閱讀。</p>}
      {retryable && (failed || result?.status==='unavailable') && <p role="status">暫時無法分析：{failed?'連線失敗或等待逾時，請稍後按「重試」。原始新聞仍可閱讀。':result?.unavailableReason}</p>}
      {retryable && (failed || result?.status==='unavailable') && onRetry && <button type="button" className="text-link" disabled={loading || remaining>0} onClick={onRetry}>重試 AI 分析</button>}
      {retryable && result?.status==='unavailable' && <p className="news-ai-notice">{remaining>0?`請於 ${remaining} 秒後重試。`:'重試會重新嘗試分析；成功結果仍使用快取。'}每日上限仍適用。{result.errorCode && `（${result.errorCode}）`}</p>}
      {market && <>
        <p className="news-ai-notice" role="note">{newsInputNotice(result?.inputBasis)}</p>
        <InvestmentSummary via0050={!!indirect0050} market={market} portfolio={portfolio}/>
        {personalStatus ? <section className="news-ai-card news-ai-portfolio" aria-label="我的投資組合影響">
          <h4>我的投資組合影響</h4>
          <p className="news-ai-secondary">{personalStatus==='empty'
            ? <Link href="/portfolio" prefetch={false}>尚未新增個人持股；請到『我的投資組合』新增後即可看到影響</Link>
            : '無法讀取此瀏覽器的個人持股與觀察清單，暫時無法計算影響。'}</p>
        </section> : <PortfolioOverview indirect0050={indirect0050} price0050={price0050} portfolio={portfolio}/>}
        {intelligence}
        <WatchFactors factors={market.watchFactors} compact/>
        <details className="news-ai-deep-details news-ai-full"><summary>查看完整深度分析</summary>
        <div className="news-ai-full-content">
        <DeepEventSummary market={market}/>
        <section className="news-ai-card" aria-label="一般市場影響">
          <h4>一般市場影響</h4>
          <p className="news-ai-notice">以下關聯依已取得的新聞內容與 AI 分析呈現，缺乏逐項來源證據時均待核對。新聞提及不代表人物發言或已核對的公司公告。</p>
          {!!market.explicitlyMentionedSymbols.length && <div><p>股票直接提及（依標題／摘要，待核對）</p><SymbolTags symbols={market.explicitlyMentionedSymbols}/><p className="news-ai-notice">直接提及不代表股價確定受影響。</p></div>}
          {!!market.inferredSymbols.length && <div><p>AI 推論可能影響（非原文點名）</p><SymbolTags symbols={market.inferredSymbols} inferred/></div>}
          {!!market.relatedPersonIds.length && <div><p>候選人物關聯（待核對）</p><div className="news-ai-tags">{market.relatedPersonIds.map(id=>{
            const person=peopleRegistry.find(p=>p.id===id);
            return person?<Link href={`/people#${id}`} key={id}>{person.name}（候選／待核對）</Link>:null;
          })}</div></div>}
          {!!market.relatedTopics.length && <div><p>相關產業／技術主題（待核對）：{market.relatedTopics.join('、')}</p><p className="news-ai-notice">若相關需求、採用或供應條件成立，才可能形成產業與未來技術影響；主題關聯不代表趨勢已實現。</p></div>}
          <p>影響傳導推論與依據（待核對）：{market.reasoning}</p>
        </section>
        <DeepImpactChain market={market} holdings={portfolio?.holdingImpacts ?? []} indirect0050={indirect0050}/>
        <DeepScenarios market={market}/>
        <WatchFactors factors={market.watchFactors}/>
        <AnalysisLimitations market={market}/>
        </div>
        </details>
        <p className="news-ai-notice">{result?.disclaimer}</p>
      </>}
      {!market && intelligence}
    </div>;
}
