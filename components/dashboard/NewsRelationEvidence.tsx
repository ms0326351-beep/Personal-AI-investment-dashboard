import type { NewsRelationCandidate, NewsRelationReference, NewsRelationValidationScope } from '@/lib/types/newsExposure';

export interface NewsRelationEvidenceProps {
  /** Caller supplies validated snapshots; this component does not establish trust. */
  dataStatus: 'available' | 'missing' | 'unavailable';
  relations?: readonly NewsRelationCandidate[];
  scope?: NewsRelationValidationScope;
  /** Explicit presentation metadata only; never resolved from names or aliases here. */
  displayNames?: readonly { reference: NewsRelationReference; name: string }[];
}

const relationLabels:Record<NewsRelationCandidate['relationType'],string>={
  news_mention:'新聞提及',person_mention:'人物名稱提及',person_statement:'人物發言候選',
  company_announcement:'公司公告候選',security_mention:'股票提及',inferred_security:'股票推論關聯',
  company_to_company:'公司關聯',company_to_industry:'公司與產業關聯',supplier_to_customer:'供應商與客戶關聯',
  customer_to_supplier:'客戶與供應商關聯',technology_dependency:'技術依賴',infrastructure_dependency:'基礎設施依賴',
  commodity_dependency:'原物料依賴',geographic_dependency:'地理關聯',regulatory_dependency:'法規關聯',
  demand_driver:'需求驅動推論',substitution:'替代關聯',competition:'競爭關聯',complementary:'互補關聯',
  ETF_holding:'ETF 持倉關聯候選',portfolio_holding:'投組持倉關聯候選',
};
const inputLabels={
  'article-excerpt':'已取得的原文節錄（非完整文章）',
  'rss-content':'RSS 內容節錄（未確認為完整原文）',
  'rss-summary':'RSS 摘要',
  'title-only':'僅標題',
};

function sourceHref(value:string):string|undefined {
  if(!/^https?:\/\//i.test(value) || /[\s\u0000-\u001f\u007f\\]/u.test(value)) return;
  try {
    const url=new URL(value);
    if(['https:','http:'].includes(url.protocol) && url.hostname && !url.username && !url.password) return value;
  } catch { /* Unusable links remain plain text notices, never guessed URLs. */ }
}

/** Props-only presentation. Native disclosure controls require no JS or network request.
 * Missing data is not evidence that related people or securities do not exist.
 */
export function NewsRelationEvidence({dataStatus,relations,scope,displayNames=[]}:NewsRelationEvidenceProps) {
  const nameFor=(reference:NewsRelationReference)=>{
    const supplied=displayNames.find(item=>item.reference.namespace===reference.namespace && item.reference.id===reference.id)?.name;
    return supplied?.trim()?supplied:'關聯對象名稱尚未提供';
  };
  const evidenceList=(ids:readonly string[],counter=false)=>ids.length?<ul>
    {ids.map(id=>{
      const evidence=scope?.evidence.find(item=>item.id===id);
      if(!evidence) return <li key={id}><p>此項{counter?'反證':'證據'}資料尚未提供。</p></li>;
      const source=scope?.sources.find(item=>item.id===evidence.sourceId);
      const href=source?sourceHref(source.url):undefined;
      const sourceName=source?.title.trim()?source.title:'來源名稱尚未提供';
      const timestamp=Number.isFinite(Date.parse(evidence.observedAt));
      return <li key={id} className="news-ai-holding">
        <blockquote style={{whiteSpace:'pre-wrap'}}>{evidence.excerpt}</blockquote>
        <p>{href?<a className="text-link" href={href} target="_blank" rel="noopener noreferrer">{counter?'反證來源':'證據來源'}：{sourceName}（另開分頁）</a>:`${counter?'反證來源':'證據來源'}：${sourceName}；未提供可用的來源連結。`}</p>
        <p className="news-ai-secondary">輸入範圍：{inputLabels[evidence.inputBasis] ?? '範圍尚未提供'}；定位：{evidence.locator.field==='title'?'標題':'摘要／節錄'}，UTF-16 [{evidence.locator.start}, {evidence.locator.end})。</p>
        <p className="news-ai-secondary">觀察時間：{timestamp?<time dateTime={evidence.observedAt}>{evidence.observedAt}</time>:'時間資料無法顯示'}</p>
        <p className="news-ai-secondary">內容版本：{evidence.contentVersion.format} · {evidence.contentVersion.sha256}</p>
      </li>;
    })}
  </ul>:<p className="news-ai-secondary">尚未提供可顯示的{counter?'反證':'證據'}摘錄。</p>;

  return <section className="news-ai-content" style={{minWidth:0,overflowWrap:'anywhere'}} aria-label="逐項新聞關聯證據">
    <div className="news-ai-card">
      <h4>逐項關聯證據</h4>
      <p className="news-ai-notice">候選關聯尚未完成核對。新聞提及不代表本人發言、身分綁定、交易列歸屬或確定股價影響。</p>
      {dataStatus==='missing' || relations===undefined?<p>尚未提供逐項關聯證據</p>:
        dataStatus!=='available'?<p>逐項關聯證據暫時無法提供；原有新聞與分析仍可閱讀。</p>:
        !scope?<p>尚未提供逐項關聯證據</p>:
        relations.length===0?<p>此份資料未提供可顯示的逐項關聯；不代表沒有相關人物或股票。</p>:
        <div className="news-ai-full-content">{relations.map(relation=>{
          const name=nameFor(relation.target);
          if((relation.verificationStatus!=='unreviewed' && relation.verificationStatus!=='insufficient') || relation.review!==undefined) {
            return <article className="news-ai-card" key={relation.id}><h5>{name}</h5><p>此項核對狀態不適用於目前候選展示，未顯示關聯內容。</p></article>;
          }
          const status=relation.verificationStatus==='insufficient'?'證據不足':'待核對';
          const basis=relation.basis==='inferred'?'推論關聯（關聯理由尚待核對）':relation.basis==='reported'?
            (['news_mention','person_mention','security_mention'].includes(relation.relationType)?'新聞直接提及（待核對）':'來源陳述（待核對）'):'關聯依據未知';
          return <article className="news-ai-card" key={relation.id}>
            <h5>{name}</h5>
            <p>{relationLabels[relation.relationType] ?? '關聯類型尚未提供'} · {status}</p>
            <p>{relation.nature==='direct'?'直接關聯':'間接關聯'} · {relation.relationType==='inferred_security'?'AI 推論股票；不代表原文直接提及':basis}</p>
            {relation.relationType==='person_mention' && <p className="news-ai-notice">僅為人物名稱提及候選，未確認為目錄人物；不代表 Registry Binding、本人發言或 SEC 交易歸屬。SEC 文件參與者也不等於交易列所有人。</p>}
            {relation.relationType==='security_mention' && <p className="news-ai-notice">股票提及不代表股價確定受影響。</p>}
            <p>分析理由：{relation.reasoning}</p>
            {relation.limitations.length?<div><p>相關限制：</p><ul>{relation.limitations.map((limitation,index)=><li key={index}>{limitation}</li>)}</ul></div>:
              <p className="news-ai-secondary">未提供逐項限制說明，不代表沒有不確定性。</p>}
            <details className="intelligence-provenance">
              <summary>查看「{name}」的關聯證據與限制</summary>
              <h5>支持此項關聯的來源摘錄</h5>
              {evidenceList(relation.evidenceIds)}
              <p className="news-ai-secondary">推論關聯的引文僅作為分析依據；引文存在不代表因果或結論已證實。</p>
              {relation.counterEvidenceIds.length>0 && <div><h5>反證／不同來源資訊</h5>{evidenceList(relation.counterEvidenceIds,true)}<p className="news-ai-notice">來源可能存在衝突，目前未作人工裁決。</p></div>}
            </details>
          </article>;
        })}</div>}
    </div>
  </section>;
}
