# Phase 2B 實作交回審查

日期：2026-09-14。程式與本機測試完成；尚未設定真實 OpenAI 金鑰、尚未部署驗收。
本輪未 commit、未 push、未部署 Netlify，保留所有原有 Phase 2A 未提交修改。

## 已實作

- 每則新聞新增預設收合的「AI 影響分析」。首次展開才 POST；初始頁面渲染不呼叫 GPT。
- 同一面板重複開關不重新請求；同 process 的併發請求共用 Promise。不同 function instance 以 Blobs 條件寫入 lease 協調，等待中的請求只查結果，不自行重打 GPT。
- Netlify Blobs 具名 store `news-ai-analysis`，強一致讀取；記憶體 Map 備援。快取鍵 `newsId:schemaVersion:modelVersion`，成功 14 天、失敗 15 分鐘。期限在讀取時檢查，並非平台自動刪除所有到期 Blob。
- GPT 僅接收標題、最多 400 字摘要、來源、發布時間與封閉候選清單。Structured Outputs strict schema，加上伺服器二次驗證與過濾。
- 明確提及標的與 AI 推論標的為互斥陣列；人物限原新聞候選。Prompt 要求傳導依據，禁止把公司命中誤認成董事長發言，禁止肯定式未來漲跌／目標價。
- 市場分析與個人投資組合分開；持股／觀察清單不送 GPT、不寫共享快取，每次 API 回應重新算 direct／indirect／none 與本地結論。
- 每日額度以台北日期計算。先原子預留，再呼叫 provider；成功才增加 used，失敗釋放預留。跨實例併發不會在 Blobs 正常時超額。
- API、服務、Client Component 都有失敗邊界；mock 或找不到原文不呼叫 GPT。失敗只影響 AI 面板，仍保留原文連結、RSS 資料與既有 fallback。
- UI 的 AI 情绪 class 獨立於股價 `.up`／`.down`；明確提及／推論標籤分色、加文字區分，展開狀態皆顯示非投資建議。

## 驗證

| 項目 | 結果 |
|---|---|
| `pnpm run typecheck` | 通過 |
| `pnpm test` | 96／96 通過，0 skip，0 failure |
| `pnpm run build` | Next.js 16.3.4 production build 成功，含動態分析 API route |
| Client bundle 邊界 | 用臨時非秘密 sentinel 金鑰／模型值執行 build；`.next/static` 無 sentinel、API endpoint 或三個伺服器環境變數名稱 |
| 本機人工 UI | Dashboard／NVDA 桌機 1440、手機 375 寬度：收合／展開、失敗原因、免責聲明、新聞原文連結正常，無水平溢出 |
| 重複開關 | 伺服器首次有一筆 POST；收合再展開無新增 POST |
| 真實 GPT 成功畫面／內容 | 尚未驗收，本機未設定金鑰。成功與 loading／失敗畫面由 React 靜態渲染測試驗證 |
| 線上 Blobs 跨冷啟動／重新部署 | 尚未驗收，本輪禁止部署 |

新增 50 項測試，原有 46 項全部保留：

| 測試檔 | 項數 |
|---|---:|
| `lib/calculations/newsRelevance.test.ts` | 5 |
| `lib/services/ai/newsAnalysisCache.test.ts` | 9 |
| `lib/services/ai/newsAnalysisProvider.test.ts` | 17 |
| `lib/services/newsAnalysisService.test.ts` | 14 |
| `lib/utils/newsAnalysisValidation.test.ts` | 5 |

測試涵蓋：候選越界、互斥、uncertain、空候選、JSON／HTTP／逾時／拒答／截斷、持股不外送、快取失敗、TTL、跨實例去重、不同新聞同時搶額度、換模型與 schema、持股更新、午夜額度、異常網路回應不進 UI、初始渲染不 fetch、文字安全跳脫。

## 新增檔案

- `lib/types/newsAnalysis.ts`
- `lib/data/newsTopics.ts`
- `lib/calculations/newsRelevance.ts`
- `lib/calculations/newsRelevance.test.ts`
- `lib/services/ai/newsAnalysisCache.ts`
- `lib/services/ai/newsAnalysisCache.test.ts`
- `lib/services/ai/newsAnalysisProvider.ts`
- `lib/services/ai/newsAnalysisProvider.test.ts`
- `lib/services/newsAnalysisService.ts`
- `lib/services/newsAnalysisService.test.ts`
- `lib/utils/newsAnalysisValidation.ts`
- `lib/utils/newsAnalysisValidation.test.ts`
- `app/api/news/[id]/analysis/route.ts`
- `components/dashboard/NewsAIAnalysisPanel.tsx`
- `scripts/test-server-only.mjs`
- 本文件

## Phase 2B 修改的既有檔案

- `components/ui/common.tsx`：僅新增面板 import 與各 article 末尾的面板。
- `app/globals.css`：僅新增 AI 面板與情緒樣式，未改舊 class。
- `.env.example`：補 server-side key、模型、上限說明。
- `package.json`／`pnpm-lock.yaml`：唯一新增直接依賴 `@netlify/blobs` 11.0.3；測試 script 保留全 lib glob，新增僅測試使用的 server-only loader。
- `app/dashboard/page.tsx`／`app/layout.tsx`：僅把「AI 仍為模擬」收窄成「預寫 AI 摘要仍為模擬」，避免誤指新增新聞分析。

Phase 2A 的 RSS provider／parser／newsService／registry／alias／既有測試沒有在 Phase 2B 改寫。這些檔案在 git diff 中仍有 Phase 2A 的原有未提交內容，請勿把整份 HEAD diff 都視為 Phase 2B 改動。

## 請 Claude 確認的規格差異

1. HANDOFF 前段提到快取完整 NewsAIAnalysis，但 PLAN 第 2、10 節與 HANDOFF 後段明確要求 portfolio 不快取。實作使用 `CachedNewsAnalysis` 排除 portfolio，回應時才補入。
2. PLAN 型別把 modelVersion 定義為實際模型名稱，但第 8 節又禁止環境變數值出現在前端 JSON。實際名稱只留伺服器／快取，Route 回前端的 modelVersion 固定為 `server-managed`。請審查這個公開 API 欄位約定。
3. 快取原列 3 個讀寫 API 不足以實作全站併發安全的 budget，另提供 acquire/release lease、reserve/finish budget；底層 Blobs 細節仍封裝在 cache 模組。
4. HANDOFF 步驟 8 明確把 NEWS-PEOPLE.md 的文案補充留給 Claude。本輪沒有改寫該文件；請補上 explicit／inferred 候選邊界及「目前關鍵字命中不等於人物發言事實」的說明。原文件「沒有測試」亦已過時。

## 操作限制與待人工驗收

- 本機缺少 OPENAI_API_KEY。需要設定後抽查至少 5 則真實新聞：繁中、推論依據、無目標價或肯定式漲跌預測，並檢查成功結果的桌機／手機視覺。
- Netlify 連線與跨冷啟動 cache 必須在日後獲准部署後驗收。單元測試使用假的 Blobs client，不能當成線上驗收。
- Persistent cache 故障時依規格降級為 process memory；此時跨不同 function instances 的去重／全站額度保證也隨之降級，只能保證各 process 內。恢復連線時保守合併本機額度，可能少給額度。若要求服務中斷時仍有嚴格全站成本上限，需改為協調失敗就拒絕新 AI 分析，請另確認此政策。
- process 意外終止時，未完成的額度預留保留到該日結束，保守避免不確定的已計費呼叫被再次放行。只計成功分析次數不等於精確的 OpenAI 帳單上限。
- 成功快取有 14 天 TTL；失敗 15 分鐘後才會重試。Blobs 故障／本機重新啟動、TTL 到期或換模型／schema 後可能重新分析，不是永久恰好一次。
- 只分析 RSS 標題／摘要，不抓付費全文；原本的人物模擬時間軸與預寫 AI 摘要保留，不在本輪替換。

## Netlify 人工設定

在專案設定的 Environment variables 新增以下值，供 Functions 使用；若帳號不能選 scope，保留預設 all scopes。勿使用 NEXT_PUBLIC_，勿寫入 netlify.toml 或 Git。

| 名稱 | 設定 |
|---|---|
| OPENAI_API_KEY | 有 API 用量權限的 OpenAI project key；僅新聞 AI 分析需要 |
| NEWS_AI_MODEL | 選填，預設 `gpt-4.1-mini`，需支援 Chat Completions strict JSON Schema |
| NEWS_AI_DAILY_LIMIT | 選填，預設 50；0 停止新分析但仍可讀既有快取；無效值同樣停止新分析 |

設定所需 deploy context（例如 Production），之後在獲准部署時讓新環境設定生效。本輪不操作線上設定或部署。Blobs 在 Netlify 上使用平台提供的 context；本機缺少 context 自動走記憶體。

參考：[OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)、[Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)、[Netlify 環境變數與 Functions scope](https://docs.netlify.com/build/environment-variables/overview/)。

可以交回 Claude 做程式碼 REVIEW.md 審查，但不可標記所有真實 API／production 人工驗收已完成。
