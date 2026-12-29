import { PersonalPortfolio } from '@/components/portfolio/PersonalPortfolio';
import { FxStatus } from '@/components/ui/FxStatus';
import { MarketStatus } from '@/components/ui/MarketStatus';
import Link from 'next/link';
import { marketDataService } from '@/lib/services/marketDataService';
import { portfolioRepository } from '@/lib/services/portfolioRepository';
import { calculatePortfolio } from '@/lib/calculations/portfolioMath';
import { money,number,price } from '@/lib/utils/formatters';
import { Card,Change } from '@/components/ui/common';
import { PortfolioExposureSection } from '@/components/dashboard/PortfolioExposureSection';
const sharesFormatter = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 8 });
function formatShares(shares: number): string {
  if (!Number.isFinite(shares)) return '無法顯示';
  if (shares !== 0 && Math.abs(shares) < 0.00000001) {
    return shares > 0 ? '小於 0.00000001（非零）' : '介於 -0.00000001 與 0（非零）';
  }
  const formatted = sharesFormatter.format(shares);
  return Number(formatted.replace(/,/g, '')) === shares ? formatted : `約 ${formatted}`;
}
export default async function Portfolio(){const [s,h,fx]=await Promise.all([marketDataService.getSecurities(),portfolioRepository.getHoldings(),marketDataService.getFx()]);const p=calculatePortfolio(h,s,fx);return <><div className="page-heading"><div><p className="eyebrow">你的資產配置</p><h1>我的投資組合</h1><p className="muted">個人資料只保存在此瀏覽器；下方另保留獨立的 Demo / Sample 示範區。</p></div></div><PersonalPortfolio securities={s} fx={fx}/><h2>Demo / Sample 示範投組（獨立展示）</h2><p className="muted">示範投組不是你的實際持股；此示範區不提供編輯或雲端儲存。</p><div className="metrics compact"><section className="metric primary"><small>總市值</small><strong>{money(p.value)}</strong></section><section className="metric"><small>總成本</small><strong>{money(p.cost)}</strong></section><section className="metric"><small>未實現報酬率</small><strong><Change value={p.returnRate}/></strong></section></div><Card title="持股明細"><div className="table-scroll"><table><thead><tr>{['標的','持有股數','平均成本','現價','原幣市值','未實現損益','報酬率','配置'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{p.rows.map(r=><tr key={r.id}><td><Link className="text-link" href={`/stock/${r.symbol}`}>{r.symbol}</Link><small className="table-name">{r.security.name}</small></td><td>{formatShares(r.shares)}</td><td>{price(r.avgCost,r.security.currency)}</td><td>{price(r.security.price,r.security.currency)}<MarketStatus data={r.security}/></td><td>{money(r.value,r.security.currency)}</td><td className={r.profit>=0?'up':'down'}>{money(r.profit,r.security.currency)}</td><td><Change value={r.returnRate}/></td><td>{number(r.weightPercent,1)}%</td></tr>)}</tbody></table></div><p className="fx-note">原幣市值：{p.currencies.map(c=>money(c.value,c.currency)).join(' ／ ')}<br/>{p.rows.some(r=>r.security.source!=="yahoo")?"含模擬備援行情；":"Yahoo 行情；"}<FxStatus data={fx}/>；配置以換算台幣後的市值計算。</p></Card><PortfolioExposureSection holdings={h} securities={s} fx={fx}/></>}
