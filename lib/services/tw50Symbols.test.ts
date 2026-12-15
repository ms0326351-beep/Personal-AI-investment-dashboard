import test from 'node:test';
import assert from 'node:assert/strict';
import { securities } from '../mock/data';
import { symbolAliases } from '../data/symbolAliases';
import { newsSecurityContext } from '../data/newsSecurityContext';
import { matchAliasesInText } from '../utils/textMatch';
import { createPersonalInvestmentRepository } from './personalInvestmentRepository';
import { mockMarketDataService } from './marketDataService';

const companies = [
  ['2454', '聯發科', 'MediaTek'],
  ['2308', '台達電', 'Delta Electronics'],
  ['3711', '日月光投控', 'ASE Technology', 'ASE Holding', '日月光', 'ASE Technology Holding'],
  ['1303', '南亞', 'Nan Ya Plastics'],
  ['2383', '台光電', 'Elite Material'],
  ['2891', '中信金', 'CTBC'],
  ['2881', '富邦金', 'Fubon Financial'],
  ['2303', '聯電', 'UMC'],
] as const;

test('new Taiwan stocks persist in both personal holdings and watchlist', () => {
  const data = new Map<string,string>();
  const storage = {getItem:(key:string)=>data.get(key) ?? null, setItem:(key:string,value:string)=>data.set(key,value)};
  const repo = createPersonalInvestmentRepository(() => storage, securities.map(s => s.symbol));
  assert.ok(repo.load().ok);
  for (const [symbol] of companies) {
    assert.ok(repo.addHolding({symbol, shares:2, avgCost:100, buyDate:'2026-01-01'}).ok, symbol);
    assert.ok(repo.addWatchSymbol(symbol).ok, symbol);
  }
  assert.ok(repo.load().ok);
  const {holdings, watchlist} = repo.getState().snapshot;
  const symbols = companies.map(([symbol]) => symbol);
  assert.deepEqual(holdings.map(h => h.symbol), symbols);
  assert.deepEqual(watchlist, symbols);
});

test('news headlines identify each Taiwan stock by Chinese name, English alias or ticker', () => {
  for (const [symbol, name, ...aliases] of companies) {
    assert.equal(newsSecurityContext[symbol].name, name);
    const chinese = symbol === '1303' ? '南亞塑膠' : name;
    for (const alias of [chinese, ...aliases, symbol]) {
      assert.deepEqual(matchAliasesInText(`${alias}公布季度營收`, symbolAliases), [symbol], alias);
    }
  }
});

test('ambiguous news terms do not match unrelated Taiwan stocks', () => {
  for (const [headline, symbol] of [
    ['東南亞市場需求回溫', '1303'],
    ['南亞科', '1303'],
    ['Delta Air Lines raises guidance', '2308'],
    ['ASE certification exam', '3711'],
  ]) {
    assert.ok(!matchAliasesInText(headline, symbolAliases).includes(symbol), headline);
  }
});

test('Taiwan provider tickers resolve to canonical symbols with labelled mock quotes', async () => {
  for (const [symbol, name] of companies) {
    const quote = await mockMarketDataService.getSecurity(`${symbol}.TW`);
    assert.equal(quote?.symbol, symbol);
    assert.equal(quote?.name, name);
    assert.equal(quote?.source, 'mock');
    assert.equal(quote?.currency, 'TWD');
  }
});
