import { yuanta0050 } from '../data/yuanta0050';
import { holdingFraction } from '../services/etfHoldingsRepository';
import type { Holding } from '../types';
import type { MarketImpactAnalysis } from '../types/newsAnalysis';

// News panels have no full portfolio valuation or issuer graph. Match the
// disclosed rows only, keeping stale rows visible with their trade date.
export function computeNews0050Impact(market: MarketImpactAnalysis, holdings: Holding[], now: number) {
  const shares = holdings.reduce((sum, h) => h.symbol === '0050' ? sum + h.shares : sum, 0);
  if (shares <= 0) return null;
  const symbols = new Set([...market.explicitlyMentionedSymbols, ...market.inferredSymbols]);
  for (const impact of market.securityImpacts ?? []) {
    if (impact.confidence !== 'low') symbols.add(impact.symbol);
  }
  const matches = yuanta0050.holdings.flatMap(row => {
    const fraction = holdingFraction(row);
    return row.ticker && symbols.has(row.ticker) && fraction !== null
      ? [{ticker:row.ticker, name:row.name, fraction}] : [];
  });
  if (!matches.length) return null;
  const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Taipei'}).format(now);
  const stale = Date.parse(today) - Date.parse(yuanta0050.asOfDate) > 45 * 86400000;
  return {shares, matches, stale, asOfDate:yuanta0050.asOfDate};
}

export type News0050Impact = ReturnType<typeof computeNews0050Impact>;
