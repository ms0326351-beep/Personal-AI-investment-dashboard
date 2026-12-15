import type { Holding } from '../types';
import { normalizeSymbol } from '../utils/marketSymbols';

export const PERSONAL_INVESTMENT_KEY = 'investment-dashboard:personal-investment:v1';
export const PERSONAL_LIMITS = Object.freeze({ bytes: 262144, holdings: 500, watchlist: 500 });
export interface PersonalSnapshot {
  version: 1;
  revision: number;
  holdings: Holding[];
  watchlist: string[];
}
export interface PersonalStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export type PersonalCode = 'OK' | 'NOT_READY' | 'INVALID_DATA' | 'READ_FAILED' | 'WRITE_FAILED' | 'CONFLICT';
export interface PersonalResult { ok: boolean; code: PersonalCode; message: string }
export interface PersonalState {
  status: 'loading' | 'ready' | 'error' | 'conflict';
  snapshot: PersonalSnapshot;
  /** In-memory load identity only; never serialized into a backup or storage. */
  editEpoch: symbol;
  message: string | null;
}
const empty = (): PersonalSnapshot => ({ version: 1, revision: 0, holdings: [], watchlist: [] });
const copy = (s: PersonalSnapshot): PersonalSnapshot => ({
  version: 1, revision: s.revision, holdings: s.holdings.map(h => ({ ...h })), watchlist: [...s.watchlist],
});
function requireData(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function object(value: unknown): asserts value is Record<string, unknown> {
  requireData(value !== null && typeof value === 'object' && !Array.isArray(value), '資料必須是物件。');
}
function keys(value: Record<string, unknown>, expected: string[]) {
  const actual = Object.keys(value);
  requireData(actual.length === expected.length && expected.every(k => Object.hasOwn(value, k)), '欄位集合不相容。');
}
export function validPersonalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
/** Inputs are ordinary data, not hostile getters/Proxy objects. JSON backups are parsed before validation. */
export function createPersonalInvestmentRepository(storage: () => PersonalStorage, supportedSymbols: readonly string[]) {
  const supported = new Set(supportedSymbols.map(normalizeSymbol).filter(Boolean));
  let state: PersonalState = { status: 'loading', snapshot: empty(), editEpoch: Symbol(), message: null };
  let expectedRaw: string | null = null;
  const fail = (code: PersonalCode, message: string): PersonalResult => ({ ok: false, code, message });
  const success = (message: string): PersonalResult => ({ ok: true, code: 'OK', message });
  function symbol(value: unknown): string {
    requireData(typeof value === 'string' && value.length <= 32, '標的代碼無效。');
    const normalized = normalizeSymbol(value);
    requireData(supported.has(normalized), '標的不在目前支援目錄內。');
    return normalized;
  }
  function holding(value: unknown): Holding {
    object(value); keys(value, ['id', 'symbol', 'shares', 'avgCost', 'buyDate']);
    requireData(typeof value.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value.id), '持股識別碼無效。');
    requireData(typeof value.shares === 'number' && Number.isFinite(value.shares) && value.shares > 0, '股數須為有限正數。');
    requireData(typeof value.avgCost === 'number' && Number.isFinite(value.avgCost) && value.avgCost >= 0, '原幣平均成本須為有限非負數。');
    requireData(Number.isFinite(value.shares * value.avgCost), '持股成本超出可計算範圍。');
    requireData(validPersonalDate(value.buyDate), '請提供有效日期。');
    return { id: value.id, symbol: symbol(value.symbol), shares: value.shares, avgCost: value.avgCost, buyDate: value.buyDate };
  }
  function snapshot(value: unknown): PersonalSnapshot {
    object(value); keys(value, ['version', 'revision', 'holdings', 'watchlist']);
    requireData(value.version === 1, '不支援此儲存版本。');
    requireData(typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 0, '修訂版本無效。');
    requireData(Array.isArray(value.holdings) && value.holdings.length <= PERSONAL_LIMITS.holdings, '持股筆數超限或格式無效。');
    requireData(Array.isArray(value.watchlist) && value.watchlist.length <= PERSONAL_LIMITS.watchlist, '觀察清單筆數超限或格式無效。');
    const holdings: Holding[] = [], watchlist: string[] = [], ids = new Set<string>(), symbols = new Set<string>();
    for (const item of value.holdings) {
      const h = holding(item); requireData(!ids.has(h.id), '持股識別碼重複。'); ids.add(h.id); holdings.push(h);
    }
    for (const item of value.watchlist) {
      const s = symbol(item); requireData(!symbols.has(s), '觀察清單標的重複。'); symbols.add(s); watchlist.push(s);
    }
    return { version: 1, revision: value.revision, holdings, watchlist };
  }
  function boundedText(raw: unknown): asserts raw is string {
    requireData(typeof raw === 'string', '備份必須是文字。');
    // UTF-8 byte count is also bounded before parsing; code-unit check avoids encoding an unbounded string.
    requireData(raw.length <= PERSONAL_LIMITS.bytes && new TextEncoder().encode(raw).length <= PERSONAL_LIMITS.bytes, '資料大小超限。');
  }
  function parse(raw: unknown): PersonalSnapshot {
    boundedText(raw);
    return snapshot(JSON.parse(raw));
  }
  function serialize(s: PersonalSnapshot): string {
    const raw = JSON.stringify(snapshot(s)); boundedText(raw); return raw;
  }
  function markConflict(): PersonalResult {
    state = { ...state, status: 'conflict', editEpoch: Symbol(), message: '另一個分頁或外部操作已變更資料；本次未保存。請先備份編輯內容，再明確重新載入。' };
    return fail('CONFLICT', state.message!);
  }
  function commit(candidate: PersonalSnapshot): PersonalResult {
    if (state.status !== 'ready') return fail('NOT_READY', '資料尚未可用；不得覆寫。');
    let raw: string, next: PersonalSnapshot;
    try {
      requireData(state.snapshot.revision < Number.MAX_SAFE_INTEGER, '修訂版本已達上限。');
      next = snapshot({ ...candidate, revision: state.snapshot.revision + 1 });
      raw = serialize(next);
    } catch { return fail('INVALID_DATA', '資料無效、超限或版本不相容；原資料未變更。'); }
    let target: PersonalStorage;
    try {
      target = storage();
      if (target.getItem(PERSONAL_INVESTMENT_KEY) !== expectedRaw) return markConflict();
    } catch { return fail('READ_FAILED', '無法檢查現有資料；本次未保存。'); }
    try { target.setItem(PERSONAL_INVESTMENT_KEY, raw); }
    catch { return fail('WRITE_FAILED', '保存失敗；原有狀態與表單保留，沒有保存成功。'); }
    // No rollback/retry. Concurrent writers can still race between check and set.
    try {
      if (target.getItem(PERSONAL_INVESTMENT_KEY) !== raw) return markConflict();
    } catch {
      state = { ...state, status: 'error', message: '已嘗試寫入，但無法讀回確認；不得視為保存成功。' };
      return fail('READ_FAILED', state.message!);
    }
    expectedRaw = raw;
    state = { status: 'ready', snapshot: next, editEpoch: state.editEpoch, message: null };
    return success('已保存至此瀏覽器。');
  }
  function mutate(change: (s: PersonalSnapshot) => void): PersonalResult {
    if (state.status !== 'ready') return fail('NOT_READY', '資料尚未可用；不得覆寫。');
    const next = copy(state.snapshot);
    try { change(next); } catch { return fail('INVALID_DATA', '輸入無效、重複或超出限制；未保存。'); }
    return commit(next);
  }
  return {
    getState(): PersonalState { return { ...state, snapshot: copy(state.snapshot) }; },
    load(): PersonalResult {
      try {
        const raw = storage().getItem(PERSONAL_INVESTMENT_KEY);
        const loaded = raw === null ? empty() : parse(raw);
        expectedRaw = raw;
        state = { status: 'ready', snapshot: loaded, editEpoch: Symbol(), message: null };
        return success('已讀取本機資料；未執行寫入。');
      } catch {
        state = { ...state, status: 'error', message: '無法讀取、格式損壞或版本不相容；原始儲存不會被重設或覆寫。' };
        return fail('READ_FAILED', state.message!);
      }
    },
    observeStorageChange(): PersonalResult {
      if (state.status !== 'ready') return fail('NOT_READY', '請先處理目前資料狀態。');
      try {
        return storage().getItem(PERSONAL_INVESTMENT_KEY) === expectedRaw ? success('資料未變更。') : markConflict();
      } catch {
        state = { ...state, status: 'error', message: '無法確認本機資料狀態；已停止保存。' };
        return fail('READ_FAILED', state.message!);
      }
    },
    addHolding(input: Omit<Holding, 'id'>): PersonalResult {
      return mutate(s => {
        requireData(s.holdings.length < PERSONAL_LIMITS.holdings, '持股超限。');
        let sequence = 1, id = 'holding-' + (s.revision + 1) + '-' + sequence;
        while (s.holdings.some(h => h.id === id)) { sequence++; id = 'holding-' + (s.revision + 1) + '-' + sequence; }
        s.holdings.push(holding({ ...input, id }));
      });
    },
    editHolding(id: string, input: Omit<Holding, 'id'>, expectedRevision: number, expectedEditEpoch: symbol): PersonalResult {
      // Check the captured draft basis synchronously before mutation or any storage write.
      // This is not a cross-tab compare-and-swap guarantee.
      if (expectedRevision !== state.snapshot.revision || expectedEditEpoch !== state.editEpoch) {
        return fail('CONFLICT', '編輯草稿已過期；欄位保留但未保存。請先複製草稿，再明確重新選擇目前版本編輯。');
      }
      return mutate(s => {
        const index = s.holdings.findIndex(h => h.id === id);
        requireData(index >= 0, '找不到持股。'); s.holdings[index] = holding({ ...input, id });
      });
    },
    removeHolding(id: string): PersonalResult {
      return mutate(s => {
        requireData(s.holdings.some(h => h.id === id), '找不到持股。');
        s.holdings = s.holdings.filter(h => h.id !== id);
      });
    },
    addWatchSymbol(value: string): PersonalResult {
      return mutate(s => {
        const normalized = symbol(value);
        requireData(!s.watchlist.includes(normalized) && s.watchlist.length < PERSONAL_LIMITS.watchlist, '重複或超限。');
        s.watchlist.push(normalized);
      });
    },
    removeWatchSymbol(value: string): PersonalResult {
      return mutate(s => {
        const normalized = symbol(value);
        requireData(s.watchlist.includes(normalized), '找不到標的。');
        s.watchlist = s.watchlist.filter(s => s !== normalized);
      });
    },
    previewImport(raw: string): PersonalSnapshot { return copy(parse(raw)); },
    replaceFromImport(raw: string): PersonalResult {
      try { return commit(parse(raw)); }
      catch { return fail('INVALID_DATA', '備份無效或超限；現有資料未被取代。'); }
    },
    exportText(): string {
      requireData(state.status === 'ready', '資料未就緒，不能匯出不完整備份。');
      return serialize(state.snapshot);
    },
  };
}
