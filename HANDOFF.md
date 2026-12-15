# 2026-12-15 狀態

## 已上線功能

| 合併紀錄 | 使用者可見的變更 |
| --- | --- |
| #2 `1f8fde9` | 個人持股與觀察清單儲存在使用者目前瀏覽器的 localStorage。 |
| #3 `321c985` | 首頁隱藏過時的 AI 市場摘要、近期重大事件與櫃買指數，更新行情延遲提示。 |
| #4 `eed9a21` | 新聞 AI 分析取得市場結果後，在瀏覽器對照個人持股與觀察清單，取代伺服器的示範投組結果。分析請求不含個人資料。 |
| #5 `78f6cda` | 0050 前 10 大成分股均可加入持股與觀察清單，也支援行情查詢與新聞別名比對。 |
| #6 `4d3b812` | 持有 0050 時，新聞命中快照成分股會顯示「透過 0050 的間接影響」。瀏覽器以持有股數及現有行情估算曝險金額，沒有行情時省略金額。 |

[0050 快照](lib/data/yuanta0050.ts) 採用[元大投信「基金權重－股票」](https://www.yuantaetfs.com/product/detail/0050/ratio) 2026-12-14 交易資料，僅涵蓋前 10 大，合計佔基金淨資產 79.24%。快照超過 45 天會顯示更新提示。未命中快照不代表沒有間接影響。

## Netlify 正式站設定

以下環境變數須供正式站 Functions 使用。設定方式見[正式站檢查清單](docs/PRODUCTION_SMOKE_CHECKLIST.md)。

- `NEWS_BLOB_STORE_SCOPE` 在正式站設為 `site`。Deploy Preview 和分支部署設為 `deploy`，避免與正式站共用快取及額度。
- `NEWS_AI_DAILY_LIMIT` 必須為正整數。空白、零或無效值會停用新分析。
- `OPENAI_API_KEY` 供伺服器呼叫 OpenAI。未設定時仍可閱讀新聞，但無法產生新的 AI 分析。

## 凍結範圍

依衝刺規則保留 SEC（含 Form 4）、PostgreSQL 正式部署、local-bootstrap 與 Windows 底層相關檔案，除非直接造成部署失敗，否則不修改或擴充。新聞頁與 dashboard 的「投資組合影響・曝險路徑」區塊維持隱藏，保留元件及 API。此限制不影響已上線的 0050 間接影響小節。

## 已知問題

- Windows 工作區的兩份 002 遷移 SQL 可能分別使用 CRLF 與 LF，造成 `migrationSqlSafety.test.ts` 的逐字比對失敗。
- 部分畫面說明文字已過時，可能與目前功能不一致。
- 台股價格只顯示整數，無法看見小數部分。

---

**以下舊內容為歷史紀錄，不是待執行需求。即使舊段落標示「最新狀態」，目前任務仍以使用者當次指令為準。**

# HANDOFF：Phase 2B「AI 新聞影響分析」實作

## 2026-09-16：人工驗收後最終收尾（最新狀態）

### 人工驗收紀錄與證據範圍

使用者已回報完成 5 篇不同真實 RSS 新聞的瀏覽器人工測試；先前 Codex 已從既有 server log 確認以下 5 個 ID 的 POST 均回傳 HTTP 200：`rss-1dlexz0`、`rss-110aag6`、`rss-14jm4ul`、`rss-68z7em`、`rss-16ph6e7`。

本次使用者進一步確認其中一篇：Network 有完整 analysis JSON，包含 inferredSymbols、relatedTopics、eventType、impactDirection、impactLevel、conclusion、reasoning、analyzedAt、portfolio、affectedHoldings、portfolioConclusion；portfolio 辨識目前持股 2330 並回傳 shares、avgCost、buyDate，前端顯示一般市場影響及「與我的投資組合」。以上記錄為**使用者實測證據**，不是 Codex 本輪重新呼叫 API 的結果。

依程式，持股仍為 mockPortfolioRepository 的示範資料；2330 持股欄位由本地 repository 與集合交集產生，不送 GPT。Codex 未取得五篇完整 JSON，不宣稱已獨立逐篇覆核 explicit/inferred 語意、人物發言歸因或 OpenAI 新呼叫用量。本輪未新增分析請求。

使用者先前確認 Claude Final Review：H1 CLOSED、Phase 2B PASS、BLOCKER/HIGH/MEDIUM 均為 0；本節取代下方歷史紀錄的「待 Claude 覆核」。

### 本輪實際驗證

| 檢查 | 本輪結果 |
|---|---|
| `pnpm run typecheck` | PASS，exit 0 |
| `pnpm test` | PASS，104/104，0 failed/skipped/cancelled，exit 0 |
| `pnpm run build` | PASS，Next.js 16.3.4，exit 0；所有既有路由與 analysis route 建置成功 |
| Lint | 未實際執行：專案沒有 lint script、ESLint dependency 或設定；不以 build 取代 lint，也未為此安裝／修改套件 |
| `git diff --check` | PASS，僅既有 LF/CRLF 提示 |
| 金鑰排除 | `.env.local` 命中 `.gitignore` 的 `.env*`，未被追蹤；tracked env 檔僅 `.env.example`，OPENAI_API_KEY 空白 |
| 秘密與 bundle 掃描 | 可提交檔案未命中常見 OpenAI secret key 格式；`.next/static` 未命中該格式、OPENAI_API_KEY 或 api.openai.com；未讀取實際金鑰比對，這是有限模式掃描而非全面秘密保證 |

### 實際差異整理

目前 Git 差異包含尚未 commit 的 Phase 2A 與 Phase 2B，不應將所有差異都歸為本輪修改。

- Phase 2B 核心新增：`lib/types/newsAnalysis.ts`、`lib/data/newsTopics.ts`、`lib/calculations/newsRelevance.ts`、`lib/services/ai/newsAnalysisProvider.ts`、`lib/services/ai/newsAnalysisCache.ts`、`lib/services/newsAnalysisService.ts`、`app/api/news/[id]/analysis/route.ts`、`components/dashboard/NewsAIAnalysisPanel.tsx`、`lib/utils/newsAnalysisValidation.ts`。
- Phase 2B 整合：`components/ui/common.tsx` 掛入 lazy panel，`app/globals.css` 新增獨立 AI 樣式，Dashboard/layout 文案區分預寫摘要與真實分析；`.env.example` 加入 server-only 設定，package/lock 加入 Blobs、完整測試指令，`scripts/test-server-only.mjs` 支援測試。
- Phase 2B 測試：newsRelevance、newsAnalysisCache、newsAnalysisProvider、newsAnalysisService、newsAnalysisValidation（含重試入口與 request/SSR 驗證）。
- 保留的 Phase 2A 差異：RSS parser/provider、newsService/fallback、textMatch、人物與標的 aliases、NewsList 來源／時間／連結／tag、首頁新聞區塊及相關型別／測試。
- 已存在的 `dev` script 為 `next dev --webpack --hostname 0.0.0.0`，本輪沒有調整。未變更 Next.js、Tailwind、PostCSS、webpack 或任何套件版本。
- 本輪唯一主動編輯為 `HANDOFF.md`。開始時 next-env.d.ts 指向 `.next/dev/types`，production build 自動改回 `.next/types`，建置後與 HEAD 無差異，未手動修改。
- 最終 git status：13 個 tracked modified、22 個 untracked 項目（含目錄摘要）；無 staged changes，未 commit/push/deploy。`.claude/settings.local.json` 等既有本機設定保留，日後提交時需明確選擇範圍。

### Netlify 環境變數與部署驗收待辦

在 Netlify 對應部署 context 的環境變數設定中，將下列值提供給 server Functions 執行環境；不加 NEXT_PUBLIC_ 前綴、不寫入 Git：

| 名稱 | 設定 |
|---|---|
| OPENAI_API_KEY | 必填，使用者於 Netlify 私下設定 |
| NEWS_AI_MODEL | 選填，預設 gpt-4.1-mini；可明確設定相同值 |
| NEWS_AI_DAILY_LIMIT | 選填，預設 50；驗收可設 5，表示台北日成功分析上限，0/無效值停用新分析 |

目前不需額外 base URL、organization/project ID 或手動加入 NETLIFY_BLOBS_*。Netlify Blobs 使用平台執行 context；實際是否可用需部署後驗證。`netlify.toml` 已有 Node 24、pnpm 11.19.0、build command `pnpm run build`、publish `.next`。

### 狀態與已知限制

**可以進入 Netlify 部署驗收準備；尚未完成 production 上線驗收。** 本輪未發現新的 TypeScript/test/build 阻擋，lint 狀態為未配置／未執行。

- `Persistent cache unavailable; using process memory`：本機可接受；只保證單 process 快取／額度，重啟會消失。Netlify 測試部署後必須驗證 Blobs 跨 request、冷啟動／重新部署與額度共享；若持續降級，先解決再正式上線。
- `MaxListenersExceededWarning`：保留為已知 development warning；沒有為消除警告修改程式。本輪 production build 未出現此警告；若日後影響記憶體或請求可靠性再優先調查，並非宣稱已修復。
- 真實金鑰／模型權限／額度、線上頁面與 API、秘密不出现在 client 回應及 bundle、快取防重複扣費，都仍需 Netlify 環境驗收。
- 沒有 per-user/per-IP 節流，持股仍是示範資料；沿用已接受範圍。五篇逐篇語意的独立覆核與新呼叫用量證據未由本輪補齊。

---

## 第二輪 Final Review 後：H1 完整修正

本節為最新狀態，取代下方歷史紀錄中「合法 unavailable 必須重新整理才能請求」的限制描述。

- **H1：CLOSED（Codex 修正與測試完成，待 Claude 覆核）**。重試按鈕改為 `(failed || result?.status==='unavailable') && onRetry`；client 失敗及 HTTP 200 + unavailable 均可手動重試，成功狀態不顯示。沿用既有 loading disabled、busy ref 與 requestAnalysis，不改 API、cache、dedupe、in-flight、daily limit、fallback 或 Phase 2A RSS。
- 依 Final Review 建議補充白話提示：近期分析失敗時，15 分鐘內重試可能仍顯示相同結果，每日上限仍適用。按重試不代表繞過快取或強制呼叫 GPT。
- **僅修改 3 個檔案**：`components/dashboard/NewsAIAnalysisPanel.tsx`、`lib/utils/newsAnalysisValidation.test.ts`、`HANDOFF.md`。
- 測試：保留 failed 可重試案例並移除舊的 unavailable 不顯示按鈕斷言；新增成功不顯示重試、HTTP 200 unavailable（provider 失敗／每日額度滿）經 requester 正常回傳後顯示重試、缺少 onRetry 不顯示及 loading 停用按鈕等 3 項測試。淨增加 3 項。
- **本輪實際執行**：`pnpm run typecheck` exit 0；`pnpm test` **104/104 通過**，0 failed/skipped/cancelled；`pnpm run build` **exit 0**，Next.js 16.3.4 production build 成功。這些為本次執行結果，並非引用上一輪 101 項結果。
- 依第二輪 Final Review，原 M1/M3/L3 已關閉；本輪修正剩餘 H1 後，目前沒有已知未解決的 BLOCKER / HIGH / MEDIUM 程式問題，最終審查狀態由 Claude 覆核。真實 GPT 內容抽查、Netlify 持久快取人工驗收及既有文件待辦仍保留，不代表正式上線驗收已完成。
- 保留工作目錄既有未提交修改；沒有 commit、push 或 deploy。本輪以 requester + SSR 測試驗證 UI 條件，未另外執行瀏覽器人工驗收。

---

## 2026-09-15 Codex：REVIEW.md 收尾修正交回

本節記錄本輪實際修改與驗證；下方原始交接規格保留。此次僅處理 H1、M1、M3 與低風險 L3，保留開始時所有尚未提交的 Phase 2A / Phase 2B 修改。沒有 commit、push 或 deploy，等待 Claude 再次 Review。

### 修正內容

- **H1**：前端網路失敗、45 秒逾時、HTTP 失敗或不合法 JSON 回應後，AI 面板顯示「重試 AI 分析」。按鈕呼叫原本的 `requestAnalysis`，不加 force / bypass 參數；同步 `busy` ref 防止 React 更新前的重複點擊。重試時清除失敗提示並顯示 loading。既有 pending Map 在 finally 清除，因此失敗後能再請求，併發重試仍共用一個請求。成功或收到合法 unavailable 回應後，收合再展開仍沿用面板內結果。
- **可理解的失敗狀態**：前端失敗明示「連線失敗或等待逾時，請稍後按『重試』。原始新聞仍可閱讀。」保留免責聲明及整篇新聞。伺服器 unavailable 仍使用原本白話原因；不新增自動重試，也不繞過 15 分鐘失敗快取、每日額度或 lease。
- **M1**：REVIEW 的 M1 是 Blobs 故障期間每日額度退化的限制。本輪依使用者保留 fallback、不要擴大範圍的要求，採建議 **(a)**：在快取層註解與既有單次警告中明確標註 **daily limit is per-instance, not per-app**。不改成拒絕新分析政策，不改任何 cache / budget 演算法。
- **M3**：增加持股與 watchlist 同時命中的優先順序，以及 `^TWII` 特殊字元、explicit / inferred 重複聯集的測試，鎖住 `affectedHoldings`、`symbolRelation` 與文案的一致性；未更動關聯 production 邏輯。
- **L3 已處理**：無效 `NEWS_AI_DAILY_LIMIT` 仍 fail closed 為 0，另加入每 process 一次的 server warning，提示檢查設定，不輸出原始環境變數值。
- **M2 / L1 / L2**：未額外修改 production code；文件同步仍留給 Claude。

### 本輪修改的檔案（不是整個未提交工作目錄的清單）

1. `components/dashboard/NewsAIAnalysisPanel.tsx`：失敗重試、同步忙碌鎖與白話提示；匯出既有 requester 供測試。
2. `lib/services/ai/newsAnalysisCache.ts`：M1 註解與診斷訊息。
3. `lib/services/newsAnalysisService.ts`：L3 無效設定單次警告。
4. `lib/calculations/newsRelevance.test.ts`：新增 2 項 M3 測試。
5. `lib/utils/newsAnalysisValidation.test.ts`：新增 3 項 H1 測試（失敗 UI 重試入口；網路／逾時後恢復與併發去重；HTTP／JSON／錯誤 newsId 後恢復且無 bypass 參數）。
6. `lib/services/newsAnalysisService.test.ts`：擴充既有每日額度設定測試，驗證無效值只警告一次、不洩漏值，並補超過安全整數範圍案例。
7. `HANDOFF.md`：本輪交回紀錄。

### 實際驗證結果

| 指令／檢查 | 結果 |
|---|---|
| `pnpm run typecheck` | 通過，exit 0；production build 後再次執行也通過 |
| `pnpm test` | **101 / 101 通過**，0 failed / skipped / cancelled；原 96 項保留，新增 5 項，另擴充 1 項 |
| `pnpm run build` | **通過，exit 0**；Next.js 16.3.4 production build，含動態 `/api/news/[id]/analysis`、`/dashboard`、`/stock/[symbol]` |
| `git diff --check` | 通過；只有既有 LF/CRLF 換行提示 |

第一次 sandbox 測試啟動遇到 Windows `uv_os_get_passwd ENOMEM`，尚未進入測試；使用正常本機執行環境重跑後得到上述 101 項通過結果。並非略過失敗案例。

使用本機 **production server** 驗證：首頁真實 RSS 列表載入後，暫停本機 server 再展開 AI，確認新聞仍在、連線失敗提示及重試按鈕正常；恢復 server 後按重試，不重新整理即可取得合法 unavailable 回應。收合／再展開保留結果。首頁與 `/stock/NVDA` 的原文連結均保留 `target="_blank" rel="noopener noreferrer"`，NVDA 關聯 tag 保留；手機設定寬度 375 時兩頁 `scrollWidth === clientWidth`，未發現水平溢出，也檢查桌機畫面。AI 成功內容與人物／股票連結由既有 SSR 測試驗證，本輪真實 GPT 成功內容未驗收。

既有 RSS parser、來源失敗／過期 fallback、人物別名、股票關聯、provider 候選邊界、成功／失敗快取 TTL、同 process 與跨 adapter lease 去重、每日預留額度／跨日、持股資料不送 GPT 等測試全部通過。本輪未修改 RSS、新聞 service、NewsList、Dashboard／個股頁或 CSS 的既有功能。

### Git 與已知限制

- `git status --short` 仍為開始時的 **13 個 tracked modified 與 22 個 untracked 項目（含目錄摘要）**；本輪修改的程式檔原本即為 untracked。沒有 staged changes、刪檔、commit、push 或部署；`.claude/settings.local.json` 等既有檔案未觸碰。
- Blobs 故障時每日額度只在各 process / instance 有效，無法保證全站總額；本輪以註解及 log 明示，沒有偷偷改變 fallback 政策。
- 沒有 per-user / per-IP 節流（M2），保留既有範圍。
- 前端 transport failure 可以手動重試；合法 unavailable 回應仍保留於面板，重新載入頁面後才會再請求，伺服器短 TTL 快取仍生效。沒有背景自動重试。
- 真實 GPT 至少 5 則內容品質抽查、Netlify Blobs 跨冷啟動／重新部署與線上金鑰驗收仍未完成；本輪沒有部署。
- `NEWS-PEOPLE.md` 的 L1 文件補完與 `PHASE-2B-PLAN.md` 的 L2 modelVersion 語意同步仍由 Claude 處理。

**收尾狀態：可以交回 Claude 再次審查；上述人工驗收限制不代表已完成正式上線驗收。**

---

> 依 AGENTS.md 流程，本文件由 Claude（設計/審查代理）撰寫，交給 Codex（實作代理）執行。
> Claude 不直接修改程式原始碼與測試檔，只在此定義需求；請 Codex 依本文件實作，完成後由 Claude 依 REVIEW.md 流程檢查。
> 完整規格見 `PHASE-2B-PLAN.md`（含現況分析、三項決策確認、需求 A–G、架構圖、資料模型、prompt 設計、快取設計）——本文件是從那份規格轉成可執行的實作交接，若本文件與 `PHASE-2B-PLAN.md` 有任何出入，以 `PHASE-2B-PLAN.md` 為準並回報 Claude 確認，不要自行判斷取捨。
> Phase 2A（真實新聞來源 + NewsList 展示）已完成並在 production 驗證過，本次是在其上疊加 AI 分析層，**不重新設計 Phase 2A 已有的東西**。

## 背景與三項已確認決策

1. **快取**：Netlify Blobs 作為 persistent cache，記憶體 Map 作為 fallback。Persistent cache 不可用時，绝不能影響新聞本身的正常顯示——新聞抓取／顯示（`newsService.getNews()`）與 AI 分析快取是兩條完全獨立的程式路徑，後者的任何失敗只能降級 AI 分析功能本身。
2. **UI 視覺語意**：AI 分析（bullish/bearish/neutral/uncertain）用**全新、獨立**的 class／視覺系統，不可沿用現有「紅漲綠跌」的 `.up`/`.down`（那是給股價漲跌用的），避免使用者把 AI 情緒判斷誤認成實際市場漲跌。
3. **成本控制**：Lazy / on-demand。Dashboard／個股頁載入新聞時完全不呼叫 GPT；只有使用者點擊展開「AI 影響分析」才觸發分析；分析完成後立刻寫入 persistent cache，之後任何人再次查看同一篇新聞一律吃 cache，不重新呼叫 GPT。

## 實作順序（請依序完成，每一步做完先跑對應測試再進下一步，不要一次全寫完才測）

### 步驟 1：型別與受控詞彙表（無外部依賴，最先做）

新增：
- `lib/types/newsAnalysis.ts` — 完整型別定義，內容比照 `PHASE-2B-PLAN.md` 第 3 節：
  - `ImpactDirection`（含 `uncertain`）、`ImpactLevel`、`NewsEventType`（9 種 + `other`）、`PortfolioRelevance`、`NewsAnalysisStatus`
  - `MarketImpactAnalysis`（第一層：`explicitlyMentionedSymbols`、`inferredSymbols`、`relatedPersonIds`、`relatedTopics`、`eventType`、`impactDirection`、`impactLevel`、`conclusion`、`reasoning`）
  - `PortfolioImpactAnalysis`（第二層：`portfolioRelevance`、`affectedHoldings`、`portfolioConclusion`）
  - `NewsAIAnalysis`（外層容器：`newsId`、`status`、`schemaVersion`、`modelVersion`、`market: MarketImpactAnalysis | null`、`portfolio: PortfolioImpactAnalysis | null`、`disclaimer`、`analyzedAt`、`unavailableReason?`）
  - **重要**：`market` 是「一般市場影響」，`portfolio` 是「我的投資組合影響」，兩者是分開的物件，不要合併成一層——這是需求 A 的核心，UI 與呼叫端都要維持這個分離，不能因為方便就把兩層欄位攤平混在一起。
  - **重要**：`explicitlyMentionedSymbols` 與 `inferredSymbols` 必須是兩個獨立陣列且不重複（需求 B），不要合併成一個 `relatedSymbols` 陣列再用旗標區分。
- `lib/data/newsTopics.ts` — `NEWS_TOPICS` 常數陣列（14 個詞彙，見 `PHASE-2B-PLAN.md` 第 3 節）。

無測試（純型別/常數），typecheck 通過即可進下一步。

### 步驟 2：投資組合關聯純函式（不依賴 GPT，可獨立開發測試）

新增 `lib/calculations/newsRelevance.ts`：
- `computeNewsPortfolioImpact(symbols: string[], holdings: Holding[], watchlist: string[]): PortfolioImpactAnalysis`
  - `symbols` 傳入時是 `explicitlyMentionedSymbols` 與 `inferredSymbols` 的聯集。
  - `portfolioRelevance`：`direct`（symbols 命中任一 `holdings[].symbol`）／`indirect`（沒有命中持股但命中 `watchlist`）／`none`（都沒命中）。邏輯重用 `lib/utils/relevance.ts` 的 `isRelevantToUser`/`symbolRelation` 風格，不要重寫一套新的比對規則。
  - `affectedHoldings`：`relevance !== 'none'` 時列出 `holdings` 中 `symbol` 有命中的項目；`relevance === 'none'` 時是空陣列。
  - `portfolioConclusion`：**本地模板字串**（不是 GPT 生成），組合 `impactDirection`/`impactLevel`（由呼叫端傳入或作為參數之一）與 `affectedHoldings`/`relevance` 拼出一句繁中描述，例如「你持有 0050、2330，這則新聞屬於{方向文字}的{程度文字}影響，與你的持股為{直接/間接}相關」；`relevance === 'none'` 時用「與你目前的持股／觀察清單無直接關聯」之類的句子。函式簽名可以是 `computeNewsPortfolioImpact(market: {explicitlyMentionedSymbols, inferredSymbols, impactDirection, impactLevel}, holdings, watchlist): PortfolioImpactAnalysis`，內部自行組出 symbols 聯集與文案。
  - **不可以**在這個函式裡呼叫任何網路請求或 GPT，純函式、同步、可測試。

測試：`lib/calculations/newsRelevance.test.ts`
- 持股命中 → `direct`，`affectedHoldings` 內容正確。
- 只有觀察清單命中（無持股命中）→ `indirect`。
- 都沒命中 → `none`，`affectedHoldings` 為空陣列。
- `explicitlyMentionedSymbols`/`inferredSymbols` 其中一個命中即可判斷為相關（聯集邏輯）。
- `portfolioConclusion` 在三種 relevance 下都產生非空字串，且 `none` 時的文案不能讓人誤以為有關聯。

跑 `pnpm test`（此階段只需這個新測試檔通過＋既有測試不壞掉）。

### 步驟 3：快取層（Netlify Blobs + 記憶體 fallback）

新增 `lib/services/ai/newsAnalysisCache.ts`：
- 快取鍵組合函式：`buildCacheKey(newsId, schemaVersion, modelVersion): string`，格式 `{newsId}:{schemaVersion}:{modelVersion}`。
- `getCachedAnalysis(key: string): Promise<NewsAIAnalysis | null>`：先試 Netlify Blobs（`@netlify/blobs`）讀取，**讀取拋出例外時 catch 起來，改查記憶體 Map，不得往外拋出**；都沒有回傳 `null`。
- `setCachedAnalysis(key: string, value: NewsAIAnalysis, ttlSeconds: number): Promise<void>`：寫記憶體 Map（永遠成功，作為最低保底），再嘗試寫 Netlify Blobs（**寫入失敗只記 log，不拋出、不影響呼叫端**）。
- `status:'ok'` 用長 TTL（例如 14 天），`status:'unavailable'` 用短 TTL（例如 15 分鐘）——TTL 由呼叫端（`newsAnalysisService`）決定並傳入，這個檔案本身不寫死。
- 需要新增 `@netlify/blobs` 依賴（`package.json`）——這是本次唯一新增的第三方套件，其餘全用專案既有的 fetch/Next.js 能力。
- 本機開發（`pnpm run dev`）沒有 Netlify Blobs context 時，`@netlify/blobs` 的呼叫應該要能被偵測並自動走記憶體 fallback，不要讓本機開發直接噴錯；若 `@netlify/blobs` 在非 Netlify 環境呼叫會拋出，一律用 try/catch 包住視為「這次當記憶體 cache 用」。

測試：`lib/services/ai/newsAnalysisCache.test.ts`
- 記憶體 fallback 單獨測試：mock Blobs client 讀寫都拋出例外 → `getCachedAnalysis`/`setCachedAnalysis` 都不拋出，且寫入後同 process 內能再讀到（走記憶體那層）。
- 快取鍵：`newsId`/`schemaVersion`/`modelVersion` 任一不同，組出的 key 不同。
- 正常情境（mock Blobs 成功）：寫入後能讀回一致的內容。

跑 `pnpm test`。

### 步驟 4：GPT 呼叫層（provider）

新增 `lib/services/ai/newsAnalysisProvider.ts`（檔案開頭 `import 'server-only'`）：
- 讀取 `process.env.OPENAI_API_KEY`（必填，缺少時直接視為呼叫失敗，不要噴出包含金鑰相關的錯誤訊息細節給呼叫端）、`process.env.NEWS_AI_MODEL`（未設定時用程式內建保守預設值，例如目前最便宜可用的模型，寫成一個常數方便之後調整）。
- `analyzeNews(item: NewsItem, candidatePersons: {id,name,title,organization}[], allTrackedSymbols: string[]): Promise<MarketImpactAnalysis>`：
  - 組 prompt（見 `PHASE-2B-PLAN.md` 第 5 節的 system prompt 要點與欄位限制原文，逐條落實，包含**明確禁止斷言未來漲跌**、`explicitlyMentionedSymbols` 只能選自 `item.relatedSymbols`、`inferredSymbols` 只能選自 `allTrackedSymbols`、`relatedPersonIds` 只能選自 `item.relatedPersonIds`、`impactDirection` 允許 `uncertain`）。
  - 呼叫 OpenAI，用 structured output（`response_format: json_schema`, `strict:true`），schema 用 enum 鎖住上述候選集合與所有列舉型欄位。
  - 逾時設定（比照 `realNewsProvider.ts` 的 `AbortSignal.timeout(...)` 風格，例如 8-15 秒）。
  - **收到回應後做二次防禦性過濾**：`explicitlyMentionedSymbols`、`inferredSymbols`、`relatedPersonIds` 都要再用程式碼確認落在允許範圍內，任何逾越直接從陣列中濾掉（不是整批判定失敗）；`inferredSymbols` 與 `explicitlyMentionedSymbols` 有重疊時，從 `inferredSymbols` 移除重疊項目。
  - JSON 解析失敗、必要欄位缺漏、HTTP 非 2xx、逾時 → 拋出一個明確的 Error，讓呼叫端（`newsAnalysisService`）決定怎麼轉成 `status:'unavailable'`，這個檔案本身不處理 fallback 文案。

測試：`lib/services/ai/newsAnalysisProvider.test.ts`
- 用假的 `fetcher`（比照 `realNewsProvider.test.ts` 的 mock 手法）驗證：
  - 成功情境：回傳合法 JSON，欄位都在允許範圍內 → 正確組成 `MarketImpactAnalysis`。
  - GPT 想塞候選外的 `explicitlyMentionedSymbols`/`inferredSymbols`/`relatedPersonIds` → 被過濾掉，不拋出整批失敗。
  - `inferredSymbols` 與 `explicitlyMentionedSymbols` 有重疊 → 從 `inferredSymbols` 移除。
  - HTTP 非 2xx、逾時、JSON 格式錯誤、缺必要欄位 → 都拋出 Error（不是回傳看起來正常但內容是空的物件）。
  - `impactDirection` 為 `uncertain` 時能正確通過（不是被當成不合法值擋掉）。

跑 `pnpm test`。

### 步驟 5：服務層整合（cache + provider + 每日上限）

新增 `lib/services/newsAnalysisService.ts`（`import 'server-only'`）：
- `schemaVersion` 常數（例如 `'v1'`）寫在這個檔案或 `newsAnalysis.ts` 裡。
- `getOrCreateAnalysis(item: NewsItem, holdings: Holding[], watchlist: string[]): Promise<NewsAIAnalysis>`：
  1. 算快取鍵，查 `getCachedAnalysis`；命中 → 直接回傳（**不呼叫 GPT**）。
  2. 沒命中 → 檢查每日呼叫上限（見下方「每日上限」），超過 → 組一個 `status:'unavailable'`、`unavailableReason:'今日 AI 分析次數已達上限'` 的結果，寫短 TTL 快取，回傳，不呼叫 provider。
  3. 通過 → 呼叫 `newsAnalysisProvider.analyzeNews(...)`；成功 → 用 `computeNewsPortfolioImpact` 算出 `portfolio` 層 → 組成完整 `NewsAIAnalysis`（`status:'ok'`）→ 寫長 TTL 快取 → 回傳。
  4. Provider 拋出例外 → 組 `status:'unavailable'`、`unavailableReason` 用白話文字（例如「AI 分析暫時無法使用，請稍後再試」，不要把原始錯誤訊息或 API 回應內容洩漏出來）→ 寫短 TTL 快取 → 回傳。
  5. 這個函式**永遠不拋出例外**，任何內部失敗都要被轉成 `status:'unavailable'` 的正常回傳值——呼叫端（Route Handler）不需要 catch 這個函式也能安全運作，但仍建議 Route Handler 外層再包一層 try/catch 作為最後防線。
- 每日上限：讀 `process.env.NEWS_AI_DAILY_LIMIT`（未設定時用保守預設值，例如 50），用快取層存一個 `budget:YYYY-MM-DD` 計數器（成功呼叫 provider 才 +1），超過就不再呼叫。

測試：`lib/services/newsAnalysisService.test.ts`
- 同一個 `item`（同 id）呼叫兩次 `getOrCreateAnalysis` → 底層 provider 的 mock 只被呼叫一次（第二次吃快取）。
- Provider mock 拋出例外 → 回傳 `status:'unavailable'`，且函式本身不拋出。
- 快取層 mock 讀寫都拋出例外（模擬 Blobs 完全掛掉）→ 整個流程仍能完成並回傳合理結果（退化到記憶體或直接分析一次），不拋出未捕捉例外。
- 把每日上限設成 1，呼叫兩篇不同新聞的分析 → 第二篇直接 `unavailable`，provider 沒被呼叫第二次。
- 回傳的 `NewsAIAnalysis.portfolio` 欄位確實是用 `computeNewsPortfolioImpact` 算出來的（可用 spy/mock 驗證有被呼叫，且傳入的參數裡不包含完整使用者持股以外的多餘資訊）。

跑 `pnpm test`。

### 步驟 6：API Route

新增 `app/api/news/[id]/analysis/route.ts`：
- `POST` handler，**整個 handler 包在 try/catch，永遠回傳 HTTP 200 與合法 JSON body**（`NewsAIAnalysis` 形狀），只有 `id` 參數格式明顯不合法時才考慮回非 200（但仍要回傳簡單的 JSON，不要讓 client 端需要處理多種錯誤語意）。
- 內部呼叫既有 `fetchRealNews()` 取得新聞池找出對應 `NewsItem`；找不到 → 直接組 `status:'unavailable'`、`unavailableReason:'找不到原始新聞內容'` 回傳，不呼叫後續任何服務。
- 找到後呼叫 `portfolioRepository.getHoldings()`、`watchlistRepository.getSymbols()` 取得目前持股/觀察清單，連同 `item` 一起傳給 `newsAnalysisService.getOrCreateAnalysis(item, holdings, watchlist)`，回傳結果。

暫不寫獨立測試檔（Route Handler 的邏輯薄，主要靠步驟 5 的服務層測試涵蓋；如果 Codex 認為值得，可以額外加一個輕量整合測試，但不是必須項）。

### 步驟 7：UI

修改 `components/ui/common.tsx` 的 `NewsList`：
- 在每篇 `<article>` 現有 `tags` 區塊之後，加入新的 Client Component `<NewsAIAnalysisPanel newsId={n.id}/>`。
- **不要更動 `NewsList` 既有的其他渲染邏輯**（Phase 2A 收尾已完成的來源/時間/真實模擬標示/人物標的 tag/可點擊標題全部維持原樣）。

新增 `components/dashboard/NewsAIAnalysisPanel.tsx`（`'use client'`）：
- 用原生 `<details>`/`<summary>`，`<summary>` 文字「AI 影響分析 ▾」。
- 內部維護一個 `useState` 記錄是否已經 fetch 過；`onToggle` 第一次展開（`open === true` 且尚未 fetch 過）才呼叫 `fetch('/api/news/' + encodeURIComponent(newsId) + '/analysis', {method:'POST'})`，**整段包在 try/catch**，網路層例外一律轉成跟 `status:'unavailable'` 一樣的畫面。
- 三種畫面狀態：
  1. **尚未展開**：只顯示 `<summary>「AI 影響分析 ▾」`，不佔額外版面。
  2. **loading**：展開後、資料還沒回來時，顯示簡短文字（例如「分析中…」）。
  3. **結果**（依 `NewsAIAnalysis.status`）：
     - `'ok'`：永遠先顯示「AI 分析，非投資建議」這行文字，然後分兩個小節渲染：
       - 「一般市場影響」：`impactDirection`（🟢利多/🔴利空/🟡中性/⚪不確定，用**新的獨立 class**，例如 `.impact-bullish`/`.impact-bearish`/`.impact-neutral`/`.impact-uncertain`，不可用 `.up`/`.down`）、`impactLevel`（高/中/低）、`explicitlyMentionedSymbols`（標「文中提及」）、`inferredSymbols`（標「AI 推論」，視覺上要跟前者明顯區分，例如不同底色或加註文字，不能讓使用者誤以為是文章寫的）、`relatedPersonIds` 對應人名（查 `peopleRegistry`）、`relatedTopics`、`conclusion`、`reasoning`。
       - 「與我的投資組合」：`portfolioRelevance`（直接相關/間接相關/無關）、`affectedHoldings`（有的話列出 symbol）、`portfolioConclusion`。
       - 最後固定顯示 `disclaimer` 文案。
     - `'unavailable'`：顯示「AI 分析，非投資建議」＋「暫時無法分析」＋ `unavailableReason` 的白話文字，**不顯示任何空白區塊或看起來像壞掉的畫面**。
- 手機/桌機都要能正常顯示，垂直堆疊，不新增 media query 斷點，沿用 `NewsList` 現有的響應式策略。

修改 `app/globals.css`：
- 純新增 `.impact-bullish`/`.impact-bearish`/`.impact-neutral`/`.impact-uncertain` 等樣式（顏色設計避免與 `.up`/`.down` 的紅綠系統混淆，可用不同色相或加上圖示/文字區分），以及 AI 分析區塊需要的排版樣式（例如兩個小節的間距）。**不修改任何既有 class 的定義**。

暫不需要額外的 UI 單元測試（React 元件本專案目前沒有元件測試框架），但**必須**用 `pnpm run dev` 人工檢查：
- Dashboard、個股頁在桌機/手機寬度下，展開/收合「AI 影響分析」不破版。
- 展開一則新聞、確認 loading → 結果的畫面轉換正常。
- 模擬 GPT 失敗（例如暫時把 `OPENAI_API_KEY` 設成無效值，或在 provider 裡臨時強制拋出例外測試後記得改回來）確認顯示「暫時無法分析」且新聞其他部分完全正常。

### 步驟 8：環境變數與文件收尾

- `.env.example` 補上 `NEWS_AI_MODEL=`、`NEWS_AI_DAILY_LIMIT=` 空白欄位與註解（說明用途、未設定時的預設行為），`OPENAI_API_KEY=` 已存在不用重複加。
- `package.json`：新增 `@netlify/blobs` 依賴；`test` script 確認新測試檔都會被跑到（目前是 `tsx --test lib/**/*.test.ts`，新測試檔如果路徑在 `lib/` 底下應該會自動被涵蓋，確認一下不需要額外調整）。
- 完成後在 commit 訊息或交接說明中提醒 Claude：`NEWS-PEOPLE.md` 需要補一段「AI 分析如何使用人物/標的候選清單、explicit vs inferred 的邊界」說明（這段文件工作留給 Claude 做，Codex 不需要動 `NEWS-PEOPLE.md`）。

---

## 新增／修改檔案總表

**新增**：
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
- `app/api/news/[id]/analysis/route.ts`
- `components/dashboard/NewsAIAnalysisPanel.tsx`

**修改**：
- `components/ui/common.tsx`（`NewsList` 內嵌入新元件，其餘不動）
- `app/globals.css`（純新增 `.impact-*` 樣式）
- `.env.example`（補新環境變數註解）
- `package.json`（新增 `@netlify/blobs` 依賴）

## 每階段測試（總覽，對應上面步驟 2-6）

| 階段 | 測試檔 | 重點 |
|---|---|---|
| 投資組合關聯 | `lib/calculations/newsRelevance.test.ts` | direct/indirect/none 三分支、聯集邏輯、模板文案 |
| 快取層 | `lib/services/ai/newsAnalysisCache.test.ts` | Blobs 失敗時退化記憶體、快取鍵組合正確 |
| GPT 呼叫層 | `lib/services/ai/newsAnalysisProvider.test.ts` | 候選邊界防禦性過濾、失敗一律拋 Error、`uncertain` 合法 |
| 服務整合層 | `lib/services/newsAnalysisService.test.ts` | 同 id 只呼叫一次 GPT、每日上限、快取全失敗仍不崩潰、永不拋例外 |

## 不可破壞的既有功能（Preserve 規則）

- Phase 2A 已完成的 `NewsList` 顯示邏輯（來源、時間、真實/模擬標示、fallback 原因、既有的人物/標的 tag、可點擊標題）**全部維持原樣**，只能在既有結構後面「新增」AI 分析區塊，不能修改或刪除既有渲染邏輯。
- `newsService.ts`／`lib/services/news/*`／`lib/data/{peopleRegistry,symbolAliases}.ts` 的既有行為不變，Phase 2B 只讀取這些模組匯出的資料/函式，不修改它們的邏輯。
- `lib/utils/relevance.ts` 的既有函式與 `PersonCard` 等既有用法不變；`newsRelevance.ts` 是新檔案，不是改寫 `relevance.ts`。
- 既有測試（`portfolioMath.test.ts`、`yahooMarketProvider.test.ts`、Phase 2A 的 `rssParser.test.ts`/`textMatch.test.ts`/`realNewsProvider.test.ts`/`newsService.test.ts`）必須全部維持通過，不能為了 Phase 2B 而改動這些檔案的斷言或刪減案例。
- `.up`/`.down` 及其他既有 CSS class 的定義不能被修改（決策 2）。
- 使用者持股/觀察清單資料**任何情況下都不能出現在送給 OpenAI 的請求內容裡**——這是驗收時會被檢查的硬性規則，不是建議。
- `OPENAI_API_KEY` 不能出現在任何 Client Component、任何回傳給前端的 JSON、任何 build 產物（client bundle）裡。

## Environment Variables

| 變數 | 用途 | 必填 | 備註 |
|---|---|---|---|
| `OPENAI_API_KEY` | 呼叫 OpenAI API | 是 | 只在 `lib/services/ai/newsAnalysisProvider.ts` 讀取；只在 Netlify 環境變數介面設定，不進 Git；不得加 `NEXT_PUBLIC_` 前綴 |
| `NEWS_AI_MODEL` | 指定使用的模型名稱 | 否 | 未設定時用程式內建保守預設值（常數形式，方便之後調整） |
| `NEWS_AI_DAILY_LIMIT` | 每日最大 GPT 呼叫次數 | 否 | 未設定時預設 50（可調整），超過即整批回傳 `unavailable` |

`.env.example` 需同步補上後兩者的空白欄位與註解。

## Netlify Blobs Persistent Cache + 記憶體 Fallback（實作要點覆述）

- 新增 `@netlify/blobs` 依賴。
- `newsAnalysisCache.ts` 對外只暴露 `getCachedAnalysis`/`setCachedAnalysis`/`buildCacheKey`，呼叫端（`newsAnalysisService.ts`）不需要知道底層是 Blobs 還是記憶體。
- Blobs 讀寫的任何例外都必須在 `newsAnalysisCache.ts` 內部被捕捉，絕不讓例外傳到呼叫端；記憶體 Map 作為最低限度的保底（至少同一 process 內不重複呼叫 GPT）。
- 這一點在測試（步驟 3、5）與人工驗收（見下方 Netlify 部署驗收）都要覆蓋到「刻意讓 Blobs 失效」的情境。

## Lazy / On-demand GPT（實作要點覆述）

- 新聞列表渲染（`newsService.getNews()` 及其呼叫者）**完全不觸發**任何 AI 分析相關程式碼——這兩條路徑在 import 關係上也應該是分開的，`newsService.ts` 不應該 import 任何 `newsAnalysisService`/`newsAnalysisProvider` 相關模組。
- 只有 `NewsAIAnalysisPanel` 在使用者展開時才發出請求；同一則新聞在同一次瀏覽中重複展開/收合，不重複發請求（前端用 state 記住已取得結果）；跨頁面重新整理或不同使用者展開同一篇，靠 persistent cache 避免重複呼叫 GPT。

## 一般市場影響 vs 我的投資組合影響（分離，實作要點覆述）

- `NewsAIAnalysis.market`（`MarketImpactAnalysis`）與 `NewsAIAnalysis.portfolio`（`PortfolioImpactAnalysis`）是兩個獨立欄位，UI 上也分成「一般市場影響」「與我的投資組合」兩個小節呈現，不要合併成一段文字或攤平成同一層欄位。
- `market` 由 GPT 產生並快取；`portfolio` 由本地規則（`computeNewsPortfolioImpact`）即時算出，**不快取、不送 GPT**，理由是要讓投資組合關聯永遠反映「目前」的持股，且不把使用者財務資料送給第三方 API。

## explicitlyMentionedSymbols vs inferredSymbols（分離，實作要點覆述）

- 兩個獨立陣列，不重複；`explicitlyMentionedSymbols` 候選範圍是該篇 `NewsItem.relatedSymbols`（Phase 2A 關鍵字命中），`inferredSymbols` 候選範圍是目前追蹤的完整標的清單（`symbolAliases` 的 key，10 檔）。
- UI 上兩者要有明顯的視覺區分（例如標籤文字「文中提及」vs「AI 推論」），不能讓使用者以為 `inferredSymbols` 是文章實際寫的內容。

## AI 分析失敗不得影響新聞正常顯示（實作要點覆述）

- `newsAnalysisService.getOrCreateAnalysis` 永不拋出例外（步驟 5）。
- API Route 整段 try/catch，永遠回傳合法 JSON（步驟 6）。
- `NewsAIAnalysisPanel` 的 fetch 呼叫本身也包 try/catch（步驟 7）。
- 三層防線疊加：即使前兩層都不小心漏掉某個例外，第三層的 Client Component try/catch 仍能保底，確保最壞情況也只是「AI 影響分析」這個展開區塊顯示暫無分析，`NewsList` 其餘部分與整個頁面完全不受影響。

## AI 分析非投資建議（實作要點覆述）

- 「AI 分析，非投資建議」這行文字在 `NewsAIAnalysisPanel` 展開後**永遠顯示**，不論 `status` 是 `'ok'` 還是 `'unavailable'`。
- `status:'ok'` 時額外顯示 `disclaimer` 欄位的完整文案（固定文字，由 `newsAnalysisService` 組出，不是 GPT 生成）。
- Prompt 明確禁止斷言未來漲跌（步驟 4），這是內容面的把關；UI 的免責聲明是呈現面的把關，兩者都要做，不能只做一邊。

---

## 最終驗證：typecheck / test / build

全部步驟完成後，依序執行並確認全部通過：

```powershell
pnpm run typecheck
pnpm test
pnpm run build
```

`pnpm test` 需包含步驟 2-6 新增的所有測試檔，且既有測試（Phase 2A 與更早的 `portfolioMath.test.ts`/`yahooMarketProvider.test.ts`）不能變成失敗。

## Netlify Production 部署驗收（推送/部署前先確認，部署後再人工檢查一次）

**部署前**（本機）：
- 上述 typecheck/test/build 三項全過。
- 確認 `git diff` 沒有意外改到 Preserve 規則列出的檔案的既有邏輯。
- 確認本機 `pnpm run dev` 手動測過至少 3-5 則真實新聞的「AI 影響分析」展開，畫面正常、內容合理（沒有斷言式的漲跌預測）。

**部署到 Netlify 後**：
1. 在 Netlify 環境變數介面設定 `OPENAI_API_KEY`（必填），視需要設定 `NEWS_AI_MODEL`/`NEWS_AI_DAILY_LIMIT`。
2. 打開線上網址的 `/dashboard`、任一 `/stock/[symbol]`，確認新聞列表本身（Phase 2A 部分）完全正常顯示，不受本次改動影響。
3. 展開一則新聞的「AI 影響分析」，確認能成功產生分析（代表 Netlify Blobs 與 OpenAI API 連線在正式環境都正常）。
4. **重新整理頁面後，再次展開同一則新聞**，確認畫面幾乎立即出現結果（代表吃到 persistent cache，沒有重新呼叫 GPT）——這一步是驗證 Netlify Blobs 真的有跨 request 生效的關鍵步驟，本機開發環境無法完整驗證這件事，必須在 Netlify 上人工確認。
5. 確認 `OPENAI_API_KEY` 沒有出現在瀏覽器開發者工具的任何 Network 回應或頁面原始碼中。
6. 確認新聞抓取來源全部失敗時的既有 fallback 行為（Phase 2A）不受本次改動影響（如果一時無法模擬全部來源失敗，至少確認程式碼層面 `newsService.ts` 完全沒被本次改動觸碰）。

完成以上、且 acceptance criteria（見 `PHASE-2B-PLAN.md` 第 14 節）全部打勾後，回報 Claude 進行 REVIEW.md 檢查。
