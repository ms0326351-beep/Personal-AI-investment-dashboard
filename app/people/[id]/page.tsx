import Link from 'next/link';
import {notFound} from 'next/navigation';
import {publicIntelligenceRepository} from '@/lib/services/publicIntelligenceRepository';
import {FollowingProvider,FollowingNotice,FollowButton} from '@/components/people/Following';
import {EntityConnections,PublicActivityCard} from '@/components/people/PublicIntelligence';

export default async function PersonDetail({params}:{params:Promise<{id:string}>}) {
  const {id}=await params;const data=await publicIntelligenceRepository.getSnapshot();
  const entity=data.entities.find(e=>e.id===id);if(!entity)notFound();
  const activities=await publicIntelligenceRepository.getActivities(id);
  const mentions=activities.filter(a=>['public_mention','research_opinion'].includes(a.kind));
  return <FollowingProvider><Link className="text-link" href="/people">← 返回關鍵人物與機構</Link><div className="page-heading"><div><p className="eyebrow">公開投資情報 · {entity.entityType==='institution'?'機構':entity.entityType==='person'?'人物':'身分待核對'}</p><h1>{entity.name}</h1></div><FollowButton id={entity.id} name={entity.name}/></div><FollowingNotice/>
    <div className="intelligence-detail"><div><h2>人物資料</h2><EntityConnections entity={entity} entities={data.entities} relationships={data.relationships}/></div>
    <section className="card intelligence-card"><h2>身份核對</h2><p>UNKNOWN · 尚未完成核對。目錄名稱、職務與關聯標的不代表已確認 SEC 身分或持股。</p><dl><div><dt>Identifier Resolved · 申報識別</dt><dd>尚未完成核對</dd></div><div><dt>Registry Bound · 目錄人物綁定</dt><dd>尚未完成核對</dd></div><div><dt>Row-owner Attributed · 交易列歸屬</dt><dd>尚未完成核對</dd></div></dl><p>三項須分別判斷；識別碼已解析不等於已綁定此人物，也不等於交易列屬於此人物。</p></section>
    <section className="card intelligence-card"><h2>公開活動／研究觀點</h2><p>公開提及不代表實際買入；觀點不等於已確認事實。</p>{mentions.length?mentions.map(a=><PublicActivityCard key={a.id} activity={a} entities={data.entities}/>):<p>UNKNOWN · 尚未取得可歸因的公開活動。</p>}</section>
    <section className="card intelligence-card"><h2>公開交易申報</h2><p>SEC Form 4 是申報資料；文件參與者或 Reporting Owner 列名，不代表每一交易列都可歸屬此人物。</p><p>UNKNOWN · 本頁尚未接通經身分與交易列歸屬核對的申報資料，因此不展示為此人物的買進、賣出或股數。未取得資料不代表沒有交易。</p><p>Form 4/A 為修正申報；修訂與原申報、原交易列的對應尚未確認時，不跨文件加總、不推定為新增交易。</p></section>
    <section className="card intelligence-card"><h2>公開持倉資料</h2><p>UNKNOWN · 尚無可歸屬此主體的公開持倉資料；未披露不等於持股為零。</p><p>Form 4 的 ownershipAfter 僅為該申報列的交易後數量，不代表此人物完整或目前持倉；交易列歸屬未確認時，不展示為本人持股數量。</p><p>13F 僅呈現申報機構的特定期末持倉快照，不視為個人完整持倉；跨期揭露股數變化不等於已證實買進或賣出。</p></section>
    <section className="card intelligence-card"><h2>相關新聞</h2><p>UNKNOWN · 本階段未接入經人物歸因驗證的新聞；公司名稱命中不能證明本人發言。</p><p>人物、公司與產業新聞的關聯需分開核對；公司或產業相關報導不代表此人物的行動或交易。</p><Link href="/dashboard#all-market-news">前往既有市場新聞 →</Link></section>
    <section className="card intelligence-card"><h2>Cluster Signal</h2><p>尚未提供</p><p>本階段不產生分數、買賣方向或多來源聚合訊號。</p></section>
    </div><p className="disclaimer">公開情報僅供研究，非投資建議；本階段沒有自動跟單、Cluster Signal 或新增 AI 分析。</p></FollowingProvider>;
}
