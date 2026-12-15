import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../../app/api/news/[id]/analysis/route';
import { newsItemSnapshots } from './news/newsItemSnapshots';
import { newsAnalysisService, unavailableNewsAnalysis } from './newsAnalysisService';
import type { NewsItem } from '../types';
import { analysisRequestGuard } from './newsAnalysisGuard';
import { isNewsAIResponse } from '../utils/newsAnalysisValidation';

let previousDailyLimit: string | undefined;

beforeEach(()=>{
  previousDailyLimit=process.env.NEWS_AI_DAILY_LIMIT;
  process.env.NEWS_AI_DAILY_LIMIT='1';
});

afterEach(()=>{
  if(previousDailyLimit===undefined)delete process.env.NEWS_AI_DAILY_LIMIT;
  else process.env.NEWS_AI_DAILY_LIMIT=previousDailyLimit;
});

test('paused or unset limit returns 503 before shared guard, news lookup or analysis',async t=>{
  const guard=t.mock.method(analysisRequestGuard,'check',async()=>{throw Error('must not guard');});
  const resolver=t.mock.method(newsItemSnapshots,'find',async()=>{throw Error('must not resolve news');});
  const analysis=t.mock.method(newsAnalysisService,'getOrCreateAnalysis',async()=>{throw Error('must not analyze');});
  const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('must not fetch');});
  for(const limit of [undefined,'0']) {
    if(limit===undefined)delete process.env.NEWS_AI_DAILY_LIMIT;else process.env.NEWS_AI_DAILY_LIMIT=limit;
    const response=await POST(new Request('http://localhost/api/news/rss-paused/analysis',{method:'POST',headers:{'X-News-Analysis-Request':'1'}}),{params:Promise.resolve({id:'rss-paused'})});
    assert.equal(response.status,503);assert.equal(response.headers.get('Cache-Control'),'private, no-store');
    assert.equal(response.headers.get('Retry-After'),null);
    const result=await response.json();assert.equal(isNewsAIResponse(result),true);
    assert.equal(result.newsId,'rss-paused');assert.equal(result.errorCode,'ai_paused');assert.equal(result.retryAt,undefined);
    assert.equal(result.market,null);assert.equal(result.portfolio,null);
  }
  assert.equal(guard.mock.callCount(),0);assert.equal(resolver.mock.callCount(),0);
  assert.equal(analysis.mock.callCount(),0);assert.equal(network.mock.callCount(),0);
});

test('analysis route resolves displayed RSS ID from server snapshot, never trusts client news text',async t=>{
  t.mock.method(analysisRequestGuard,'check',async()=>null);
  const news:NewsItem={id:'rss-route',title:'Server RSS headline',summary:'Verified RSS summary',source:'CNBC',publishedAt:'2026-09-16T00:00:00Z',relatedSymbols:[],origin:'rss'};
  t.mock.method(newsItemSnapshots,'find',async(id:string)=>{assert.equal(id,news.id);return news});
  let calls=0;
  t.mock.method(newsAnalysisService,'getOrCreateAnalysis',async(item:NewsItem)=>{calls++;assert.deepEqual(item,news);return unavailableNewsAnalysis(item.id,'Test result')});
  const response=await POST(new Request('http://localhost/api/news/rss-route/analysis',{method:'POST',headers:{'X-News-Analysis-Request':'1'}}),{params:Promise.resolve({id:news.id})});
  const result=await response.json();assert.equal(result.newsId,news.id);assert.equal(result.unavailableReason,'Test result');assert.equal(calls,1);
});
test('invalid route ID fails without fetching or calling analysis provider',async t=>{
  t.mock.method(analysisRequestGuard,'check',async()=>null);
  t.mock.method(newsItemSnapshots,'find',async()=>{throw Error('must not lookup')});
  t.mock.method(newsAnalysisService,'getOrCreateAnalysis',async()=>{throw Error('must not analyze')});
  const response=await POST(new Request('http://localhost',{method:'POST',headers:{'X-News-Analysis-Request':'1'}}),{params:Promise.resolve({id:'invalid'})});
  assert.equal((await response.json()).unavailableReason,'找不到可供分析的新聞內容');
});

test('analysis route rejects client bodies, foreign origin and missing app header before any provider call',async t=>{
  t.mock.method(newsAnalysisService,'getOrCreateAnalysis',async()=>{throw Error('must not call')});
  const context={params:Promise.resolve({id:'rss-route'})};
  assert.equal((await POST(new Request('http://localhost',{method:'POST',body:'forged',headers:{'X-News-Analysis-Request':'1'}}),context)).status,413);
  assert.equal((await POST(new Request('http://localhost',{method:'POST'}),context)).status,403);
  assert.equal((await POST(new Request('http://localhost',{method:'POST',headers:{'X-News-Analysis-Request':'1',Origin:'https://foreign.invalid'}}),context)).status,403);
});
test('analysis route returns bounded retry information on rate limit and storage failure',async t=>{
  for(const status of [429,503]) {
    t.mock.method(analysisRequestGuard,'check',async()=>({status,message:'Safe error',retryAfter:30}));
    const response=await POST(new Request('http://localhost',{method:'POST',headers:{'X-News-Analysis-Request':'1'}}),{params:Promise.resolve({id:'rss-route'})});
    assert.equal(response.status,status);assert.equal(response.headers.get('Retry-After'),'30');assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  }
});
