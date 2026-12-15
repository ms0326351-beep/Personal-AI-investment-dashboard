'use client';

import { useState } from 'react';
import type { PersonalSnapshot } from '@/lib/services/personalInvestmentRepository';
import { PERSONAL_LIMITS } from '@/lib/services/personalInvestmentRepository';
import { usePersonalInvestment } from './PersonalInvestmentProvider';

export function PersonalInvestmentNotice() {
  const { state, notice, run, reload, preview, exportText } = usePersonalInvestment();
  const [backup, setBackup] = useState('');
  const [incoming, setIncoming] = useState('');
  const [candidate, setCandidate] = useState<{ raw: string; snapshot: PersonalSnapshot } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const ready = state.status === 'ready';
  function exportBackup() {
    try { setBackup(exportText()); setMessage('已產生備份文字；請自行複製並妥善保存。尚未替你建立外部備份檔。'); }
    catch { setMessage('資料未就緒，無法匯出完整備份。'); }
  }
  function inspectImport() {
    setCandidate(null);
    try { setCandidate({ raw: incoming, snapshot: preview(incoming) }); setMessage('備份驗證完成；尚未取代現有資料。'); }
    catch { setMessage('備份無效、超限、包含未知標的或版本不支援；現有資料未改動。'); }
  }
  function confirmImport() {
    if (!candidate || candidate.raw !== incoming) return;
    if (!window.confirm('確定以此備份取代本機的個人持股及觀察清單？建議先匯出目前資料。')) return;
    const result = run(repo => repo.replaceFromImport(candidate.raw));
    if (result.ok) { setCandidate(null); setIncoming(''); }
  }
  return <aside aria-label="本機個人資料與備份" style={{ marginBottom: 20, overflowWrap: 'anywhere' }}>
    <p className="muted">個人資料只保存在此瀏覽器，不自動跨裝置同步，也不會上傳持股。清除網站資料或更換網站網址可能遺失資料，建議定期匯出備份。這不是加密儲存或雲端備份。</p>
    <p className="muted">Dashboard「我的投組摘要」讀取此瀏覽器的個人持股，Demo / Sample 示範區仍獨立展示。新聞 AI、人物、ETF／SEC 與進階關係分析尚未完整連接這份個人資料；不可把示範研究當成個人分析。</p>
    {state.status === 'loading' && <p role="status">正在讀取本機資料，尚未允許保存…</p>}
    {state.message && <p role="alert">{state.message}</p>}
    {notice && <p role={notice.ok ? 'status' : 'alert'}>{notice.message}</p>}
    <p className="muted">保存失敗不是保存成功。跨分頁只偵測已觀察到的變更；localStorage 不提供跨分頁交易鎖。</p>
    <button type="button" className="text-link" onClick={reload}>明確重新載入已保存資料</button>
    <details style={{ marginTop: 12 }}>
      <summary>個人持股與觀察清單備份（文字匯出／匯入）</summary>
      <p>備份同時包含兩份清單；匯入會一起取代。最多各 {PERSONAL_LIMITS.holdings} 筆、UTF-8 {PERSONAL_LIMITS.bytes} bytes。</p>
      <button type="button" disabled={!ready} onClick={exportBackup}>產生備份文字</button>
      {backup && <label style={{ display: 'grid', gap: 6, marginTop: 10 }}>匯出內容（請自行複製保存）
        <textarea readOnly value={backup} rows={6} style={{ width: '100%', minWidth: 0 }} />
      </label>}
      <label style={{ display: 'grid', gap: 6, marginTop: 10 }}>貼上要匯入的備份文字
        <textarea value={incoming} rows={6} disabled={!ready} maxLength={PERSONAL_LIMITS.bytes + 1}
          onChange={event => { setIncoming(event.target.value); setCandidate(null); setMessage(null); }}
          style={{ width: '100%', minWidth: 0 }} />
      </label>
      <button type="button" disabled={!ready || !incoming} onClick={inspectImport}>驗證並預覽，不寫入</button>
      {candidate && <div>
        <p>備份版本 {candidate.snapshot.version}；持股 {candidate.snapshot.holdings.length} 筆、觀察清單 {candidate.snapshot.watchlist.length} 筆。</p>
        <details><summary>查看將取代的完整資料</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{candidate.raw}</pre></details>
        <button type="button" disabled={!ready} onClick={confirmImport}>確認取代兩份個人清單</button>
      </div>}
      {message && <p role="status">{message}</p>}
    </details>
  </aside>;
}
