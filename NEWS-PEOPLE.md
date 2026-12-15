# Phase 2A：真實新聞來源與關鍵人物 Registry

> 本文件記錄 `lib/services/news/*`、`lib/data/peopleRegistry.ts`、`lib/data/symbolAliases.ts` 的資料來源、比對方式與 fallback 規則，供之後維護／稽核使用。內容依現有程式碼實作整理；本文件本身不包含任何新的程式修改。

## 1. RSS/Atom 新聞來源（`lib/services/news/sources.ts`）

| id | 來源 | URL | 語言 |
|---|---|---|---|
| fed | Federal Reserve | https://www.federalreserve.gov/feeds/press_all.xml | en |
| whitehouse | The White House | https://www.whitehouse.gov/presidential-actions/feed/ | en |
| cna-finance | 中央社（財經） | https://feeds.feedburner.com/rsscna/finance | zh |
| cna-politics | 中央社（政治） | https://feeds.feedburner.com/rsscna/politics | zh |
| apple | Apple Newsroom | https://www.apple.com/newsroom/rss-feed.rss | en |
| nvidia | NVIDIA Newsroom | https://nvidianews.nvidia.com/rss.xml | en |
| yahoo-finance | Yahoo Finance | https://finance.yahoo.com/news/rssindex | en |
| cnbc-top | CNBC | https://www.cnbc.com/id/100003114/device/rss/rss.html | en |
| cnbc-tech | CNBC Technology | https://www.cnbc.com/id/19854910/device/rss/rss.html | en |
| marketwatch | MarketWatch | https://feeds.content.dowjones.io/public/rss/mw_topstories | en |

程式碼註解記載這些 URL 於 2026-09-11 驗證為可用的 RSS/Atom（HTTP 200）。**本文件撰寫時未重新逐一驗證這些 URL**——RSS 端點會隨時間下線、改版或被反爬蟲機制擋掉，建議每次重大檢查（或 fallback 頻繁觸發時）用 `curl -I <url>` 或瀏覽器重新確認，而不要假設清單永遠有效。曾嘗試但排除的來源（被擋、404、非 XML 等）目前未被記錄——若之後又試了新來源被拒絕，建議把試錯結果也記在這裡，避免重複踩坑。

## 2. RSS/Atom 解析（`lib/services/news/rssParser.ts`）

- 不依賴外部套件，用正則抓 `<item>`（RSS 2.0）或 `<entry>`（Atom）區塊。
- 必須同時取得 `title`、`link`、`pubDate`/`published`/`updated` 三者才視為有效項目；缺一律跳過，不用預設值/猜測填補。
- HTML 實體與 `CDATA` 會被解碼並去除標籤；摘要截斷至 400 字。
- 日期一律轉成 ISO 字串；無法解析的日期字串視為缺漏（跳過該筆）。

## 3. 新聞抓取與整併（`lib/services/news/realNewsProvider.ts`）

- 所有來源並行抓取（`Promise.allSettled`），單一來源逾時（8 秒）或失敗不影響其他來源。
- 新鮮度：只保留 `publishedAt` 落在「現在往前 48 小時」內的項目；同時容許最多 5 分鐘的未來時間戳（處理時鐘誤差/時區問題），超過視為異常丟棄。
- 去重鍵：優先用 `link`（原文網址），沒有連結才退回「標題正規化」（移除標點/空白、轉小寫）比對，讓不同來源轉載同一則新聞時不會重複顯示。
- 排序：依 `publishedAt` 新到舊。
- 每則新聞的 `id` 是 `rss-<hash(dedupe key)>`（FNV-1a 雜湊），同一則新聞不論抓幾次都會得到相同 id，重新整理頁面不會產生「新的重複項目」。
- 人物/標的比對：用 `lib/utils/textMatch.ts` 對「標題+摘要」做關鍵字比對，比對來源是 `lib/data/peopleRegistry.ts` 的 `aliases` 與 `lib/data/symbolAliases.ts`。這是**純關鍵字比對，不是 AI／NLP**，可能有誤判（例如同名同姓、縮寫衝突）或漏判（別名未收錄）。

## 4. Fallback 規則（`lib/services/newsService.ts`）

- 只要 `fetchRealNews()` 回傳的 `items` 陣列非空，就一律顯示真實新聞（`origin: 'rss'`），即使只有 1、2 個來源成功也不會整批退回 mock。
- 只有當**所有來源都失敗或都沒有落在新鮮度窗口內的項目**（`items.length === 0`）時，才整批退回 mock 新聞，並標記 `origin: 'mock'`、`fallbackReason: '即時新聞來源暫時無法使用，顯示模擬備援'`。
- Mock 新聞本身的日期/時間是寫死的假資料，不會被改成「看起來像現在」——避免使用者誤以為是最新新聞。
- `getNewsDiagnostics()` 回傳每個來源的成功/失敗與筆數，目前只作為除錯用途，未在主要 UI 顯示。
- 目前的判斷是「全部來源失敗才 fallback」，尚未針對「單一來源失敗」在畫面上做任何提示——這在 HANDOFF.md 的 UI 需求中有一併說明。

## 5. 關鍵人物 Registry（`lib/data/peopleRegistry.ts`）

身分（姓名/職稱/所屬機構/別名）宣稱依公開資料於 2026-09-11 查證，**本文件撰寫時未重新逐一查證**；職稱類欄位（例如「Fed 主席」「美國財政部長」）會隨人事異動過期，建議之後定期核對。

| id | 姓名 | 職稱 | 別名 |
|---|---|---|---|
| donald-trump | 川普 | 美國總統 | Trump, Donald Trump, 川普, 特朗普 |
| scott-bessent | 貝森特 | 美國財政部長 | Bessent, Scott Bessent, 貝森特 |
| kevin-warsh | 華許 | Fed 主席 | Kevin Warsh, Warsh, 華許, 沃許 |
| jerome-powell | 鮑爾 | Fed 理事（前主席） | Powell, Jerome Powell, 鮑爾, 包爾 |
| john-williams | 威廉斯 | 紐約聯邦準備銀行總裁・FOMC 副主席 | John Williams, John C. Williams, 威廉斯 |
| jensen-huang | 黃仁勳 | NVIDIA 執行長 | Jensen Huang, 黃仁勳 |
| tim-cook | 庫克 | Apple 執行長 | Tim Cook, 庫克 |
| cc-wei | 魏哲家 | 台積電董事長暨總裁 | C.C. Wei, Wei, 魏哲家, TSMC |
| elon-musk | 馬斯克 | Tesla 執行長（兼 SpaceX、xAI） | Elon Musk, Musk, 馬斯克 |
| sam-altman | 阿特曼 | OpenAI 執行長 | Sam Altman, Altman, 阿特曼 |
| lisa-su | 蘇姿丰 | AMD 董事長暨執行長 | Lisa Su, 蘇姿丰, AMD |
| yang-chin-long | 楊金龍 | 中央銀行總裁 | 楊金龍, Yang Chin-long |
| tw-executive | 行政院發言代表 | 政策發言窗口（**人選待確認**） | （無，故意留空） |
| tw-regulator | 金管會代表 | 金融監理窗口（**人選待確認**） | （無，故意留空） |

`tw-executive`／`tw-regulator` 刻意不給 `aliases`，代表「尚未指認到真實個人」，`textMatch` 不會比對出這兩者——這是刻意設計，不是遺漏。若之後要補上真實姓名，同時要補 `aliases` 才會生效。

`personEvents`／`dayTimeline`（`lib/mock/people.ts`）目前仍是**虛構情境內容**（標題、多空方向、時間軸），只有上表的身分欄位是真的。虛構事件要等 Phase 2B（用 GPT 從真實新聞抽取事件）才會換成真的。

## 6. 標的別名（`lib/data/symbolAliases.ts`）

| 代號 | 別名 |
|---|---|
| 0050 | 0050, 元大台灣50 |
| 2330 | 2330, TSMC, Taiwan Semiconductor, 台積電 |
| 2317 | 2317, Foxconn, Hon Hai, 鴻海 |
| AAPL | AAPL, Apple, 蘋果 |
| NVDA | NVDA, NVIDIA, 輝達, Nvidia |
| VOO | VOO |
| QQQ | QQQ |
| SPY | SPY |
| MSFT | MSFT, Microsoft, 微軟 |
| ^TWII | 加權指數, 台股大盤, TAIEX |

英文別名採全字比對（word boundary，不分大小寫）；中日韓文字別名採子字串比對（因為 CJK 文字沒有空白分詞）。

## 7. 與 Phase 2B 的邊界：explicit／inferred 候選、以及「命中」不等於「事實」

- 本文件描述的比對（第 3、5、6 節）全部是**純關鍵字文字比對**，比對成功只代表「這則新聞的標題／摘要裡出現了某人物或標的的別名字串」，**不代表**該人物在新聞裡實際發言、做出決策，或該新聞內容真的與該標的有實質關聯——例如一篇跟某公司無關的報導，只要文中出現符合別名規則的字串片段，也可能被 `symbolAliases` 或 `peopleRegistry` 命中。使用這些比對結果時（含下游的 Phase 2B AI 分析），都必須把它當作「候選」，不是「已驗證事實」。
- Phase 2B（AI 新聞影響分析）的 `explicitlyMentionedSymbols`／`inferredSymbols` 兩個欄位，候選邊界直接建立在本文件的關鍵字比對結果上：
  - `explicitlyMentionedSymbols`：候選範圍**僅限**該篇新聞經本文件第 3 節比對邏輯命中的 `NewsItem.relatedSymbols`——語意上仍只是「文中出現這個字串」，不是「文章明確聲明這件事」。
  - `inferredSymbols`：候選範圍是目前追蹤的**完整**標的清單（第 6 節 `symbolAliases.ts` 的全部 key），由 GPT 依新聞內容推論產生，不受限於本文件的關鍵字比對結果，因此可能包含這則新聞文字裡完全沒出現字串的標的。
  - 兩者在 UI 上刻意分開標示（「文中提及」vs「AI 推論」），完整規格見 `PHASE-2B-PLAN.md` 第 9、10 節；本節只說明兩者候選來源與本文件比對邏輯之間的關係。
- 人物 Registry（第 5 節）同理：`textMatch` 命中某人物，只代表新聞文字裡出現了該人物的姓名／別名字串，不代表這位人物在該則新聞中實際發言或採取行動。`personEvents`／`dayTimeline`（第 5 節末段）目前仍是虛構內容，跟這裡的關鍵字比對是兩件獨立的事，不要混為一談。

## 8. 已知限制

- 純關鍵字比對沒有語意理解，可能誤判（例如英文別名太短時撞到其他單字）或漏判（別名列表不完整）。
- RSS 來源清單與人物職稱都需要人工定期覆核，程式不會自動偵測「來源失效」或「人事異動」。
- 這些邏輯目前已有自動化測試覆蓋（`lib/services/news/rssParser.test.ts`、`lib/services/news/realNewsProvider.test.ts`、`lib/services/newsService.test.ts`、`lib/utils/textMatch.test.ts`），但測試涵蓋的是既有已知案例，不保證涵蓋所有邊界情況（例如新別名之間的衝突、未預期的 RSS 格式），第一、二點提到的人工覆核仍然需要。
