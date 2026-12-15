import type { EtfHoldingsSnapshot, EtfProvenance } from '../types/etfExposure';

const provenance: EtfProvenance = {
  sourceIds: ['https://www.yuantaetfs.com/product/detail/0050/ratio'],
  evidenceIds: ['yuanta-0050-equities-2026-12-14'],
  sourceDate: '2026-12-14', lastVerifiedAt: '2026-12-15',
  confidence: 'high', evidenceType: 'reported', dataQuality: 'verified',
};

const topTen = [
  ['2330', '台積電', 59.92],
  ['2454', '聯發科', 6.08],
  ['2317', '鴻海', 3.05],
  ['2308', '台達電', 2.17],
  ['3711', '日月光投控', 2.00],
  ['2383', '台光電', 1.27],
  ['2891', '中信金', 1.21],
  ['2881', '富邦金', 1.20],
  ['1303', '南亞', 1.19],
  ['2303', '聯電', 1.15],
] as const;

export const yuanta0050: EtfHoldingsSnapshot = {
  ...provenance, id: '0050-2026-12-14', etfAssetId: '0050',
  asOfDate: '2026-12-14', completeness: 'partial',
  // 元大「基金權重－股票」股票部位合計 99.60%，分母為基金淨資產。
  // 保留各股的基金權重，不按股票部位或前十大合計重新分配。
  holdings: topTen.map(([ticker, name, weight]) => ({
    ...provenance, id: `0050-${ticker}`, underlyingAssetId: ticker, ticker, name,
    assetType: 'stock', weight, weightUnit: 'percent', weightBasis: 'netAssets',
  })),
};
