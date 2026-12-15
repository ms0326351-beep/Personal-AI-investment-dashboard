'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Security } from '@/lib/types';
import {
  createPersonalInvestmentRepository, PERSONAL_INVESTMENT_KEY,
  type PersonalResult, type PersonalSnapshot, type PersonalState,
} from '@/lib/services/personalInvestmentRepository';

type Repository = ReturnType<typeof createPersonalInvestmentRepository>;
interface PersonalContext {
  state: PersonalState;
  notice: PersonalResult | null;
  run(action: (repository: Repository) => PersonalResult): PersonalResult;
  reload(): void;
  preview(raw: string): PersonalSnapshot;
  exportText(): string;
}
const Context = createContext<PersonalContext | null>(null);
const initialState = (): PersonalState => ({
  status: 'loading', snapshot: { version: 1, revision: 0, holdings: [], watchlist: [] }, editEpoch: Symbol(), message: null,
});

export function PersonalInvestmentProvider({ securities, children }: { securities: Security[]; children: ReactNode }) {
  const repository = useRef<Repository | null>(null);
  const [state, setState] = useState<PersonalState>(initialState);
  const [notice, setNotice] = useState<PersonalResult | null>(null);
  // No storage, crypto, network or writes during SSR/module import.
  useEffect(() => {
    const repo = createPersonalInvestmentRepository(() => window.localStorage, securities.map(s => s.symbol));
    repository.current = repo;
    repo.load(); setState(repo.getState()); setNotice(null);
    function changed(event: StorageEvent) {
      if (event.key !== null && event.key !== PERSONAL_INVESTMENT_KEY) return;
      const result = repo.observeStorageChange();
      setState(repo.getState());
      if (!result.ok) setNotice(result);
    }
    window.addEventListener('storage', changed);
    return () => {
      window.removeEventListener('storage', changed);
      if (repository.current === repo) repository.current = null;
    };
  }, [securities]);

  function run(action: (repo: Repository) => PersonalResult): PersonalResult {
    const repo = repository.current;
    let result: PersonalResult;
    try {
      result = repo ? action(repo) : { ok: false, code: 'NOT_READY', message: '本機資料尚未載入；未保存。' };
    } catch {
      result = { ok: false, code: 'INVALID_DATA', message: '操作未完成；請保留表單內容，不要視為已保存。' };
    }
    if (repo) setState(repo.getState());
    setNotice(result);
    return result;
  }
  function reload() {
    if (!window.confirm('重新載入目前瀏覽器已保存的資料？尚未保存的表單不會自動提交；請先備份編輯內容。')) return;
    run(repo => repo.load());
  }
  function preview(raw: string) {
    if (!repository.current || state.status !== 'ready') throw new Error('資料尚未就緒。');
    return repository.current.previewImport(raw);
  }
  function exportText() {
    if (!repository.current) throw new Error('資料尚未就緒。');
    return repository.current.exportText();
  }
  return <Context.Provider value={{ state, notice, run, reload, preview, exportText }}>{children}</Context.Provider>;
}

export function usePersonalInvestment() {
  const value = useContext(Context);
  if (!value) throw new Error('PersonalInvestmentProvider is required');
  return value;
}
