import { PersonalWatchlist } from '@/components/watchlist/PersonalWatchlist';
import { marketDataService } from '@/lib/services/marketDataService';
import { watchlistRepository } from '@/lib/services/watchlistRepository';
import { Card,SecurityList } from '@/components/ui/common';
export default async function Watchlist(){const [all,symbols]=await Promise.all([marketDataService.getSecurities(),watchlistRepository.getSymbols()]);return <><div className="page-heading"><div><p className="eyebrow">持續關注，從容研究</p><h1>觀察清單</h1><p className="muted">個人觀察清單只保存在此瀏覽器，另保留下方示範清單。</p></div></div><PersonalWatchlist securities={all}/><h2>Demo / Sample 示範觀察清單（獨立展示）</h2><p className="muted">以下為既有示範清單；不會自動匯入個人資料。點選標的可查看研究頁。</p><Card title={`關注中的標的 · ${symbols.length} 檔`}><SecurityList securities={symbols.map(s=>all.find(q=>q.symbol===s)!).filter(Boolean)}/></Card></>}
