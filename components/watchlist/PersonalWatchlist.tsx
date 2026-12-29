'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import type { Security } from '@/lib/types';
import { MarketStatus } from '@/components/ui/MarketStatus';
import { price } from '@/lib/utils/formatters';
import { PersonalInvestmentProvider, usePersonalInvestment } from '../portfolio/PersonalInvestmentProvider';
import { PersonalInvestmentNotice } from '../portfolio/PersonalInvestmentNotice';

function WatchlistEditor({ securities }: { securities: Security[] }) {
  const { state, run } = usePersonalInvestment();
  const [symbol, setSymbol] = useState('');
  const ready = state.status === 'ready';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = run(repo => repo.addWatchSymbol(symbol));
    if (result.ok) setSymbol('');
  }
  return <section className="card" aria-label="個人觀察清單" style={{ marginBottom: 24, minWidth: 0 }}>
    <h2>我的本機觀察清單</h2>
    <PersonalInvestmentNotice />
    <form onSubmit={submit}>
      <fieldset disabled={!ready} style={{ border: 0, padding: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 12 }}>
        <legend className="muted">新增目前支援的標的</legend>
        <label style={{ display: 'grid', gap: 6, minWidth: 0, maxWidth: '100%' }}>標的
          <select required value={symbol} onChange={event => setSymbol(event.target.value)} style={{ maxWidth: '100%' }}>
            <option value="">請選擇</option>
            {securities.filter(s => s.symbol !== '^TWII').map(s => <option key={s.symbol} value={s.symbol}>{s.symbol} · {s.name}</option>)}
          </select>
        </label>
        <button type="submit">加入個人觀察清單</button>
      </fieldset>
    </form>
    {ready && state.snapshot.watchlist.length === 0 && <p>尚未加入個人觀察標的；下方示範清單不會自動匯入。</p>}
    <ul style={{ listStyle: 'none', padding: 0 }}>
      {state.snapshot.watchlist.map(symbol => {
        const security = securities.find(s => s.symbol === symbol);
        return <li key={symbol} style={{ padding: '12px 0', borderBottom: '1px solid var(--line)', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
          <div style={{ flex: '1 1 180px', minWidth: 0 }}>
            <Link className="text-link" prefetch={false} href={'/stock/' + encodeURIComponent(symbol)}>{symbol} · {security?.name ?? '標的暫不可用'}</Link>
            {security && Number.isFinite(security.price) ? <><p>{price(security.price, security.currency)}</p><MarketStatus data={security} /></> : <p>報價暫不可用；個人清單仍保留。</p>}
          </div>
          <button type="button" disabled={!ready} aria-label={'移除個人觀察標的 ' + symbol} onClick={() => {
            if (window.confirm('確定從個人觀察清單移除 ' + symbol + '？')) run(repo => repo.removeWatchSymbol(symbol));
          }}>移除</button>
        </li>;
      })}
    </ul>
  </section>;
}
export function PersonalWatchlist({ securities }: { securities: Security[] }) {
  return <PersonalInvestmentProvider securities={securities}><WatchlistEditor securities={securities} /></PersonalInvestmentProvider>;
}
