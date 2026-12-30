# 聚合郵件翻譯 for Thunderbird

聚合郵件翻譯 for Thunderbird（Multi Translate for Thunderbird）是一個 Thunderbird 擴充套件，在閱讀窗格中直接翻譯正在閱讀的郵件內文，安裝後用免費的 Google 翻譯即可運作。1.13 及以前的版本名為 Thunderbird 郵件翻譯（Thunderbird Translate）。

[English](../README.md) | [简体中文](README.zh-CN.md) | 繁體中文 | [日本語](README.ja.md) | [한국어](README.ko.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Español](README.es.md) | [Português (Brasil)](README.pt-BR.md) | [Русский](README.ru.md) | [Türkçe](README.tr.md) | [Tiếng Việt](README.vi.md)

![辭典、機器翻譯與 AI 翻譯的譯文依序出現](../docs/media/tiers-zh-TW.gif)

介紹影片：[嗶哩嗶哩](https://www.bilibili.com/video/BV1JaWw6YENX)（2 分鐘）· [YouTube](https://www.youtube.com/watch?v=OZmiMGeuhJ0)（1 分鐘）

## 目錄

- [功能](#功能)
- [安裝](#安裝)
- [快速開始](#快速開始)
- [使用](#使用)
- [三層翻譯](#三層翻譯)
- [翻譯服務](#翻譯服務)
- [提示詞](#提示詞)
- [隱私](#隱私)
- [已知限制](#已知限制)
- [文件](#文件)
- [致謝](#致謝)
- [授權條款](#授權條款)

## 功能

- 翻譯 HTML 郵件中的段落、清單項目、表格儲存格、標題和引言，以及純文字郵件中以空行分隔的段落。程式碼、純數字、純連結和已是目標語言的段落會被略過。
- 兩種顯示方式：雙語對照（譯文放在每段原文下方）和僅譯文，兩種方式下 AI 譯文的粗體、清單和連結都依格式顯示。取消翻譯後，郵件恢復成原樣。
  ![在彈出面板中切換雙語對照和僅譯文，關閉翻譯後恢復原文](../docs/media/modes-zh-TW.gif)
- 三個翻譯層級同時運作：離線辭典、機器翻譯和 AI 服務。最快的結果先顯示，最高層級的結果送達後取代它。AI 層級也可以設為等你點擊「用 AI 精修」後才使用。
- 機器翻譯：無須註冊的 Google 翻譯（預設）和 Microsoft 翻譯，以及使用自己金鑰的 DeepL、百度翻譯、有道智雲和彩雲小譯。
- 離線翻譯使用辭典包和 Mozilla 的 Bergamot 模型，文字不會離開本機。
- 22 個 AI 服務商預設組態，包括 OpenAI、Claude、Gemini、DeepSeek、通義千問、本機的 Ollama 和 LM Studio，以及任何 OpenAI 相容服務。設定中的「讀取模型清單」會列出你的金鑰可用的模型。
- 精翻：AI 層級以整封郵件為上下文，人名和術語在全文保持一致。開啟精翻後，AI 服務還能讀取郵件圖片裡的文字，在每張圖片下方顯示原文與譯文。
  ![圖表圖片下的按鈕、只需一次的確認，以及圖中標示與譯文的對照表](../docs/media/images-zh-TW.gif)
- 摘要與待辦：AI 服務在郵件上方列出摘要、待辦事項、需要回覆的問題和日期。「自動摘要」設定可在翻譯郵件時或對每封開啟的郵件自動開啟摘要，不需點擊。精翻時，一次請求放不下的長郵件需要先做分析再翻譯；摘要與 AI 層級使用同一個 AI 服務和模型時，一次請求同時寫出分析和摘要。
  ![點擊譯文上方的「摘要」按鈕，面板列出摘要、待辦、需要回覆的問題和日期，「複製為 Markdown」把它複製出來](../docs/media/summary-zh-TW.gif)
- 用量與預算：設定頁按月份和模型顯示每個線上服務用了多少 token 或字元，並依你填寫的單價算出費用。每個服務可以設定每月上限，達到後擴充套件不再向它傳送請求。
  ![「讀取模型清單」列出服務的模型；「用量與預算」顯示本月的用量和費用，並可設定每月上限](../docs/media/usage-zh-TW.gif)
- 三套可編輯的提示詞，附帶地區用語、語言風格和難詞處理的預設。
- 可選自動翻譯：開啟非目標語言的郵件時自動開始翻譯。其他你看得懂的語言，可以設為不自動翻譯。
- 介面支援 12 種語言，安裝後自動開啟新手導覽。

## 安裝

1. 在 [Releases 頁面](https://github.com/willlllliams/thunderbird-translate/releases)下載最新的 `thunderbird-translate-<版本號>.xpi`。
2. 在 Thunderbird 中開啟「工具 → 附加元件與佈景主題」（右上角 ≡ 選單裡也有）。
3. 點擊擴充套件清單上方的齒輪圖示，選擇「從檔案安裝附加元件…」，選取 xpi 檔案並確認。

擴充套件需要 Thunderbird 128 或更新版本。預先發行版 `nightly` 是最新提交的自動建置，供測試使用。

## 快速開始

安裝完成後，新手導覽會在新分頁中開啟。每一步只問一個問題，依序是語言、顯示方式與譯文樣式、各層級的服務（附效果示範）、離線下載、服務金鑰和提示詞。每個選擇立即儲存，任何一步都可以略過。最後一步用目前的設定翻譯一封範例郵件。之後可以從彈出面板的「新手導覽」連結或設定頁面頂端的按鈕再次開啟導覽。不做任何設定時，開啟一封郵件按 Alt+A，Google 翻譯就會翻譯它。

## 使用

開啟一封郵件，點擊郵件標頭工具列上的「翻譯郵件」按鈕。彈出面板包含以下控制項：

- 「翻譯此郵件」開始翻譯。譯文顯示期間，按鈕變為「顯示原文」。
- 「重新翻譯」讓每個層級重新翻譯，不使用快取；「摘要與待辦」在郵件上方顯示這封郵件的摘要。
- 「用 AI 精修」在 AI 層級設為「只在需要時使用」後出現：平時由辭典和機器翻譯完成翻譯，點擊後才把這封郵件傳給 AI 服務。
- 切走時譯文或摘要還開著的郵件，再次開啟時會自動重新顯示這兩項內容，重新啟動 Thunderbird 後也一樣：內容取自快取，不傳送新請求。點擊「顯示原文」或摘要中的「關閉」後，這封郵件不再自動顯示對應內容。
- 顯示方式、來源語言（預設「自動偵測」）、目標語言、每個層級的服務下拉選單、精翻開關及圖片翻譯方式（關閉、圖片下詢問、開啟；精翻關閉時顯示為灰色，並附「開啟精翻」按鈕），以及「自動翻譯非目標語言的郵件」開關。

| 快速鍵 | 作用 |
| --- | --- |
| Alt+A | 翻譯郵件，或顯示原文 |
| Alt+S | 在雙語對照和僅譯文之間切換 |
| Alt+R | 忽略快取重新翻譯（僅在郵件已翻譯時有效） |

快速鍵可以在附加元件管理員齒輪選單的「管理擴充套件快速鍵」中修改，摘要也可以在那裡設定自己的快速鍵。

雙語對照把譯文放在對應原文段落的下方。僅譯文用譯文取代原文，滑鼠游標停在譯文上可以查看原文。

其餘設定都在設定頁面：在附加元件管理員中點擊本擴充套件的「選項」開啟。變更自動儲存，滑鼠停在任一控制項上即可看到說明。全部設定項目的說明見 [docs/settings.md](../docs/settings.md)（英文）。

## 三層翻譯

| 層級 | 可選服務 | 速度 | 品質 | 離線 | 費用 |
| --- | --- | --- | --- | --- | --- |
| 1 辭典 | 辭典 | 幾毫秒 | 逐詞對照，沒有文法 | 是 | 免費；每個語言組合幾 MB |
| 2 機器翻譯 | Google、Microsoft、DeepL、百度、有道、彩雲、DeepLX、Bergamot | 每封郵件一到兩秒 | 完整通順 | 僅 Bergamot | 免費；百度有每月免費額度，DeepL、有道和彩雲在新帳號的免費額度用完後按字元計費；Bergamot 每個方向下載 13–48 MB |
| 3 AI 翻譯 | 22 個 AI 服務商 | 幾秒到一分鐘 | 最自然，遵循提示詞 | 僅本機模型 | 依用量計入你的 API 金鑰；本機模型免費 |

每個層級選一個服務或「不使用」，至少一個層級要有服務。預設只有層級 2 使用 Google 翻譯。

每個段落同時送給所有使用中的層級。較低層級的結果先作為暫時譯文顯示，用斜體並標出層級名稱。最高層級的結果送達後取代它，成為最終譯文；最高層級失敗時，暫時譯文保留。

選中的辭典或 Bergamot 缺少郵件語言所需的資料時，郵件上方會出現提醒，寫明要下載的內容，附有前往設定頁面的連結和「這些語言不再提醒我」核取方塊。

## 翻譯服務

| 類別 | 服務 | 需要準備 |
| --- | --- | --- |
| 免費 | Google 翻譯 | 無 |
| | Microsoft 翻譯 | 無；可選「使用我的金鑰（Azure Translator）」模式，填寫 Azure 金鑰和區域 |
| | DeepLX | DeepLX 伺服器的端點；存取權杖選填 |
| 自有金鑰 | DeepL API、百度翻譯、有道智雲、彩雲小譯 | 自己帳戶的金鑰；百度和有道還需要應用程式 ID |
| 離線 | 辭典 | 在「辭典」部分下載語言組合，每個幾 MB |
| | Bergamot（Mozilla） | 在「離線翻譯模型（Bergamot）」部分下載方向，每個 13–48 MB，每個模型都有一側是英語 |
| AI | 22 個預設組態 | API 金鑰；Ollama、LM Studio 和自訂 OpenAI 相容服務不需要 |

取得 API 金鑰：[OpenAI](https://platform.openai.com/api-keys) · [Anthropic Claude](https://console.anthropic.com/settings/keys) · [Google Gemini](https://aistudio.google.com/apikey) · [DeepSeek](https://platform.deepseek.com/api_keys) · [xAI Grok](https://console.x.ai/) · [Groq](https://console.groq.com/keys) · [Mistral AI](https://console.mistral.ai/api-keys) · [OpenRouter](https://openrouter.ai/keys) · [Together AI](https://api.together.ai/settings/api-keys) · [Fireworks AI](https://fireworks.ai/account/api-keys) · [DeepInfra](https://deepinfra.com/dash/api_keys) · [Cerebras](https://cloud.cerebras.ai/) · [Perplexity](https://www.perplexity.ai/settings/api) · [Moonshot / Kimi](https://platform.moonshot.cn/console/api-keys) · [智譜 GLM](https://open.bigmodel.cn/usercenter/apikeys) · [通義千問（阿里雲百煉）](https://bailian.console.aliyun.com/) · [矽基流動](https://cloud.siliconflow.cn/account/ak) · [火山引擎豆包](https://console.volcengine.com/ark) · [Azure OpenAI](https://learn.microsoft.com/azure/ai-services/openai/)。本機模型：[Ollama](https://ollama.com/) · [LM Studio](https://lmstudio.ai/)。

精翻在每次 AI 請求中附上整封郵件作為上下文，費用較高；每個 AI 服務商的「思考模式」開關預設關閉，因為推理會讓翻譯更慢、更貴。各服務的端點、預設模型、Ollama 的 `OLLAMA_ORIGINS` 設定和思考參數見 [docs/providers.md](../docs/providers.md)（英文）。

## 提示詞

AI 層級使用三套提示詞之一：雙語對照（貼近原文）、僅譯文（行文流暢）和精翻（全文術語一致）。每套都可以編輯，並可用「還原內建提示詞」還原。

預設會向提示詞附加規則，包括地區用語（如英式英語、臺灣用語）、語言風格、在難詞後保留原文，以及簡短解釋難詞。詳見 [docs/settings.md](../docs/settings.md#prompt-presets)（英文）。

## 隱私

- 郵件文字只送給使用中層級的服務。辭典和 Bergamot 在本機翻譯。 摘要無論點擊開啟還是自動開啟，都會把整封郵件連同寄件者、日期和主旨送給摘要所用的 AI 服務。
- 郵件文字第一次傳送給某個線上服務之前，郵件上方的面板會寫明服務名稱和位址，每個服務及其位址詢問一次。在面板上點選「允許…」，再在隨後開啟、郵件無法改動的擴充套件視窗中點選「允許」之前，不傳送任何內容；設定頁面列出已允許的服務，也可以撤銷。只使用辭典和 Bergamot 時不會詢問。
- 圖片只在精翻開啟時傳給 AI 服務：點擊圖片下方的按鈕之後，或在圖片翻譯為「開啟」時自動傳送。第一張圖片傳送前，圖片下方的面板依服務詢問一次，與文字的確認分開。圖片縮小並重新編碼後傳送，不含檔名和中繼資料。遠端圖片只在 Thunderbird 已經顯示它、且你允許過一次讀取遠端圖片時參與翻譯；擴充套件會再向圖片伺服器請求一次，不帶 Cookie，本機和區域網路中的圖片一律不讀取。
- 需要你的金鑰的服務（DeepL、百度、有道、彩雲、Azure、各 AI 服務）的位址，以及你填寫的端點（Ollama、LM Studio、DeepLX、自訂服務、改過的端點），需要授權一次才能連線：在設定中點選「授權存取」、「讀取模型清單」或「測試連線」，或在新手導覽中點選「下一步」即可。
- API 金鑰只儲存在你的 Thunderbird 設定檔中，只隨請求傳送到對應服務的端點。
- 有兩份清單來自網路，不含任何郵件文字：本儲存庫 GitHub Releases 上的辭典包索引，以及 Mozilla 的 Bergamot 模型記錄。設定頁面和新手導覽讀取它們來顯示離線清單。層級中選用了辭典或 Bergamot 時，Thunderbird 啟動、設定變更和開啟彈出面板時也會讀取。翻譯郵件時從不讀取。設定頁面和新手導覽把 Google 翻譯（免費）或 Microsoft 翻譯（免費）顯示為已新增的服務時，還會向它傳送一次「測試連線」的固定句子，每頁每個服務一次，用來判斷目前網路能否連上。
- 辭典包和模型只在你點擊下載按鈕時下載。翻譯快取和各服務的用量數字儲存在本機：快取可以關閉或清除，用量可以清空。擴充套件不向任何人傳送統計資料。
- 處理敏感郵件時，只使用辭典、Bergamot 和本機 AI 模型（Ollama、LM Studio）。

## 已知限制

- 原文中的連結和行內格式不會帶到譯文裡。粗體、清單和連結只在 AI 服務以 Markdown 寫出時才出現在譯文中；辭典、機器翻譯的譯文和暫時譯文是純文字。
- Google 和 Microsoft 的免費端點沒有公開文件，可能變更或被限流。
- 辭典給出的是依原文詞序排列的逐詞釋義；辭典和 Bergamot 都不能在簡體中文和繁體中文之間翻譯。
- 每個使用中的層級各自傳送請求，因此同時使用 AI 層級時，機器翻譯層級的請求同樣計入免費端點的頻率限制。
- 翻譯服務傳回的錯誤文字依原樣顯示，通常是英文。

完整清單見 [docs/settings.md](../docs/settings.md#known-limitations)（英文）。

## 文件

以下文件為英文，只有 dictionary-packs.md 為中文。

- [docs/settings.md](../docs/settings.md)：全部設定項目、離線清單、缺少離線資料的提醒、快取，以及用量、單價和每月上限。
- [docs/providers.md](../docs/providers.md)：各服務的端點、預設模型、模型清單的讀取方式、思考參數和能讀圖的模型。
- [docs/batching.md](../docs/batching.md)：段落如何合併成請求、逾時和費用。
- [docs/bergamot.md](../docs/bergamot.md)：離線引擎 Bergamot、模型的選擇與儲存、建置。
- [docs/dictionary-packs.md](../docs/dictionary-packs.md)：詞典包的資料來源、格式和建置。
- [docs/development.md](../docs/development.md)：從原始碼建置、測試、專案結構、翻譯介面文字和發行流程。

## 致謝

- [Read Frog](https://github.com/mengxi-ream/read-frog)（GPL-3.0）：段落辨識、批次處理佇列、提示詞和服務商組態的設計。
- [Mozilla Bergamot](https://browser.mt/)：離線翻譯引擎和 Firefox Translations 模型（MPL-2.0）。
- [Wiktionary](https://en.wiktionary.org/)（© Wiktionary contributors）：除英語 → 簡體中文外的辭典包改編（擷取、篩選、裁剪）自 Wiktionary，資料由 [wiktextract](https://github.com/tatuylonen/wiktextract) 擷取、[kaikki.org](https://kaikki.org/) 發布，授權為 CC BY-SA 4.0（<https://creativecommons.org/licenses/by-sa/4.0/>）。
- [ECDICT](https://github.com/skywind3000/ECDICT)，Copyright (c) 2025 Linwei，MIT 授權：英語 → 簡體中文辭典包改編（擷取、篩選、裁剪）自 ECDICT。

## 授權條款

GPL-3.0-or-later，全文見 [LICENSE](../LICENSE)。
