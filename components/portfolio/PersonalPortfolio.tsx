'use client';

import { useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import type { Holding, Security } from '@/lib/types';
import type { FxSnapshot } from '@/lib/types/fx';
import { calculatePortfolio } from '@/lib/calculations/portfolioMath';
import { money, number, price } from '@/lib/utils/formatters';
import { MarketStatus } from '@/components/ui/MarketStatus';
import { FxStatus } from '@/components/ui/FxStatus';
import { PersonalInvestmentProvider, usePersonalInvestment } from './PersonalInvestmentProvider';
import { PersonalInvestmentNotice } from './PersonalInvestmentNotice';
import { securities as supportedSecurityCatalog } from '@/lib/mock/data';

const sharesFormatter = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 8 });
function formatShares(shares: number): string {
  if (!Number.isFinite(shares)) return '無法顯示';
  if (shares !== 0 && Math.abs(shares) < 0.00000001) {
    return shares > 0 ? '小於 0.00000001（非零）' : '介於 -0.00000001 與 0（非零）';
  }
  const formatted = sharesFormatter.format(shares);
  return Number(formatted.replace(/,/g, '')) === shares ? formatted : '約 ' + formatted;
}
const blank = () => ({ symbol: '', shares: '', avgCost: '', buyDate: '' });
const labelStyle = { display: 'grid', gap: 6, minWidth: 0 } as const;

function PortfolioEditor({ securities, fx }: { securities: Security[]; fx: FxSnapshot }) {
  const { state, run } = usePersonalInvestment();
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState<{ id: string; revision: number; editEpoch: symbol } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const ready = state.status === 'ready';
  const draftStale = editing !== null && (editing.revision !== state.snapshot.revision || editing.editEpoch !== state.editEpoch);
  const selectedSecurity = securities.find(s => s.symbol === form.symbol);
  const valuation = useMemo(() => {
    if (state.status !== 'ready') return null;
    try {
      if (![fx.TWD, fx.USD].every(n => Number.isFinite(n) && n > 0)) return null;
      if (state.snapshot.holdings.some(h => {
        const s = securities.find(s => s.symbol === h.symbol);
        return !s || !Number.isFinite(s.price) || s.price < 0 || !Number.isFinite(s.change);
      })) return null;
      const p = calculatePortfolio(state.snapshot.holdings, securities, fx);
      const metrics = [p.value, p.cost, p.profit, p.returnRate, p.dayChange, p.dayRate,
        ...p.rows.flatMap(r => [r.value, r.cost, r.profit, r.returnRate, r.twdValue, r.twdCost, r.weightPercent, r.dayChange]),
        ...p.currencies.map(c => c.value)];
      return metrics.every(Number.isFinite) ? p : null;
    } catch { return null; }
  }, [state, securities, fx]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setFormError(null);
    if (draftStale) {
      setFormError('編輯草稿已過期；所有欄位保留，未保存。請先複製草稿，再由持股表明確選擇目前版本編輯。');
      return;
    }
    if (!form.shares.trim() || !form.avgCost.trim()) { setFormError('請完整填寫股數與原幣平均成本。'); return; }
    const input = { symbol: form.symbol, shares: Number(form.shares), avgCost: Number(form.avgCost), buyDate: form.buyDate };
    const result = run(repo => editing ? repo.editHolding(editing.id, input, editing.revision, editing.editEpoch) : repo.addHolding(input));
    if (result.ok) { setForm(blank()); setEditing(null); }
    else setFormError(result.message);
  }
  function edit(h: Holding) {
    const hasDraft = editing !== null || Object.values(form).some(value => value !== '');
    if (hasDraft && !window.confirm('改以這筆目前已保存的持股開始編輯？這會取代表單內容；請先複製需要保留的草稿。')) return;
    setEditing({ id: h.id, revision: state.snapshot.revision, editEpoch: state.editEpoch });
    setForm({ symbol: h.symbol, shares: String(h.shares), avgCost: String(h.avgCost), buyDate: h.buyDate });
    setFormError(null);
  }
  return <section className="card" aria-label="個人本機投資組合" style={{ marginBottom: 24, minWidth: 0 }}>
    <h2>我的本機投資組合</h2>
    <PersonalInvestmentNotice />
    <form onSubmit={submit}>
      <fieldset disabled={!ready} style={{ border: 0, padding: 0, minWidth: 0 }}>
        <legend>{editing ? '編輯個人持股' : '新增個人持股'}</legend>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12, margin: '12px 0' }}>
          <label style={labelStyle}>標的
            <select required value={form.symbol} onChange={e => setForm({ ...form, symbol: e.target.value })} style={{ width: '100%', minWidth: 0 }}>
              <option value="">請選擇</option>
              {securities.map(s => <option key={s.symbol} value={s.symbol}>{s.symbol} · {s.name}</option>)}
            </select>
          </label>
          <label style={labelStyle}>持有股數（可含小數）
            <input required type="number" step="any" min="0" value={form.shares} onChange={e => setForm({ ...form, shares: e.target.value })} style={{ width: '100%' }} />
          </label>
          <label style={labelStyle}>平均成本（{selectedSecurity?.currency ?? '標的原幣'}）
            <input required type="number" step="any" min="0" value={form.avgCost} onChange={e => setForm({ ...form, avgCost: e.target.value })} style={{ width: '100%' }} />
          </label>
          <label style={labelStyle}>買入日期
            <input required type="date" min="1000-01-01" max="9999-12-31" value={form.buyDate} onChange={e => setForm({ ...form, buyDate: e.target.value })} style={{ width: '100%' }} />
          </label>
        </div>
        <button type="submit" disabled={draftStale}>{editing ? '保存持股修改' : '新增並保存持股'}</button>
        {editing && <button type="button" onClick={() => { setEditing(null); setForm(blank()); setFormError(null); }}>取消編輯</button>}
      </fieldset>
      {draftStale && <p role="alert">此草稿所依據的資料已變更，所有欄位仍保留，但禁止直接保存。請先複製草稿，再從持股表按「編輯」檢視目前版本；不會自動套用舊草稿。</p>}
      {formError && <p role="alert">{formError}</p>}
    </form>
    {ready && state.snapshot.holdings.length === 0 && <p>尚無個人持股；下方示範投組不會自動成為個人資料。</p>}
    {ready && valuation && state.snapshot.holdings.length > 0 && <div style={{ margin: '16px 0' }}>
      <p>個人總市值（TWD）：<strong>{money(valuation.value)}</strong> · 總成本：{money(valuation.cost)}</p>
      <p className={valuation.profit >= 0 ? 'up' : 'down'}>未實現損益：{money(valuation.profit)} · 報酬率：{valuation.cost > 0 ? number(valuation.returnRate, 2) + '%' : '不適用（無成本基準）'}</p>
      <p className="fx-note">原幣市值：{valuation.currencies.map(c => money(c.value, c.currency)).join(' ／ ')}<br />
        {valuation.rows.some(r => r.security.source !== 'yahoo') ? '含模擬備援行情；' : 'Yahoo 行情；'}<FxStatus data={fx} />
        ；估值依頁面取得的報價，無背景更新。配置採換算台幣市值。</p>
    </div>}
    {ready && !valuation && state.snapshot.holdings.length > 0 && <p role="status">部分報價、匯率或計算結果不可用；完整個人總值暫不提供，沒有排除持股後宣稱完整估值。所有持股仍保留。</p>}
    {state.snapshot.holdings.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="可橫向捲動的個人持股明細">
      <table><caption>個人持股；與下方示範持股分開</caption>
        <thead><tr>{['標的', '股數', '原幣平均成本', '買入日期', '現價與來源', '原幣市值', '未實現損益', '報酬率', '配置', '操作'].map(t => <th key={t} scope="col">{t}</th>)}</tr></thead>
        <tbody>{state.snapshot.holdings.map(h => {
          const security = securities.find(s => s.symbol === h.symbol);
          const row = valuation?.rows.find(r => r.id === h.id);
          return <tr key={h.id}>
            <td><Link className="text-link" prefetch={false} href={'/stock/' + encodeURIComponent(h.symbol)}>{h.symbol}</Link><small className="table-name">{security?.name ?? '標的暫不可用'}</small></td>
            <td>{formatShares(h.shares)}</td>
            <td>{security ? price(h.avgCost, security.currency) : number(h.avgCost, 2) + '（幣別待確認）'}</td>
            <td>{h.buyDate}</td>
            <td>{security ? <>{Number.isFinite(security.price) ? price(security.price, security.currency) : '報價不可用'}<MarketStatus data={security} /></> : '報價不可用'}</td>
            <td>{row ? money(row.value, row.security.currency) : '不可估值'}</td>
            <td className={row ? (row.profit >= 0 ? 'up' : 'down') : 'muted'}>{row ? money(row.profit, row.security.currency) : '不可估值'}</td>
            <td>{row ? (row.cost > 0 ? number(row.returnRate, 2) + '%' : '不適用（無成本基準）') : '不可估值'}</td>
            <td>{row ? number(row.weightPercent, 1) + '%' : '不可估值'}</td>
            <td><button type="button" disabled={!ready} aria-label={'編輯個人持股 ' + h.symbol} onClick={() => edit(h)}>編輯</button>{' '}
              <button type="button" disabled={!ready} aria-label={'刪除個人持股 ' + h.symbol} onClick={() => {
                if (!window.confirm('確定刪除此筆個人持股 ' + h.symbol + '？')) return;
                const result = run(repo => repo.removeHolding(h.id));
                if (result.ok && editing?.id === h.id) { setEditing(null); setForm(blank()); }
              }}>刪除</button></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    <p className="muted">持有 0050 時，新聞 AI 會在此瀏覽器比對前 10 大成分股，顯示相關的間接影響。下方曝險視角僅分析示範投組。</p>
  </section>;
}
function PortfolioSummary({ securities, fx }: { securities: Security[]; fx: FxSnapshot }) {
  const { state, reload } = usePersonalInvestment();
  const ready = state.status === 'ready';
  // The static catalog provides identity/currency only. Its sample prices are never used here.
  const rows = state.snapshot.holdings.map(holding => {
    const metadata = supportedSecurityCatalog.find(s => s.symbol === holding.symbol);
    const quote = securities.find(s => s.symbol === holding.symbol);
    const cost = holding.shares * holding.avgCost;
    const publicQuote = !!quote && quote.source === 'yahoo' && Number.isFinite(quote.price) && quote.price >= 0
      && Number.isFinite(Date.parse(quote.updatedAt)) && quote.currency === metadata?.currency;
    const value = publicQuote ? holding.shares * quote!.price : null;
    const profit = value === null ? null : value - cost;
    const usable = value !== null && profit !== null && [cost, value, profit].every(Number.isFinite);
    return { holding, metadata, quote, cost, value: usable ? value : null, profit: usable ? profit : null };
  });
  const publicFx = !!fx && fx.source === 'yahoo' && fx.TWD === 1 && Number.isFinite(fx.USD) && fx.USD > 0
    && Number.isFinite(Date.parse(fx.updatedAt ?? ''));
  let total: ReturnType<typeof calculatePortfolio> | null = null;
  if (ready && rows.length > 0 && publicFx && rows.every(row => row.value !== null && row.metadata
    && row.quote && Number.isFinite(row.quote.change))) {
    try {
      const candidate = calculatePortfolio(state.snapshot.holdings, securities, fx);
      const metrics = [candidate.value, candidate.cost, candidate.profit, candidate.returnRate, candidate.dayChange, candidate.dayRate,
        ...candidate.rows.flatMap(row => [row.value, row.cost, row.profit, row.returnRate, row.twdValue, row.twdCost, row.weightPercent, row.dayChange]),
        ...candidate.currencies.map(currency => currency.value)];
      if (metrics.every(Number.isFinite)) total = candidate;
    } catch { /* Incomplete input must not become a partial full-portfolio total. */ }
  }
  return <section className="card" aria-label="我的投組摘要" style={{ marginBottom: 24, minWidth: 0 }}>
    <div className="card-heading"><h2>我的投組摘要</h2><Link className="text-link" prefetch={false} href="/portfolio">管理個人投組 →</Link></div>
    <p className="muted">個人持股來自此瀏覽器，與下方 Demo / Sample 示範投組分開；不會自動匯入示範持股或上傳個人資料。</p>
    <p className="muted">本機資料不自動跨裝置同步，清除網站資料可能遺失；請至投組管理手動匯出備份。此區只讀取，不提供資料修改或匯入。</p>
    {state.status === 'loading' && <p role="status">正在讀取本機個人投組，尚無可確認摘要…</p>}
    {state.status === 'error' && <p role="alert">本機資料無法讀取、已損壞或版本不相容。摘要暫不可用；不重設資料，也不改用示範持股。</p>}
    {state.status === 'conflict' && <p role="alert">另一分頁已變更個人資料。以下如有持股是先前讀取的快照；總值暫不提供，請明確重新讀取。</p>}
    {state.message && <p role="status">{state.message}</p>}
    {state.status !== 'loading' && <button type="button" className="text-link" onClick={reload}>重新讀取本機摘要</button>}
    {ready && rows.length === 0 && <p>尚無個人持股。請前往投組管理新增；示範投組不會成為你的個人資產。</p>}
    {ready && total && <div className="metrics compact" style={{ marginTop: 16 }}>
      <section className="metric primary"><small>個人總市值（TWD）</small><strong>{money(total.value)}</strong></section>
      <section className="metric"><small>個人總成本（TWD）</small><strong>{money(total.cost)}</strong></section>
      <section className="metric"><small>個人未實現損益（TWD）</small><strong className={total.profit >= 0 ? 'up' : 'down'}>{money(total.profit)}</strong>
        <span>報酬率：{total.cost > 0 ? number(total.returnRate, 2) + '%' : '不適用（無成本基準）'}</span></section>
    </div>}
    {ready && rows.length > 0 && !total && <p role="status">公開報價、匯率或計算資料不足，完整個人總值暫不可用。沒有略過持股後加總，也不以示範價格或匯率補值。</p>}
    {ready && rows.length > 0 && <p className="fx-note">報價與匯率沿用本頁公開資料快照，可能延遲，不是即時行情，也沒有新增背景查詢。{publicFx ? <FxStatus data={fx} /> : '公開匯率缺失、無效或目前為示範備援；台幣換算總值不提供。'}
      {publicFx && fx.stale && '；匯率為舊資料，請留意時間。'}</p>}
    {rows.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="個人投組唯讀明細，可橫向捲動">
      <table><caption>{ready ? '個人持股唯讀摘要' : '先前本機快照，狀態尚未確認，不代表目前資料'}</caption>
        <thead><tr>{['標的', '股數', '原幣平均成本', '報價與來源', '原幣市值', '原幣損益', '報酬率'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{rows.map(({ holding, metadata, quote, cost, value, profit }) => <tr key={holding.id}>
          <td><Link className="text-link" prefetch={false} href={'/stock/' + encodeURIComponent(holding.symbol)}>{holding.symbol}</Link><small className="table-name">{metadata?.name ?? '商品資料暫不可用'}</small></td>
          <td>{formatShares(holding.shares)}</td>
          <td>{metadata ? price(holding.avgCost, metadata.currency) : number(holding.avgCost, 2) + '（幣別待確認）'}</td>
          <td>{quote ? <>{ready && value !== null ? price(quote.price, quote.currency) : '公開報價暫不可用／狀態待確認'}<MarketStatus data={quote} /></> : '缺少報價；持股仍保留'}</td>
          <td>{ready && value !== null && metadata ? money(value, metadata.currency) : '不可估值'}</td>
          <td className={ready && profit !== null ? (profit >= 0 ? 'up' : 'down') : 'muted'}>{ready && profit !== null && metadata ? money(profit, metadata.currency) : '不可估值'}</td>
          <td>{ready && profit !== null ? (cost > 0 && Number.isFinite(profit / cost * 100) ? number(profit / cost * 100, 2) + '%' : cost === 0 ? '不適用（無成本基準）' : '不可計算') : '不可估值'}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <p className="muted">新聞 AI 僅在此瀏覽器比對個人持股與觀察清單，並顯示持有 0050 時前 10 大成分股的間接影響。人物、SEC、完整 ETF 透視與進階關係分析尚未連接個人資料。</p>
  </section>;
}
export function PersonalPortfolio({ securities, fx, mode = 'manage' }: { securities: Security[]; fx: FxSnapshot; mode?: 'manage' | 'summary' }) {
  // One existing Provider pattern per rendered instance; no nested summary Provider.
  // Summary validates supported symbols independently of quote coverage, without using catalog prices.
  return <PersonalInvestmentProvider securities={mode === 'summary' ? supportedSecurityCatalog : securities}>
    {mode === 'summary' ? <PortfolioSummary securities={securities} fx={fx} /> : <PortfolioEditor securities={securities} fx={fx} />}
  </PersonalInvestmentProvider>;
}
