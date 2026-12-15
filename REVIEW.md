# Phase 2B Review

> 本文件由 Claude（審查代理）依 AGENTS.md 流程撰寫，僅供審查，**未修改任何 production 原始碼**。

---

## H1 最終複核（第三輪，快速複核，非完整 Review）

> 範圍：僅複核 Codex 針對「Final Review（第二輪覆核）」指出的 H1 殘留問題（重試按鈕未涵蓋 `status==='unavailable'`）所做的最後修正。不重新進行完整 Phase 2B Review。

### 結論：**H1 — ✅ CLOSED**

**本輪異動檔案（經 mtime 與內容核對，確實只有這 3 個檔案，未擴及其他）**：
1. `components/dashboard/NewsAIAnalysisPanel.tsx`
2. `lib/utils/newsAnalysisValidation.test.ts`
3. `HANDOFF.md`（文件記錄，非程式邏輯）

**1. Retry 顯示條件（`NewsAIAnalysisPanel.tsx:56-58`）逐條核對**：

```
{(failed || result?.status==='unavailable') && <p role="status">…</p>}
{(failed || result?.status==='unavailable') && onRetry && <button … disabled={loading} onClick={onRetry}>重試 AI 分析</button>}
```

- `failed` 為真（client 端 throw：斷線/逾時/回應格式不符）→ 顯示 retry。✅
- `result?.status==='unavailable'`（server 回傳 HTTP 200 但 GPT 失敗/上限已滿/查無資料）→ 顯示 retry。✅ ——**這正是上一輪找到的漏洞，現在已修正**。
- 必須有 `onRetry`（`&& onRetry`）才會渲染按鈕，避免無處理常式時誤顯示可點擊按鈕。✅
- `result?.status==='ok'`（成功）→ 兩個條件皆為 false，不顯示 retry。✅
- 額外確認：retry 進行中 `disabled={loading}`，避免連點造成重複 fetch（另有 `busy` ref 做同步鎖，`loadAnalysis()` 第一行 `if(busy.current) return;`）。

**2. 測試是否真的覆蓋 H1（非形式測試）**：讀完 `lib/utils/newsAnalysisValidation.test.ts` 全文，以下測試直接針對本次修正情境，且斷言具體行為而非空泛存在性檢查：
- `'HTTP 200 unavailable response offers retry without a transport failure'`（第 55-68 行）：模擬 server 回傳 `status:200` + `status:'unavailable'`，斷言畫面上出現「重試 AI 分析」按鈕文字、顯示 `unavailableReason`、顯示「15 分鐘內重試可能仍顯示相同結果」提示——**這就是上一輪 Final Review 抓到的確切 repro 情境，測試直接針對它寫**，不是巧合。
- `'successful analysis does not offer retry'`（第 50-53 行）：斷言成功結果的 HTML **不含**「重試 AI 分析」字樣。
- `'retry requires a handler and is disabled while unavailable is loading'`（第 70-77 行）：斷言沒有 `onRetry` 時不顯示按鈕；`loading=true` 時按鈕存在但帶 `disabled=""`。
- `'failed and timed-out requests release pending entries and concurrent retries dedupe'`（第 79-94 行）：直接測 `requestAnalysis()` 函式本身——模擬 `TypeError`／`DOMException('TimeoutError')` 失敗後，client 端 `pending` Map 正確釋放（`finally{pending.delete(newsId)}`），後續重試能重新發出請求且並行呼叫會共用同一個 in-flight Promise（`calls===2`，非 3 次）。
- `'HTTP and malformed response failures can be retried without bypass parameters'`（第 96-109 行）：涵蓋 HTTP 503、非 JSON、`newsId` 不符三種失敗，確認重試時是**同一個 URL、同一組參數**重新呼叫，不需要繞過任何機制。

這些測試斷言具體 DOM 內容與函式行為，不是「render 不噴例外」這種形式測試，判定為**真實覆蓋 H1**。

**3. 是否破壞其他既有行為**：
- **loading 狀態**：`{loading && <p role="status">分析中…</p>}`（第 55 行）未變動；retry 按鈕於 loading 時維持 `disabled`，不影響原本 loading 文案顯示。
- **callback／onRetry 行為**：`onRetry={loadAnalysis}`（第 46 行）直接綁定元件內函式，未新增額外包裝，行為單純。
- **新聞內容保留**：`components/ui/common.tsx` 本輪未被觸碰（mtime 早於本輪），`NewsAIAnalysisPanel` 仍是附加在新聞內容後的獨立 `<details>` 區塊，不影響上方標題/摘要/來源渲染。
- **cache／dedupe／in-flight／daily limit**：`lib/services/newsAnalysisService.ts`、`lib/services/ai/newsAnalysisCache.ts`、`app/api/news/[id]/analysis/route.ts` 本輪 mtime 均早於這次改動（分別為上一輪或更早），**確認未被本輪觸碰**，邏輯與上一輪覆核結果（CLOSED/正常）維持不變。
- **Phase 2A RSS**：`lib/services/newsService.ts`、`lib/services/news/*` 本輪同樣未被觸碰（mtime 最舊）。

**4. Typecheck／Tests／Build（Codex 回報 104/104、typecheck 通過、build 通過）**：

**本輪未重新執行**（環境中仍確認不到 node/npm/pnpm，已按你的指示不再花時間搜尋或嘗試安裝）。以下為間接、非決定性的佐證，明確不等同於「已驗證通過」：
- `.next/BUILD_ID` 與 `.next/server/chunks/ssr/components_dashboard_NewsAIAnalysisPanel_tsx_*.js` 的檔案時間戳（`14:23:40`–`14:23:46`）緊接在 `NewsAIAnalysisPanel.tsx` 原始碼修改時間（`14:23:01`）之後，顯示這份原始碼**曾經被建置過一次**，但這只能佐證「有跑過一次 build」，**不能證明是這次審查認定的最終版本、也不能代表 typecheck 或 test 有跑過**。
- 因此 typecheck／104 tests／production build 三項，本次覆核**維持「Codex 自陳、未經本次覆核」的標註**，與前兩輪一致，不升級為「已驗證」。

### 更新後的 Phase 2B 總結

| 等級 | 數量 |
|---|---|
| BLOCKER | 0 |
| HIGH | 0（H1 已 CLOSED） |
| MEDIUM | 0 |
| LOW | 0（L1/L2 為 Claude 自己的文件待辦，不計入 Codex 交付項） |

**Phase 2B：PASS**（程式碼與測試層級的審查已無待辦項目；唯一保留條件是 typecheck/test/build 尚未經本次審查實機驗證，且兩項 Netlify 人工驗收尚未執行，見下）。

- **是否可以進入真實 OPENAI_API_KEY 驗收**：**可以**。所有程式碼層級問題（H1/M1/M3/L3）皆已確認 CLOSED，可以安全地用真實金鑰做 HANDOFF 要求的「至少 5 則真實新聞抽查」。
- **是否可以進入 Netlify staging／production 驗收**：**尚未直接建議**，原因不是程式碼缺陷，而是兩項客觀前提仍未完成：
  1. `pnpm run typecheck && pnpm test && pnpm run build` 需要在有 node 的環境（開發機或 CI）**實際重新執行一次並取得真實輸出**，本次審查環境始終無法驗證這點。
  2. `PHASE-2B-IMPLEMENTATION.md` 自陳、HANDOFF.md 列為待辦的「Netlify Blobs 跨冷啟動/重新部署」與「線上真實 OPENAI_API_KEY 呼叫」兩項人工驗收，至今三輪審查都尚未執行。
- **下一步建議**：(1) 在有 node/pnpm 的環境跑一次三項指令並記錄真實輸出；(2) 設定真實 `OPENAI_API_KEY` 完成 HANDOFF 要求的人工抽查；(3) 以 staging 環境跑一次 Netlify Blobs 跨冷啟動驗證；(4) 三項都完成後即可正式進入 production 部署評估。這四步都不需要再交回 Codex 做程式碼修正——除非上述驗證過程中發現新問題。

---

## Phase 2B Final Review（第二輪覆核）

> 審查對象：Codex 針對第一輪 REVIEW.md 提出的 H1 / M1 / M3 / L3 所做的收尾修正。本輪逐檔閱讀實際程式碼與測試（非僅閱讀 Codex 的 HANDOFF/自陳報告），並追蹤呼叫鏈以驗證行為，而非只看函式命名或註解。

### 總結

**Phase 2B：CONDITIONAL PASS（有條件通過，但有 1 項 HIGH 尚未真正解決，需再交回 Codex）**

| 等級 | 數量 |
|---|---|
| BLOCKER | 0 |
| HIGH | 1（H1 未完全解決，詳見下方） |
| MEDIUM | 0（原 M1 已妥善緩解並測試涵蓋、原 M3 已補測試關閉） |
| LOW | 0（原 L3 已正確關閉；L1/L2 屬 Claude 自己的文件待辦，非本輪 Codex 範圍，不重複列入計數） |

**這一輪最關鍵的發現**：Codex 回報「斷線後可重新嘗試 AI 分析」，這句話**只在字面上的「斷線／逾時」情境為真**。但實際追蹤 `requestAnalysis()` → `isNewsAIResponse()` → `NewsAIAnalysisPanel` 的完整呼叫鏈後發現：**當 GPT 真正呼叫失敗（OpenAI API 錯誤、回應格式不符、或每日上限已滿）時，伺服器仍會回傳 HTTP 200 的正常 JSON（`status:'unavailable'`），這種情況下 client 端的 `fetch` 完全不會 throw，因此「重試」按鈕永遠不會出現** —— 這正是使用者最常遇到、也是原本 H1 想解決的主要情境，而不是次要的網路斷線情境。詳見下方 H1 逐項說明。

### H1 / M1 / M3 / L3 逐項覆核結果

#### H1（失敗後無法重試，需整頁重新整理）— ⚠️ **PARTIALLY CLOSED（未完全解決，仍是 HIGH）**

**Codex 這輪做了什麼（屬實）**：
- `components/dashboard/NewsAIAnalysisPanel.tsx:31-32,39-41`：新增獨立的 `busy` ref（同步鎖，防止重試按鈕被連點造成重複 fetch）與 `failed` state；`loadAnalysis()` 抽成獨立函式，`onRetry={loadAnalysis}` 直接綁定給重試按鈕（第 46, 57 行），不再依賴 `onToggle` 裡「只在 `!started.current` 時才觸發」的邏輯，所以按鈕點擊確實能繞過 `started.current` 永久鎖死的問題，重新呼叫 `requestAnalysis()`。
- 這**修好了 Round 1 抓到的字面 repro**：client 端 45 秒逾時（`AbortSignal.timeout(45000)`，第 15 行）真的觸發、`requestAnalysis` throw 時，`catch{setFailed(true)}`（第 40 行）會讓 `failed=true`，畫面出現「重試 AI 分析」按鈕（第 57 行），點擊後不需整頁重新整理即可重新發送請求。這部分驗證通過。

**但沒有修好的部分（本輪新發現，證據鏈如下）**：

1. `app/api/news/[id]/analysis/route.ts:9-12,18,21,24`：`respond()` 一律用 `Response.json(...)`，**沒有指定任何非 200 的 HTTP status**——不論是「找不到新聞」「GPT 呼叫失敗」「今日上限已滿」，全部都是 HTTP 200 + `{status:'unavailable', unavailableReason:'...'}`。
2. `lib/services/newsAnalysisService.ts:94`：provider 呼叫失敗時 `catch { result=unavailable(item.id,model); }`，同樣包裝成正常物件回傳，不會讓 route handler 拋出例外。
3. `lib/utils/newsAnalysisValidation.ts:22`：`isNewsAIResponse()` 對 `status==='unavailable'` 的物件**回傳 `true`（視為合法回應）**，只要求 `market===null && portfolio===null && typeof unavailableReason==='string'`。
4. `components/dashboard/NewsAIAnalysisPanel.tsx:12-19`：因此 `requestAnalysis()` 在「GPT 真的失敗」這個情境下**不會 throw**——`response.ok` 是 `true`（HTTP 200）、`isNewsAIResponse(result)` 是 `true`，函式正常 `return result`。
5. 回到 `NewsAIAnalysisPanel.tsx:36-41`：`loadAnalysis()` 的 `try{setResult(await requestAnalysis(newsId))}` 正常執行完畢，**不會進入 `catch{setFailed(true)}`**，`failed` 維持在第 39 行設定的初始值 `false`。
6. 畫面渲染（`NewsAIAnalysisPanel.tsx:56-57`）：訊息列 `(failed || result?.status==='unavailable')` 兩種情況都會顯示「暫時無法分析：...」文字，**但重試按鈕只在 `failed && onRetry` 時渲染**——`result?.status==='unavailable'` 並不會觸發按鈕。
7. 同時 `started.current` 已在第一次呼叫時被設為 `true`（第 39 行）且永不重置，`onToggle` 的自動觸發條件 `!started.current`（第 43 行）也不會再成立。

**結論**：當使用者展開一則新聞、AI 分析因為「OpenAI 呼叫失敗／回應格式不符／今日次數已達上限／新聞 id 查無資料」而回傳 `status:'unavailable'`（這是實務上最常見的失敗路徑，遠比「client 端 45 秒逾時」常見），畫面會顯示失敗訊息，**但沒有任何重試按鈕、收合重開也不會重新 fetch**，使用者只能整頁重新整理——這與 Round 1 的 H1 原始問題（「`started.current` 永久鎖死、必須整頁重整才能重試」）**是同一顆 bug，只是被修好的是比較少見的觸發路徑（client 端逾時/斷線），實際更常見的觸發路徑（server 端已回傳結果但內容是失敗）完全沒被涵蓋到**。Codex「斷線後可重新嘗試 AI 分析」的回報是真的，但沒有涵蓋題目真正要問的「AI 分析失敗後是否真的可以重新嘗試」全貌。

**建議 Codex 如何修正**：把重試按鈕的顯示條件從 `failed` 改成 `(failed || result?.status==='unavailable') && onRetry`（即與訊息列同一個條件），讓「伺服器回傳的失敗」與「client 端拋出的失敗」都能顯示重試按鈕；同時因為 `started.current` 目前是永久鎖死，重試路徑本來就是繞過 `onToggle` 直接呼叫 `loadAnalysis()`，所以這個修改不需要動到 `started` 的邏輯，也不需要動到 server 端的 dedupe/快取/每日上限機制。建議順便補一則測試（可用 React Testing Library 或現有測試風格模擬 `requestAnalysis` 回傳 `status:'unavailable'` 的情況），斷言重試按鈕會出現，避免下一輪又漏掉。

#### M1（Blobs 全站故障時，每日上限退化為 per-instance）— ✅ **CLOSED（以文件化＋防重置緩解方式關閉，符合 Round 1 建議的選項 (a)）**

- `lib/services/ai/newsAnalysisCache.ts:18-20,24-25`：新增 `warn()` 單次記錄，訊息明確寫出「Daily limit is per-instance, not per-app」，符合 Round 1 建議「至少要在文件/log 中明確標註」。
- `lib/services/ai/newsAnalysisCache.ts:23,56-63,71`：新增 `degradedBudgets` Set，記錄哪些 `budget:*` key 曾經歷過寫入失敗；一旦 Blobs 恢復，`mutate()` 會用 `remote`（Blobs 端數值）與 `local`（本地累積數值）取 **`used` 欄位的最大值**、`pending` 取聯集，確保「故障期間本地已消耗的額度」在恢復後不會被 Blobs 端較舊的數字覆寫蓋掉（不會意外「重置」出多餘的額度）。
- `lib/services/ai/newsAnalysisCache.test.ts:63-69`（`'a write outage and recovery never reset locally consumed daily capacity'`）：**新增測試**，模擬「限額 2、故障中用掉 1 次、恢復後」情境，斷言恢復後 `reserveBudget` 正確判定額度已滿（`false`），驗證了合併邏輯不會被故障→恢復的時序繞過。我已手動逐步推導這個測試案例的分支邏輯（`current={used:max(1,2)=2,...}`），確認程式邏輯與測試斷言一致。
- **仍然存在、但屬於已知且文件化的產品層級取捨**：故障「期間」（尚未恢復前），每個 serverless instance 仍各自能核准到 `limit` 次分析（這是 Round 1 就已經定性為「需要人工決策，不是 bug」的部分，Codex 沒有改成「故障時直接拒絕」，而是選擇維持服務可用＋加強復原後的一致性，這與 Round 1 REVIEW.md 給的選項 (a) 相符）。
- **結論**：這是對 Round 1 建議的正確、務實回應，好於「什麼都不做」也好於「盲目全部拒絕新分析」，予以關閉。

#### M3（`newsRelevance.ts` 的 `affectedHoldings` 與 `watched` 比對路徑一致性缺測試）— ✅ **CLOSED**

- `lib/calculations/newsRelevance.ts` 本身**沒有變更**（mtime 早於 Round 1 審查，程式邏輯維持原樣，符合 Round 1「不建議現在改邏輯，先鎖住行為」的建議）。
- `lib/calculations/newsRelevance.test.ts:33-43`（`'holding takes precedence over watchlist for the same explicit and inferred symbols'`）：新增測試，直接比對 `symbolRelation()` 判斷出的「你持有」/「你關注」集合是否與 `affectedHoldings`／文案裡的 `watched` 一致，並斷言同一標的同時出現在 holdings 與 watchlist 時，文案只會顯示「你持有」不會重複顯示「你關注」。
- `lib/calculations/newsRelevance.test.ts:45-56`（`'special symbols use consistent exact matching in holdings and watched conclusions'`）：額外用 `^TWII` 這種含特殊字元的代號驗證精確比對、不重複列出。這正是 Round 1 M1 筆記中提到「未來若 `symbolRelation` 邏輯調整、例如加入特殊字元處理」的邊界情境，現在已經有測試鎖住當下行為。
- **結論**：測試確實涵蓋了原本缺失的邊界情境，不是空泛的 no-op 斷言，予以關閉。

#### L3（`NEWS_AI_DAILY_LIMIT` 無效值缺 log）— ✅ **CLOSED，且未洩漏敏感資料**

- `lib/services/newsAnalysisService.ts:16,22-26`：新增模組層級旗標 `warnedInvalidDailyLimit`，`console.warn` 只會在第一次偵測到無效值時觸發一次（不會每個 request 都噴 log），訊息是固定字串 `'[news-ai] Invalid NEWS_AI_DAILY_LIMIT; new analyses disabled. Check server configuration.'`，**沒有印出實際的環境變數原始值、沒有印出任何金鑰或使用者資料**，符合「合理且不洩漏敏感資料」的要求。
- `lib/services/newsAnalysisService.test.ts:99-108`（`'daily limit environment defaults, overrides and invalid values fail closed'`）：測試 mock 了 `console.warn`，逐一測試 `''/'1'/'0'/'invalid'/'-1'/'1.5'/超大整數` 等多組輸入，斷言：(a) 無效值一律 fail closed 回傳 `0`；(b) 整組測試跑完後 `warn` **只被呼叫一次**（`assert.equal(warning.mock.callCount(),1)`）；(c) 明確斷言 log 訊息**不包含**任何測試用的原始無效字串（`assert.doesNotMatch(...,/invalid|-1|1\.5|9007199254740992/)`）。這個測試本身就是在驗證「不洩漏原始值」這個安全要求，寫得很扎實。
- **結論**：完全符合 Round 1 建議，予以關閉。

### Typecheck / Test / Build — 本輪驗證方式說明

**本次審查環境（Bash 與 PowerShell 皆已嘗試）確認 `node`／`npm`／`pnpm` 均不在 PATH 上、且找不到可用的 node 執行檔**（`node_modules/.bin` 底下雖有 `tsc`/`tsc.CMD` 等 wrapper，但沒有 node runtime 可執行它們），**因此本輪同樣沒有實際執行 `pnpm run typecheck`／`pnpm test`／`pnpm run build`**。以下明確區分兩類資訊，避免混淆：

| 項目 | 本次是否實際執行驗證 | 說明 |
|---|---|---|
| `pnpm run typecheck` | ❌ 未執行（環境限制） | 沒有可獨立驗證的結果，僅有 Codex 自陳「PASS」，**未經本次覆核** |
| `pnpm test`（Codex 自陳 101/101） | ❌ 未執行（環境限制） | 對 `lib/**/*.test.ts` 做靜態 `grep` 計數，只找到約 77 個頂層 `test(...)` 呼叫（不含巢狀/子測試，也不代表最終斷言數或 pass/fail），**這只是粗略參考，不是測試執行結果**，不能用來確認「101/101 PASS」這個數字 |
| `pnpm run build` | ❌ 未執行（環境限制） | 未驗證，僅有 Codex 自陳「PASS」 |
| 本輪異動檔案的**原始碼邏輯**（H1/M1/M3/L3 相關） | ✅ 已逐行閱讀並手動追蹤呼叫鏈驗證 | 見上方 H1/M1/M3/L3 逐項說明；這是本輪審查真正做到、也是本次最重要的驗證方式 |
| 本輪新增/修改測試的**斷言內容** | ✅ 已逐一閱讀測試程式碼、手動推導分支邏輯是否與斷言相符 | 特別是 `newsAnalysisCache.test.ts:63-69`（M1）與 `newsAnalysisService.test.ts:99-108`（L3）已手動走過分支 |

**強烈建議**：在有 node/pnpm 的環境（例如原本的開發機或 CI）重新完整跑一次這三個指令並附上真實輸出，才能正式確認「101/101 PASS」與 build 成功，本次審查對這三項只能維持「未驗證」的立場，不代表它們有問題，但也不能代表已經通過。

### 本輪額外交叉驗證（使用者本次明確要求的項目）

| 項目 | 結果 | 證據 |
|---|---|---|
| AI 分析失敗後，新聞本身內容（標題/摘要/來源）是否仍保留 | ✅ 保留，不受影響 | `components/ui/common.tsx:21-31`：`<article>` 內先渲染標題/摘要/tag（第 22-30 行），`<NewsAIAnalysisPanel>`（第 31 行）是獨立附加的 `<details>` 區塊，AI 面板的 loading/failed/ok 狀態完全不影響上方新聞內容的渲染 |
| retry 是否會造成 daily limit 被不合理重複扣額度 | ✅ 不會 | `lib/services/newsAnalysisService.ts:108-113`：server 端 `inFlight` Map 以 `key`（newsId+schema+model）為鍵，同一篇新聞的重試若前一次呼叫仍在進行中，會直接共用同一個 in-flight Promise，不會重新呼叫 `create()`／不會重新 `reserveBudget`；若前一次已經結束（無論成功失敗），`inFlight` 已在 `.finally()` 清除，新的 `create()` 呼叫會先 `read()` 快取——若前一次是「provider 失敗」，會被快取成 `status:'unavailable'`（15 分鐘 TTL，見 `newsAnalysisService.ts:15,94-95`），這 15 分鐘內的任何後續呼叫（包含理論上的重試）都會直接讀到快取、**不會重新呼叫 GPT、也不會重新扣額度**——`newsAnalysisService.test.ts:76-82` 測試已驗證 15 分鐘內 `calls` 不會增加。換句話說，額度或 GPT 呼叫不會被重試「重複扣」，但這也正是上面 H1 沒完全解決的根本原因之一：15 分鐘內即使有重試按鈕，也只會秒退回同一個快取失敗結果，不會真的再打一次 GPT（這是合理的成本保護機制，但如果 H1 的按鈕被修好，應該同時讓文案說明「15 分鐘內重試可能仍會看到相同結果」，避免使用者誤以為每次點都在重新呼叫 GPT） |
| `OPENAI_API_KEY` 是否仍只在 server-side | ✅ 未變更、仍安全 | `lib/services/ai/newsAnalysisProvider.ts:44` 為唯一讀取點（`import 'server-only'`），本輪未觸碰此檔案；`grep -rn OPENAI_API_KEY` 全專案掃描，未出現在任何 `'use client'` 檔案或 `NEXT_PUBLIC_` 命名 |
| Phase 2A RSS 功能是否有 regression | ✅ 無 regression | `app/api/news/[id]/analysis/route.ts`、`lib/services/newsService.ts`、`lib/services/news/*`、`app/globals.css` 等 Phase 2A 相關檔案本輪 mtime 均早於 Round 1 審查時間，本輪完全未被觸碰 |
| 本輪修改是否引入新的 security/data-correctness/cost-control 問題 | ✅ 未發現新問題 | 新增的 `busy` ref 是同步鎖，正確防止連點重試造成重複 fetch；`degradedBudgets` 合併邏輯經測試驗證不會讓額度被重置；`console.warn` 不洩漏敏感值 |

### 是否建議再交回 Codex

**是。** 但範圍很小——只需要把 `components/dashboard/NewsAIAnalysisPanel.tsx:57` 的重試按鈕顯示條件，從 `failed && onRetry` 改成 `(failed || result?.status==='unavailable') && onRetry`（與訊息列同條件），這是一行邏輯的修正，不涉及 server 端、快取、每日上限的任何邏輯，風險很低。建議順便：
1. 補一則測試涵蓋「`requestAnalysis` 正常回傳但 `status==='unavailable'`」時重試按鈕會出現。
2. 文案微調：提醒使用者「若近期已嘗試過此篇文章分析且失敗，15 分鐘內重試可能會看到相同結果」，避免誤解成每次點擊都重新呼叫 GPT（見上表 daily limit 交叉驗證欄位）。

### 是否已經可以進入真實 OPENAI_API_KEY 測試

**可以。** H1 剩餘的缺口是「失敗後重試按鈕沒有正確顯示」的 UI 缺陷，不影響用真實金鑰做人工抽查（HANDOFF 要求的「至少 5 則真實新聞抽查」）本身的正確性與安全性——抽查時即使遇到某篇分析失敗，重新整理頁面仍可重試，不會擋住測試進度。可以與修正 H1 並行進行。

### 是否已經可以準備 Netlify staging / production 驗收

**尚未。** 理由與 Round 1 相同且仍然成立：
1. `typecheck`／`test`／`build` 本輪依然**沒有在任何環境實際重新執行過**，只有 Codex 自陳結果，正式部署前必須在有 node 的環境取得真實輸出。
2. H1 殘留問題建議先修正（風險低、修正快，沒有理由帶著已知的使用者體驗缺陷上線）。
3. `PHASE-2B-IMPLEMENTATION.md` 自陳的「Netlify Blobs 跨冷啟動/重新部署」與「線上 OPENAI_API_KEY 真實呼叫」兩項人工驗收，本輪同樣未執行（這兩項本來就無法在本機審查中完成）。

---

# 第一輪審查記錄（Round 1，歷史保留）

> 以下為第一輪審查（Codex 第一版 Phase 2B 交付）的完整記錄，維持原文不做修改，僅供追溯比對。第一輪提出的 H1/M1/M3/L3 的最新狀態請見上方「Final Review」章節。

## 總結

**Phase 2B：PASS（有條件）— 建議交回 Codex 做小幅修正後即可進入真實金鑰測試**

| 等級 | 數量 |
|---|---|
| BLOCKER | 0 |
| HIGH | 1 |
| MEDIUM | 3 |
| LOW | 3 |

- **是否建議交回 Codex 修正**：建議，但只是 1 項 HIGH ＋ 幾項 MEDIUM/LOW 的收尾，不是重做。核心架構（分層資料模型、lazy on-demand、快取去重、每日上限、容錯邊界、安全邊界）都正確落地且有測試覆蓋。
- **是否已適合設定 OPENAI_API_KEY 做真實 GPT 測試**：**可以**。程式碼路徑完整、防禦性過濾與 fallback 都到位，HIGH 項目（見下）不影響「能否安全測試」，只影響「回應精確度／成本上限的邊界情境」，可以先設金鑰做人工抽查（HANDOFF 要求的「至少 5 則真實新聞抽查」），修正 HIGH 項目可與抽查並行。
- **是否已適合部署 Netlify**：**尚未**。原因不是程式碼缺陷，而是 `PHASE-2B-IMPLEMENTATION.md` 自陳「Netlify Blobs 跨冷啟動/重新部署」與「線上 OPENAI_API_KEY 真實呼叫」兩項驗收尚未執行（見 HANDOFF 第 253–268 行「Netlify Production 部署驗收」）。這兩項無法在本機或本次審查中完成，需先完成 HIGH 項修正、再上 Netlify 做人工驗收後才建議正式部署。

## Typecheck / Test / Build 結果

**本次審查環境未安裝 node/npm/pnpm（PATH 中找不到），無法在本機重新執行 `pnpm run typecheck`／`pnpm test`／`pnpm run build` 驗證。** 以下結果為 `PHASE-2B-IMPLEMENTATION.md`（Codex 自陳）的**未經本次覆核**引用，僅供參考：

| 項目 | Codex 自陳結果 |
|---|---|
| `pnpm run typecheck` | 通過 |
| `pnpm test` | 96／96 通過（新增 50 項：`newsRelevance` 5、`newsAnalysisCache` 9、`newsAnalysisProvider` 17、`newsAnalysisService` 14、`newsAnalysisValidation` 5；原有 46 項全部保留） |
| `pnpm run build` | Next.js production build 成功，含 `app/api/news/[id]/analysis` 動態 route |
| Client bundle 邊界檢查 | 用 sentinel 假金鑰跑 build，`.next/static` 搜不到 sentinel／endpoint／三個 server-only 環境變數名稱 |

**建議**：正式交回 Codex 前，或部署前，請在有 node/pnpm 的環境重新完整跑一次這三項並附上真實輸出，不要只憑本次審查或 Codex 自陳結論放行部署。

## HIGH 問題

### H1. `NewsAIAnalysisPanel` 的 fetch 逾時（45 秒）長於 API Route/Provider 的逾時（15 秒），且逾時後不會重新啟用重試

- **檔案**：`components/dashboard/NewsAIAnalysisPanel.tsx:15`（`AbortSignal.timeout(45000)`）對比 `lib/services/ai/newsAnalysisProvider.ts:58`（`AbortSignal.timeout(options.timeoutMs ?? 15000)`）
- **問題原因**：Provider 最多等 15 秒就會判定逾時、轉成 `status:'unavailable'` 並寫入 15 分鐘短 TTL 快取正常回傳；Route Handler 本身沒有額外逾時保護。理論上整條路徑（cold start + OpenAI 15 秒 + Blobs 讀寫）在正常情況下不會超過 45 秒，這點目前沒有明顯 bug。但風險在於：**一旦 client 端的 45 秒真的被觸發**（例如 serverless cold start 疊加網路延遲），`requestAnalysis()` 在 `NewsAIAnalysisPanel.tsx:14-19` 會 `throw`，`setFailed(true)`（`NewsAIAnalysisPanel.tsx:38`）後畫面卡在「暫時無法分析」，且 `started.current` 已經是 `true`（`NewsAIAnalysisPanel.tsx:31,37`），**使用者收合再展開同一個 panel 不會重新 fetch**，必須整頁重新整理才能重試；同時模組層級的 `pending` Map（`NewsAIAnalysisPanel.tsx:11`）在 `finally` 已經 `delete`，所以不是快取問題，純粹是 `NewsAIAnalysisPanel` 元件內部 `started` state 沒有「失敗後允許重試」的設計，與 `PHASE-2B-PLAN.md` 第 9 節「Loading 狀態…不影響其他新聞卡片」的精神一致，但沒有涵蓋「使用者想重試」這個常見互動。
- **建議 Codex 如何修正**：在 `失敗（failed=true）`狀態下提供一個可重新觸發 fetch 的方式（例如 `failed` 時允許再次觸發、或加一個「重試」按鈕呼叫同一個 `requestAnalysis`），而不是讓 `started.current` 永久鎖死本次瀏覽的這個 panel。這不需要改動快取或成本控制邏輯，純粹是 client 端 UX／錯誤恢復的補強，且與 HANDOFF 步驟 7 對「三種畫面狀態」的要求（尚未展開／loading／結果）相容——只是要讓「失敗」不是死路。

> **Round 2 覆核結果**：Codex 確實加了重試按鈕，但只綁在 `failed`（client 端 throw）狀態，未涵蓋「server 正常回傳 `status:'unavailable'`」這個更常見的失敗路徑，因此本題目前狀態為 **PARTIALLY CLOSED**，詳見上方 Final Review 章節。

## MEDIUM 問題

### M1. `newsAnalysisCache.ts` 的 in-memory budget 在 Blobs 完全不可用時，多 process（例如多個 serverless 實例）之間無法真正共用每日上限

- **檔案**：`lib/services/ai/newsAnalysisCache.ts:44-75`（`mutate` 函式的 `catch` 分支，第 69-74 行退化到 `memory` Map）
- **問題原因**：這是 `PHASE-2B-IMPLEMENTATION.md`（第 79–83 行）已經自陳並接受的已知限制，不是遺漏——文件明確寫「Persistent cache 故障時…全站額度保證也隨之降級，只能保證各 process 內」。技術上這是合理的降級（比「Blobs 掛了就整個功能壞掉」好很多），但代表在 Netlify Blobs 大規模故障期間，`NEWS_AI_DAILY_LIMIT` 這個「成本硬煞車」在多 function instance 情況下會被繞過（每個 instance 各自有自己的 50 次額度），與 `PHASE-2B-PLAN.md` 第 7 節「每日呼叫上限（硬性煞車）」的「硬性」字面意義有落差。
- **建議 Codex 如何修正**：兩個選項擇一，请與使用者/Claude 確認取捨：(a) 維持現狀但在 `NEWS-PEOPLE.md` 或程式註解更明確標註「Blobs 故障時，每日上限退化為 per-instance，不是 per-app」，讓之後看 log／帳單異常的人不會誤判是 bug；(b) 若使用者對成本上限要求更嚴格，可在 Blobs 連續失敗達一定次數後改成「直接拒絕新分析」而非退化服務（`PHASE-2B-IMPLEMENTATION.md` 本身也在第 83 行提出了這個備選政策但沒有實作，需要人工決策）。不建議在沒有明確決策前貿然改程式碼。

> **Round 2 覆核結果**：Codex 採用選項 (a) 並額外加上「復原時不重置已消耗額度」的合併邏輯，附測試驗證。**CLOSED**，詳見上方 Final Review 章節。

### M2. `route.ts` 對不合法 `id` 的處理，會把「合法格式但單純查無資料」與「格式明顯不合法（可能是探測/攻擊）」都回覆同一種訊息，這是刻意設計但沒有基本的請求頻率限制

- **檔案**：`app/api/news/[id]/analysis/route.ts:18`
- **問題原因**：`id` 格式檢查（`/^rss-[a-z0-9]{1,32}$/i`）能擋掉明顯亂打的 id，但整個 route 沒有任何 IP／使用者層級的 rate limit——`NEWS_AI_DAILY_LIMIT` 是全站每日上限，不是「單一使用者短時間內狂點」的防護。惡意使用者可以在額度耗盡前，用少量真實 `rss-*` id 短時間內大量重複 POST（雖然同一 id 會很快命中 in-flight/cache 不重複呼叫 GPT，但仍會對 Blobs 產生大量讀取流量，且對「不同的」真實新聞 id 短時間全部展開，仍可能在短時間內把每日上限用完，影響其他正常使用者）。
- **建議 Codex 如何修正**：這是「已知可接受風險」而非明顯 bug——當前產品沒有使用者登入/多租戶（`PHASE-2B-PLAN.md` 第 0 節已載明），加 per-IP rate limit 需要額外基礎設施（Netlify Edge/Upstash 等），不在本次 HANDOFF 範圍內。建議只在 `NEWS-PEOPLE.md` 或內部文件記一筆「目前沒有 per-user/per-IP 節流，全站每日上限是唯一防線」，留給之後有真實使用者流量時再評估是否需要加開發成本，不需要现在改程式碼。

> **Round 2 覆核結果**：不在本輪 Codex 修改範圍內，維持原狀（已接受風險，非 bug），不重複計入本輪計數。

### M3. `computeNewsPortfolioImpact` 的 `watched`（間接關聯時列出的關注標的）取自 `symbolRelation(s, holdings, watchlist) === '你關注'`，但沒有處理「該標的同時存在於 holdings 又出現在 explicit/inferred 交集之外」的邊界字串比對一致性

- **檔案**：`lib/calculations/newsRelevance.ts:14`
- **問題原因**：`affectedHoldings` 用 `symbols.includes(h.symbol)`（第 9 行）做直接字串比對，`watched` 則透過 `symbolRelation()`（重用 `lib/utils/relevance.ts` 既有邏輯）判斷。兩者理論上邏輯一致，但因為是兩條不同的比對路徑（一個是直接 `Array.includes`，一個是呼叫既有工具函式），如果之後 `symbolRelation` 的判斷邏輯調整（例如加入大小寫正規化、`^TWII` 這類特殊字元的處理），`newsRelevance.ts` 不會自動同步，可能出現「`portfolioRelevance` 判斷用一套規則、`portfolioConclusion` 文案裡列出的關注標的用另一套規則」造成的輕微不一致（機率低，目前 10 檔標的清單都是精確字串，暫未觀察到實際錯誤案例，測試 `lib/calculations/newsRelevance.test.ts` 目前只有 5 項，未覆蓋這個邊界）。
- **建議 Codex 如何修正**：非急迫，屬於程式碼健壯性建議。可以在 `newsRelevance.test.ts` 補一個測試案例，確認 `affectedHoldings` 判斷與 `watched`／`symbolRelation` 判斷用同一份 `symbols` 陣列時結果一致（例如同一標的同時在 holdings 和 watchlist 出現時的行為），不需要現在就改程式邏輯，先用測試鎖住目前行為即可。

> **Round 2 覆核結果**：已補測試（`newsRelevance.test.ts:33-56`），涵蓋 holding 優先權與特殊字元代號情境。**CLOSED**，詳見上方 Final Review 章節。

## LOW 問題

### L1. `NEWS-PEOPLE.md` 尚未補上 HANDOFF 步驟 8 要求的「explicit vs inferred 候選邊界」說明段落，且「目前沒有自動化測試涵蓋這些邏輯」（第 92 行）已經過時

- **檔案**：`NEWS-PEOPLE.md:92`
- **問題原因**：`HANDOFF.md:149`／`PHASE-2B-IMPLEMENTATION.md:77` 都明確把這段文件工作指派給 Claude、不是 Codex；`PHASE-2B-IMPLEMENTATION.md` 也主動提醒這件事還沒做。這不是 Codex 的責任範圍，因此**不列入「交回 Codex」的項目**，而是 Claude 自己接下來要做的文件補完工作（AGENTS.md 流程中 Claude 負責文件維護），列在此處僅作為完整性記錄。
- **建議**：由 Claude 在本次 REVIEW.md 完成後另行更新 `NEWS-PEOPLE.md`，補上 explicit/inferred 候選集合邊界、「關鍵字命中不等於人物本人發言」的說明，並修正「沒有自動化測試」這句過時描述。

### L2. `PHASE-2B-PLAN.md` 型別規劃與實際回傳 API 的 `modelVersion` 語意不同，屬已知且合理的規格調整，但沒有反映回 `PHASE-2B-PLAN.md`

- **檔案**：`lib/types/newsAnalysis.ts:31`（型別註解）對比 `app/api/news/[id]/analysis/route.ts:11`（實際回傳固定字串 `'server-managed'`）
- **問題原因**：`PHASE-2B-PLAN.md` 第 99 行原本把 `modelVersion` 定義為「實際使用的模型名稱」，但這與第 8 節「環境變數值不得出現在前端 JSON」互相衝突。Codex 在 `PHASE-2B-IMPLEMENTATION.md` 第 75 行已經主動指出這個規格矛盾，並選擇了正確的一邊（安全優先，回傳固定字串而非真實模型名），這個判斷是對的、不需要改程式碼。
- **建議**：屬於文件同步問題，建議 Claude 之後更新 `PHASE-2B-PLAN.md` 第 3 節的型別註解，把 `modelVersion` 的註解改成「快取鍵與伺服器內部使用的模型名稱；對外 API 回應一律回傳 `'server-managed'`，不洩漏實際模型名稱」，避免之後有人依照舊文件誤判這是 bug。不影響 Codex 的程式碼。

### L3. `getNewsAIDailyLimit()` 對 `NEWS_AI_DAILY_LIMIT` 的無效值一律「fail closed」為 0（停用新分析），但沒有任何伺服器端 log／告警

- **檔案**：`lib/services/newsAnalysisService.ts:16-21`
- **問題原因**：這是安全的預設行為（設錯環境變數不會意外變成「無上限」），測試 `newsAnalysisService.test.ts:99-103` 也已覆蓋。但如果 Netlify 上不小心把 `NEWS_AI_DAILY_LIMIT` 設成打字錯誤的值（例如 `"5o"`），整個 AI 分析功能會悄悄變成「今日 AI 分析次數已達上限」（因為 limit=0），而站方不會有任何提示得知是設定錯誤而非真的額度用完，可能被誤判為「GPT 一直失敗」而花時間排查錯的方向。
- **建議 Codex 如何修正**：非必要，屬於維運友善度的加分項。可以在 `getNewsAIDailyLimit()` 偵測到「有設定但格式不合法」時額外 `console.warn` 一次（比照 `newsAnalysisCache.ts:23` 的 `warn()` 單次記錄手法），幫助之後排查 Netlify 環境變數設定錯誤，不影響現有行為與測試。

> **Round 2 覆核結果**：已加上單次 `console.warn`，訊息不含敏感原始值，測試已驗證只呼叫一次且不洩漏無效輸入內容。**CLOSED**，詳見上方 Final Review 章節。

## Phase 2B 功能檢查清單

### 新聞展開後 8 項必要顯示內容

| # | 項目 | 狀態 | 證據 |
|---|---|---|---|
| 1 | 新聞摘要 | ✅ | `NewsList` 本身既有 `<p>{n.summary}</p>`（`components/ui/common.tsx`），AI 面板的 `conclusion`/`reasoning` 另外補充推論摘要（`NewsAIAnalysisPanel.tsx:64-65`） |
| 2 | 新聞主題／分類 | ✅ | `relatedTopics`（`NewsAIAnalysisPanel.tsx:63`）＋ `eventType` 有欄位但**UI 未顯示 `eventType`**（見下方備註） |
| 3 | 與哪些人物有關 | ✅ | `NewsAIAnalysisPanel.tsx:59-62`，查 `peopleRegistry` 顯示姓名並連到 `/people#[id]` |
| 4 | 與哪些股票/ETF有關 | ✅ | `explicitlyMentionedSymbols`（`NewsAIAnalysisPanel.tsx:57`）＋ `inferredSymbols`（第 58 行，視覺區分「推論：」前綴＋ `.news-ai-inferred` 樣式） |
| 5 | 影響方向（利多/利空/不確定） | ✅ | `impactDirection`（`NewsAIAnalysisPanel.tsx:56`），含 `uncertain` 分支（`directionLabels.uncertain`），獨立 `.impact-*` class（`app/globals.css`），不沿用 `.up`/`.down` |
| 6 | 影響原因 | ✅ | `reasoning`（`NewsAIAnalysisPanel.tsx:65`「影響傳導與依據」） |
| 7 | 對目前投資組合的可能影響 | ✅ | 獨立「與我的投資組合」區塊：`portfolioRelevance`／`affectedHoldings`（`NewsAIAnalysisPanel.tsx:67-71`），持股/觀察清單於 Route Handler 即時讀取（`route.ts:22`），**不快取、不送 GPT**（`newsAnalysisService.ts:110` 註解與程式邏輯） |
| 8 | 投資結論與風險提醒 | ✅ | `conclusion`（市場層結論）＋`portfolioConclusion`（組合層結論）＋固定 `disclaimer` 文案永遠顯示（`NewsAIAnalysisPanel.tsx:73`） |

**備註（非缺陷，僅記錄）**：`MarketImpactAnalysis.eventType`（earnings/monetary-policy/... 9 選 1）欄位在型別與 GPT schema 中都存在且受 enum 約束，但 `NewsAIAnalysisPanel.tsx` 目前沒有在畫面上顯示 `eventType` 本身（只顯示 `relatedTopics`）。`HANDOFF.md`／`PHASE-2B-PLAN.md` 的 UI 草稿（`PHASE-2B-PLAN.md:220-242`）也沒有把 `eventType` 列進畫面草圖，只在資料模型與驗收標準列出。使用者要求的 8 項清單裡沒有明確要求「事件類型」這個獨立欄位（可視為被「主題/分類」涵蓋），因此**不列為缺陷**，僅供之後若要更細緻分類時參考。

### Phase 2B 規劃符合度（對照 PHASE-2B-PLAN.md / HANDOFF.md）

| 項目 | 狀態 | 證據 |
|---|---|---|
| 三項決策（Blobs+記憶體 fallback／獨立視覺系統／lazy on-demand） | ✅ | 見下方個別項目 |
| Lazy on-demand，頁面載入不呼叫 GPT | ✅ | `newsService.ts` 完全不 import 任何 `newsAnalysis*` 模組；`NewsAIAnalysisPanel` 只在 `onToggle` 且 `!started.current` 時才 fetch（`NewsAIAnalysisPanel.tsx:35-38`） |
| 同一則新聞重複展開不重複呼叫 GPT（同 process） | ✅ | client `pending` Map（`NewsAIAnalysisPanel.tsx:11`）＋ server `inFlight` Map（`newsAnalysisService.ts:39,102-107`），測試 `newsAnalysisService.test.ts:22-28` 驗證併發只呼叫一次 |
| 同一則新聞重複展開不重複呼叫 GPT（跨 instance／持久） | ✅ | Blobs 條件寫入 lease（`newsAnalysisCache.ts:85-86`），測試 `newsAnalysisService.test.ts:52-58`「same article across service/cache instances is deduped by persistent lease」 |
| Netlify Blobs 讀寫失敗降級記憶體，不影響新聞顯示 | ✅ | `newsAnalysisCache.ts:29-43`（`read`/`write` 的 try/catch）＋ `newsAnalysisService.ts` 額外一層 `fallback`／`safe()`；測試 `newsAnalysisService.test.ts:34-38,39-44` |
| 每日呼叫上限（同 process／同 Blobs 範圍內）有效 | ✅ | `reserveBudget`/`finishBudget` 條件寫入（`newsAnalysisCache.ts:87-94`），測試 `newsAnalysisService.test.ts:45-51,59-64` |
| 每日呼叫上限在 Blobs 全站故障時退化為 per-instance | ✅（Round 2 已緩解） | Round 1 為 ⚠️，Round 2 已加上復原時不重置額度的合併邏輯並測試涵蓋，見 Final Review M1 |
| `OPENAI_API_KEY` 僅 server-side | ✅ | 僅出現在 `newsAnalysisProvider.ts`（`import 'server-only'`）；未出現於任何 `'use client'` 檔案；build 後 `.next/static` 已用 sentinel 值驗證不外洩（Codex 自陳，兩輪審查均未重跑 build） |
| `explicitlyMentionedSymbols ⊆ item.relatedSymbols`、`inferredSymbols ⊆ 追蹤清單` 且互斥 | ✅ | `constrainMarketImpact()`（`newsAnalysisProvider.ts:13-24`）在 provider 回應與快取讀取時都套用；測試 `newsAnalysisProvider.test.ts` |
| `relatedPersonIds ⊆ item.relatedPersonIds` | ✅ | 同上 `constrainMarketImpact` 第 19 行 |
| `impactDirection` 允許且涵蓋 `uncertain` | ✅ | 型別、schema enum、`directionLabels.uncertain`、測試皆涵蓋 |
| 投資組合資料不送給 GPT | ✅ | Provider 的 request body 只有 `title/summary/source/publishedAt/candidatePersons/explicitCandidateSymbols/inferredCandidateSymbols`（`newsAnalysisProvider.ts:60-63`），無 holdings/watchlist；測試 `newsAnalysisService.test.ts:92-98` 直接斷言 request body 不含持股欄位字串 |
| `market`／`portfolio` 分層、`portfolio` 不快取 | ✅ | `CachedNewsAnalysis` 型別用 `Omit<NewsAIAnalysis,'portfolio'>`（`newsAnalysis.ts:40`），`setCachedAnalysis` 明確白名單欄位排除 portfolio（`newsAnalysisCache.ts:81-83`） |
| loading／error／unavailable UI 完整 | ⚠️（Round 2：部分失敗情境仍無重試） | 三態齊全（`NewsAIAnalysisPanel.tsx:45-75`），但「伺服器已回應的失敗（status:'unavailable'）」仍無重試按鈕，見 Final Review H1 |
| AI 視覺系統獨立於 `.up`/`.down` | ✅ | `.impact-bullish/bearish/neutral/uncertain`（`app/globals.css`），未修改 `.up`/`.down` 既有定義 |
| 「AI 分析，非投資建議」在成功/失敗都顯示 | ✅ | `NewsAIAnalysisPanel.tsx:49`（`<p className="news-ai-notice">` 在 loading/failed/ok 共用區塊外層，永遠 render） |
| Prompt 禁止斷言未來漲跌／目標價 | ✅（內容面已落實，需人工抽查） | `SYSTEM_PROMPT`（`newsAnalysisProvider.ts:26-33`）明確禁止；尚未用真實金鑰抽查 5 則，兩輪審查皆未執行（無金鑰） |

## Phase 2A 回歸檢查

| 項目 | 狀態 | 證據 |
|---|---|---|
| RSS 抓取／解析／整併邏輯是否被 Phase 2B 觸碰 | ✅ 未觸碰 | `lib/services/news/{realNewsProvider,rssParser,selectNewsPool,sources}.ts` 均為新增檔案（`git status` 顯示 `??`），非本次修改；`lib/utils/relevance.ts`、`lib/utils/textMatch.ts` 同樣未被本次改寫；Round 2 同樣確認這些檔案 mtime 早於本輪修改 |
| `newsService.ts` 是否 import 任何 AI 分析模組 | ✅ 沒有 | 讀完整份 `newsService.ts` 僅 import `realNewsProvider`/`selectNewsPool`，無 `newsAnalysis*` 相關 import，符合 HANDOFF「這兩條路徑在 import 關係上也應該是分開的」要求 |
| 「全部來源失敗才 fallback 成 mock」規則是否維持 | ✅ | `selectNewsPool.ts:5`（`items.length ? items : mockPool`），與 `NEWS-PEOPLE.md` 第 4 節文件描述一致 |
| `NewsList` 既有渲染邏輯（來源/時間/標題可點擊/tag） | ✅ 保留並強化 | `components/ui/common.tsx` 只在既有結構後面新增 `<NewsAIAnalysisPanel/>`，既有欄位（來源、時間、標的 tag）全部保留 |
| Dashboard／個股頁既有測試 | ⚠️ 兩輪均未在本次環境重新執行 | 依 Codex 自陳「原有測試全部保留且通過」，本次審查環境無 node，未能覆核，建議部署前於有 node 環境重新確認 |

---

## 給 Codex 的修正清單（依優先序，Round 2 更新版）

1. **H1（唯一剩餘且必須修的項目）**：`components/dashboard/NewsAIAnalysisPanel.tsx:57` 重試按鈕顯示條件從 `failed && onRetry` 改成 `(failed || result?.status==='unavailable') && onRetry`，讓伺服器已回應但內容為失敗（GPT 呼叫失敗、格式錯誤、每日上限已滿、新聞不存在）的情況也能顯示重試按鈕。建議一併補測試、補文案提醒 15 分鐘內重試可能命中同一份快取失敗結果（避免使用者誤解）。
2. 其餘 M1／M3／L3 已於本輪確認關閉，不需要進一步動作。
3. 修正完成後，請在有 node/pnpm 的環境重新完整跑 `pnpm run typecheck && pnpm test && pnpm run build` 並回報實際輸出（兩輪審查皆因環境限制無法本地驗證，不要只憑 Codex 自陳結論放行部署），再進入「設定真實 OPENAI_API_KEY 做人工抽查 5 則新聞」與「Netlify 部署驗收」兩個尚未完成的步驟。
