import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPersonalInvestmentRepository, PERSONAL_INVESTMENT_KEY, PERSONAL_LIMITS,
  type PersonalSnapshot, type PersonalStorage,
} from './personalInvestmentRepository';

const symbols = ['0050', '2330', 'AAPL', 'NVDA'];
const input = () => ({ symbol: '2330', shares: 2.5, avgCost: 900, buyDate: '2026-12-01' });
function fake() {
  const values = new Map<string, string>();
  let writes = 0, rejectWrite = false, rejectRead = false;
  const storage: PersonalStorage = {
    getItem(key) { if (rejectRead) throw new Error('synthetic read failure'); return values.get(key) ?? null; },
    setItem(key, value) { if (rejectWrite) throw new Error('synthetic quota failure'); values.set(key, value); writes++; },
  };
  const repo = createPersonalInvestmentRepository(() => storage, symbols);
  return { values, storage, repo, writes: () => writes,
    rejectWrite: () => { rejectWrite = true; }, rejectRead: () => { rejectRead = true; } };
}
function loaded() { const f = fake(); assert.equal(f.repo.load().ok, true); return f; }
const backup = (): PersonalSnapshot => ({
  version: 1, revision: 3, holdings: [{ id: 'import-1', ...input() }], watchlist: ['AAPL'],
});

test('initial hydration reads an empty snapshot without writing', () => {
  const f = fake();
  assert.equal(f.repo.getState().status, 'loading');
  assert.equal(f.repo.addHolding(input()).code, 'NOT_READY');
  assert.equal(f.repo.load().ok, true);
  assert.deepEqual(f.repo.getState().snapshot, { version: 1, revision: 0, holdings: [], watchlist: [] });
  assert.equal(f.writes(), 0);
});
test('valid creation keeps fractional quantity and a stable unique ID', () => {
  const f = loaded();
  assert.equal(f.repo.addHolding(input()).ok, true);
  const first = f.repo.getState().snapshot.holdings[0];
  assert.equal(first.shares, 2.5); assert.equal(first.avgCost, 900);
  assert.equal(f.repo.addHolding(input()).ok, true);
  assert.notEqual(first.id, f.repo.getState().snapshot.holdings[1].id);
});
test('holding edit preserves its ID', () => {
  const f = loaded(); f.repo.addHolding(input());
  const id = f.repo.getState().snapshot.holdings[0].id;
  const draft = f.repo.getState();
  assert.equal(f.repo.editHolding(id, { ...input(), shares: 7 }, draft.snapshot.revision, draft.editEpoch).ok, true);
  assert.deepEqual(f.repo.getState().snapshot.holdings, [{ id, ...input(), shares: 7 }]);
});
test('holding deletion persists and missing IDs are rejected', () => {
  const f = loaded(); f.repo.addHolding(input());
  const id = f.repo.getState().snapshot.holdings[0].id;
  assert.equal(f.repo.removeHolding(id).ok, true);
  assert.deepEqual(f.repo.getState().snapshot.holdings, []);
  assert.equal(f.repo.removeHolding(id).ok, false);
});
test('watchlist add and remove persist', () => {
  const f = loaded();
  assert.equal(f.repo.addWatchSymbol('AAPL').ok, true);
  assert.deepEqual(f.repo.getState().snapshot.watchlist, ['AAPL']);
  assert.equal(f.repo.removeWatchSymbol('AAPL').ok, true);
  assert.deepEqual(f.repo.getState().snapshot.watchlist, []);
});
test('normalization prevents duplicates and supports existing TW aliases', () => {
  const f = loaded();
  assert.equal(f.repo.addWatchSymbol(' 2330.tw ').ok, true);
  const before = f.values.get(PERSONAL_INVESTMENT_KEY);
  assert.equal(f.repo.addWatchSymbol('2330').ok, false);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), before);
  assert.equal(f.repo.addWatchSymbol(' aapl ').ok, true);
  assert.deepEqual(f.repo.getState().snapshot.watchlist, ['2330', 'AAPL']);
});
test('persistence round trip uses the injected storage', () => {
  const f = loaded(); f.repo.addHolding(input()); f.repo.addWatchSymbol('NVDA');
  const other = createPersonalInvestmentRepository(() => f.storage, symbols);
  assert.equal(other.load().ok, true);
  assert.deepEqual(other.getState().snapshot, f.repo.getState().snapshot);
});
test('malformed JSON is preserved and subsequent saves are blocked', () => {
  const f = fake(); f.values.set(PERSONAL_INVESTMENT_KEY, '{"broken":');
  assert.equal(f.repo.load().ok, false);
  assert.equal(f.repo.addHolding(input()).ok, false);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), '{"broken":');
  assert.equal(f.writes(), 0);
});
test('unknown storage version is never reset', () => {
  const f = fake(); const raw = JSON.stringify({ ...backup(), version: 2 });
  f.values.set(PERSONAL_INVESTMENT_KEY, raw);
  assert.equal(f.repo.load().ok, false);
  assert.equal(f.repo.addWatchSymbol('AAPL').ok, false);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), raw);
});
test('invalid shares costs and overflowing products do not write', () => {
  const f = loaded();
  for (const shares of [0, -1, NaN, Infinity]) assert.equal(f.repo.addHolding({ ...input(), shares }).ok, false);
  for (const avgCost of [-1, NaN, Infinity]) assert.equal(f.repo.addHolding({ ...input(), avgCost }).ok, false);
  assert.equal(f.repo.addHolding({ ...input(), shares: 1e308, avgCost: 1e308 }).ok, false);
  assert.equal(f.writes(), 0);
});
test('dates require valid calendar days including leap years', () => {
  const f = loaded();
  for (const buyDate of ['2026-02-29', '2026-02-30', '2026-13-01', '2026-1-1', '', '2026-12-01T00:00:00Z']) {
    assert.equal(f.repo.addHolding({ ...input(), buyDate }).ok, false);
  }
  assert.equal(f.repo.addHolding({ ...input(), buyDate: '2024-02-29' }).ok, true);
});
test('duplicate or malformed imported IDs are rejected', () => {
  const f = loaded(), b = backup(); b.holdings.push({ ...b.holdings[0] });
  assert.equal(f.repo.replaceFromImport(JSON.stringify(b)).ok, false);
  b.holdings = [{ ...input(), id: '../escape' }];
  assert.equal(f.repo.replaceFromImport(JSON.stringify(b)).ok, false);
  assert.equal(f.writes(), 0);
});
test('unknown symbols are rejected for holdings watchlist and import', () => {
  const f = loaded();
  assert.equal(f.repo.addHolding({ ...input(), symbol: 'UNKNOWN' }).ok, false);
  assert.equal(f.repo.addWatchSymbol('UNKNOWN').ok, false);
  assert.equal(f.repo.replaceFromImport(JSON.stringify({ ...backup(), watchlist: ['UNKNOWN'] })).ok, false);
  assert.equal(f.writes(), 0);
});
test('write failure preserves the previous snapshot and stored bytes', () => {
  const f = loaded(); f.repo.addHolding(input());
  const before = f.repo.getState().snapshot, raw = f.values.get(PERSONAL_INVESTMENT_KEY);
  f.rejectWrite();
  assert.equal(f.repo.addWatchSymbol('AAPL').code, 'WRITE_FAILED');
  assert.deepEqual(f.repo.getState().snapshot, before);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), raw);
});
test('validated import export round trip replaces both lists without trusting imported revision', () => {
  const f = loaded(); f.repo.addHolding(input()); f.repo.addWatchSymbol('AAPL');
  const raw = f.repo.exportText(), other = loaded();
  assert.equal(other.repo.replaceFromImport(raw).ok, true);
  assert.deepEqual(other.repo.getState().snapshot.holdings, f.repo.getState().snapshot.holdings);
  assert.deepEqual(other.repo.getState().snapshot.watchlist, ['AAPL']);
  assert.equal(other.repo.getState().snapshot.revision, 1);
});
test('invalid import never overwrites current data and preview is read only', () => {
  const f = loaded(); f.repo.addHolding(input());
  const before = f.repo.exportText(), writes = f.writes();
  assert.deepEqual(f.repo.previewImport(before).holdings, f.repo.getState().snapshot.holdings);
  assert.equal(f.writes(), writes);
  assert.equal(f.repo.replaceFromImport('null').ok, false);
  assert.equal(f.repo.replaceFromImport('not json').ok, false);
  assert.equal(f.repo.exportText(), before);
});
test('observed revision conflicts reject stale saves without overwriting another tab', () => {
  const f = loaded(), other = createPersonalInvestmentRepository(() => f.storage, symbols);
  other.load(); other.addWatchSymbol('AAPL');
  const newer = f.values.get(PERSONAL_INVESTMENT_KEY);
  assert.equal(f.repo.addHolding(input()).code, 'CONFLICT');
  assert.equal(f.repo.getState().status, 'conflict');
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), newer);
  assert.equal(f.repo.load().ok, true);
  assert.deepEqual(f.repo.getState().snapshot.watchlist, ['AAPL']);
});
test('storage event observation preserves local snapshot until explicit reload', () => {
  const f = loaded(); f.repo.addHolding(input());
  const previous = f.repo.getState().snapshot;
  f.values.set(PERSONAL_INVESTMENT_KEY, JSON.stringify(backup()));
  assert.equal(f.repo.observeStorageChange().code, 'CONFLICT');
  assert.deepEqual(f.repo.getState().snapshot, previous);
});
test('byte and item limits reject oversize data without writes', () => {
  const f = loaded(), b = backup();
  assert.equal(f.repo.replaceFromImport(' '.repeat(PERSONAL_LIMITS.bytes + 1)).ok, false);
  b.holdings = Array.from({ length: PERSONAL_LIMITS.holdings + 1 }, (_, i) => ({ ...input(), id: 'h-' + i }));
  assert.equal(f.repo.replaceFromImport(JSON.stringify(b)).ok, false);
  const supported = Array.from({ length: PERSONAL_LIMITS.watchlist + 1 }, (_, i) => 'S' + i);
  const many = createPersonalInvestmentRepository(() => f.storage, supported); many.load();
  assert.equal(many.replaceFromImport(JSON.stringify({ version: 1, revision: 0, holdings: [], watchlist: supported })).ok, false);
  assert.equal(f.writes(), 0);
});
test('existing unrelated keys remain unchanged', () => {
  const f = loaded(); f.values.set('investment-intelligence:following:v1', 'synthetic sentinel');
  f.repo.addHolding(input()); f.repo.addWatchSymbol('AAPL');
  assert.equal(f.values.get('investment-intelligence:following:v1'), 'synthetic sentinel');
  assert.equal(f.values.size, 2);
});
test('read failure prevents a save without clearing prior state', () => {
  const f = loaded(); f.repo.addHolding(input()); const before = f.repo.getState().snapshot;
  f.rejectRead();
  assert.equal(f.repo.addWatchSymbol('NVDA').code, 'READ_FAILED');
  assert.deepEqual(f.repo.getState().snapshot, before);
});
test('unknown fields duplicate normalized watch symbols and wrong types are rejected', () => {
  const f = loaded();
  for (const b of [
    { ...backup(), unexpected: true },
    { ...backup(), watchlist: ['2330', '2330.TW'] },
    { ...backup(), holdings: [{ ...input(), id: 'a', shares: '2' }] },
    { ...backup(), revision: -1 },
  ]) assert.equal(f.repo.replaceFromImport(JSON.stringify(b)).ok, false);
  assert.equal(f.writes(), 0);
});
test('snapshot consumers cannot mutate internal state through returned arrays', () => {
  const f = loaded(); f.repo.addHolding(input());
  const returned = f.repo.getState(); returned.snapshot.holdings[0].shares = 99;
  assert.equal(f.repo.getState().snapshot.holdings[0].shares, 2.5);
});

test('stale expected revision rejects an edit without changing data or unrelated keys', () => {
  const f = loaded(); f.repo.addHolding(input());
  f.values.set('investment-intelligence:following:v1', 'synthetic sentinel');
  const draft = f.repo.getState(), id = draft.snapshot.holdings[0].id;
  f.repo.addWatchSymbol('AAPL');
  const current = f.repo.getState(), persisted = f.values.get(PERSONAL_INVESTMENT_KEY), writes = f.writes();
  assert.equal(f.repo.editHolding(id, { ...input(), shares: 99 }, draft.snapshot.revision, draft.editEpoch).code, 'CONFLICT');
  assert.deepEqual(f.repo.getState(), current);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), persisted);
  assert.equal(f.values.get('investment-intelligence:following:v1'), 'synthetic sentinel');
  assert.equal(f.writes(), writes);
});
test('successful backup import advances revision and rejects the old draft for the same ID', () => {
  const f = loaded(); f.repo.addHolding(input());
  const draft = f.repo.getState(), id = draft.snapshot.holdings[0].id;
  const incoming = { ...draft.snapshot, holdings: [{ ...draft.snapshot.holdings[0], shares: 8 }] };
  assert.equal(f.repo.replaceFromImport(JSON.stringify(incoming)).ok, true);
  const current = f.repo.getState(), persisted = f.values.get(PERSONAL_INVESTMENT_KEY), writes = f.writes();
  assert.equal(current.snapshot.revision, draft.snapshot.revision + 1);
  assert.equal(f.repo.editHolding(id, { ...input(), shares: 99 }, draft.snapshot.revision, draft.editEpoch).code, 'CONFLICT');
  assert.deepEqual(f.repo.getState(), current);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), persisted);
  assert.equal(f.writes(), writes);
});
test('reload of a newer external revision does not rebase an old draft', () => {
  const f = loaded(); f.repo.addHolding(input());
  const draft = f.repo.getState(), id = draft.snapshot.holdings[0].id;
  const other = createPersonalInvestmentRepository(() => f.storage, symbols);
  other.load(); const otherDraft = other.getState();
  assert.equal(other.editHolding(id, { ...input(), shares: 8 }, otherDraft.snapshot.revision, otherDraft.editEpoch).ok, true);
  assert.equal(f.repo.load().ok, true);
  const current = f.repo.getState(), persisted = f.values.get(PERSONAL_INVESTMENT_KEY), writes = f.writes();
  assert.equal(f.repo.editHolding(id, input(), draft.snapshot.revision, draft.editEpoch).code, 'CONFLICT');
  assert.deepEqual(f.repo.getState(), current);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), persisted);
  assert.equal(f.writes(), writes);
});
test('even a same-revision reload invalidates the captured load identity', () => {
  const f = loaded(); f.repo.addHolding(input());
  const draft = f.repo.getState(), id = draft.snapshot.holdings[0].id, writes = f.writes();
  assert.equal(f.repo.load().ok, true);
  const current = f.repo.getState(), persisted = f.values.get(PERSONAL_INVESTMENT_KEY);
  assert.equal(current.snapshot.revision, draft.snapshot.revision);
  assert.notEqual(current.editEpoch, draft.editEpoch);
  assert.equal(f.repo.editHolding(id, { ...input(), shares: 99 }, draft.snapshot.revision, draft.editEpoch).code, 'CONFLICT');
  assert.deepEqual(f.repo.getState(), current);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), persisted);
  assert.equal(f.writes(), writes);
  // Explicitly recapturing the current basis still allows normal editing.
  assert.equal(f.repo.editHolding(id, { ...input(), shares: 8 }, current.snapshot.revision, current.editEpoch).ok, true);
});
test('observed storage conflict and reload cannot revive a draft even when original bytes return', () => {
  const f = loaded(); f.repo.addHolding(input());
  const draft = f.repo.getState(), id = draft.snapshot.holdings[0].id;
  const original = f.values.get(PERSONAL_INVESTMENT_KEY)!;
  f.values.set(PERSONAL_INVESTMENT_KEY, JSON.stringify({ ...draft.snapshot, watchlist: ['AAPL'] }));
  assert.equal(f.repo.observeStorageChange().code, 'CONFLICT');
  f.values.set(PERSONAL_INVESTMENT_KEY, original);
  assert.equal(f.repo.load().ok, true);
  const current = f.repo.getState(), writes = f.writes();
  assert.equal(f.repo.editHolding(id, { ...input(), shares: 99 }, draft.snapshot.revision, draft.editEpoch).code, 'CONFLICT');
  assert.deepEqual(f.repo.getState(), current);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), original);
  assert.equal(f.writes(), writes);
});
test('repository replacement cannot accept a draft from the previous instance', () => {
  const f = loaded(); f.repo.addHolding(input());
  const draft = f.repo.getState(), id = draft.snapshot.holdings[0].id;
  const replacement = createPersonalInvestmentRepository(() => f.storage, symbols);
  replacement.load();
  const current = replacement.getState(), persisted = f.values.get(PERSONAL_INVESTMENT_KEY), writes = f.writes();
  assert.equal(replacement.editHolding(id, { ...input(), shares: 99 }, draft.snapshot.revision, draft.editEpoch).code, 'CONFLICT');
  assert.deepEqual(replacement.getState(), current);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), persisted);
  assert.equal(f.writes(), writes);
});
test('valid-basis edit write failure preserves the previous snapshot and stored bytes', () => {
  const f = loaded(); f.repo.addHolding(input());
  const draft = f.repo.getState(), id = draft.snapshot.holdings[0].id, persisted = f.values.get(PERSONAL_INVESTMENT_KEY);
  f.rejectWrite();
  assert.equal(f.repo.editHolding(id, { ...input(), shares: 8 }, draft.snapshot.revision, draft.editEpoch).code, 'WRITE_FAILED');
  assert.deepEqual(f.repo.getState(), draft);
  assert.equal(f.values.get(PERSONAL_INVESTMENT_KEY), persisted);
});
