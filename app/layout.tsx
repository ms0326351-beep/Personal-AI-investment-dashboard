import type { Metadata } from 'next';
import { Navigation } from '@/components/layout/Navigation';
import './globals.css';
export const metadata: Metadata={title:{default:'拾光投資｜市場總覽',template:'%s｜拾光投資'},description:'台美股、ETF 與個人投資組合情報 Dashboard，市場行情與模擬投資研究。'};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="zh-Hant"><body><a className="skip-link" href="#main">跳至主要內容</a><Navigation/><div className="workspace"><header className="topbar"><span>投資工作台 <span className="breadcrumb">／ 每日情報</span></span><span className="mock-badge"><span className="status-dot"/>行情可能延遲</span></header><main id="main">{children}</main><footer>拾光投資 · 個人投資研究 <span>個人持股與觀察清單僅在此瀏覽器保存及比對，示範投組另行標示。行情可能延遲，行情、RSS 新聞與匯率的備援狀態見各筆資料。本站內容不構成投資建議。</span></footer></div></body></html>}
