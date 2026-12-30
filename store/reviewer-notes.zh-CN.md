# 审核员备注（简体中文对照）

本文是 [reviewer-notes.md](reviewer-notes.md) 的中文对照，供开发者核对内容。提交到 ATN 时，“Notes to Reviewers”字段填写英文版。

---

## 测试步骤（不需要账号或密钥）

1. 在测试配置文件中安装 xpi。新手引导会在标签页中打开；点击“退出引导”即可关闭，默认设置可以直接使用。
2. 打开一封非英文邮件，例如正文为这段德语的邮件：“Könnten wir die Abnahme auf Donnerstag, 15 Uhr, verschieben? Am Mittwoch bin ich auf einer Messe in Hamburg.”
3. 按 Alt+A，或点击邮件头工具栏中的“翻译邮件”，再点“翻译此邮件”。文字发往谷歌翻译（默认服务）之前，邮件上方会出现询问面板。点击面板上的“允许…”，邮件头按钮的弹出窗口随即打开并显示同样的问题；在其中点击“允许”后，英文译文显示在每个段落下方。
4. Alt+S 切换到仅译文；再按 Alt+A 恢复原邮件。工具栏按钮的弹出面板提供同样的开关。
5. 离线翻译：在设置页（附加组件管理器中的“选项”）的“翻译服务”中选择“词典（离线）”，点击“添加”和“使用此服务”（第 1 层），再在“词典”部分下载德语 → 英语词典包（2.0 MB，来自本项目的 GitHub Releases），再翻译一次。词典结果先显示，随后被谷歌翻译的结果替换。

AI 服务需要审核员自己的 API 密钥；扩展的其他部分都不依赖 AI 服务。下文所述的摘要和四个需要自有账户的机器翻译服务同样如此。

## 3.1.1 之后的变化

清单与 3.1.1 相比只有版本号不同：没有新增权限，也没有新增主机。

- 同意在扩展的弹出窗口中给出，不再在邮件内的面板中给出，见下一节。唯一新增的 API `windows` 由此而来：按钮不在工具栏中时，弹出页面在单独的窗口中打开；出现下一个问题时扩展聚焦这个窗口，没有问题时关闭它。
- 翻译和摘要共用每个服务的一项同意。面板和弹出窗口写明发送的内容：段落、整封邮件，或整封邮件连同发件人、日期和标题。
- 翻译缓存从 `storage.local` 移到 IndexedDB（见“权限”中的 `storage`）。
- 离开时译文或摘要仍然打开的邮件，再次打开时自动重新显示这两项内容（`src/content/controller.ts` 和 `src/content/summary.ts` 的 `restore()`）。结果只来自缓存：`src/background/service.ts` 中的 `cachedOnly` 在发出任何请求之前返回，缺少结果时什么也不显示。后台脚本把“仍然打开”记为一条缓存记录，键是 Message-ID 的哈希值（`src/background/left-open.ts`）。
- 设置页新增“你还看得懂的语言”：自动翻译跳过这些语言的邮件（`src/content/controller.ts` 的 `maybeAutoStart()`）。语言由 Thunderbird 自带的检测功能在本机判断。列表默认为空。
- 新增“只在需要时使用 AI 层级”，默认关闭：较低的层级翻译邮件，点击弹出面板中的“用 AI 精修”后 AI 服务才收到邮件（`src/content/controller.ts` 的 `refine()`）。同意的方式不变，在这次点击时询问。
- AI 服务的模型字段旁新增“读取模型列表”，向该服务查询它的模型：带用户密钥、不带请求体的 GET，发往接口地址下的 `/models` 或该服务文档写明的地址（`src/background/models.ts`）。请求只在点击后发出，主机尚未授权时先申请授权。返回的名称作为文本列在选择框中。
- 设置页新增“用量与预算”：后台脚本按模型统计每个在线服务当天和每个月得到应答的请求数，以及这些请求所用的 token 数或字符数（`src/background/usage.ts`）。这些数字保存在 `storage.local` 中，不含邮件文字，也不发送给任何人。页面按用户填写的单价算出费用；服务达到用户设置的每月上限后不再收到请求（`src/background/outbound.ts`，发往服务的每个请求都经过这里）。

## 在弹出窗口中给出同意

同意面板位于邮件之中，邮件自带的 CSS（HTML 邮件的 `<style>`）同样作用于面板：邮件可以把表示允许的按钮设为透明并铺满整封邮件，邮件中任何一次点击都会变成允许。因此邮件中的面板只负责询问。它的“允许…”按钮把问题交给后台脚本（经内容脚本的 Port 发送 `consentAsk`，见 `src/background/tabs.ts`），后台脚本用 `messageDisplayAction.openPopup()` 打开这封邮件的弹出窗口；按钮不在工具栏中时，用 `windows.create()` 在单独的窗口中打开 `popup.html?tab=<id>`。弹出窗口和面板一样列出各服务及其主机和发送的内容，并提供“允许”和“取消”（`src/popup/index.ts` 的 `renderConsent()`）；它的回答发给后台脚本（`answerConsent`，只接受扩展页面发来的请求），后台脚本先记录同意，再通知面板。内容脚本没有能记录同意的请求。面板和弹出窗口都不把焦点放在按钮上，阅读时误按一个键不会作出任何回答。后台脚本给每个问题一个随问题变化的编号，弹出窗口回答时带上它所显示问题的编号；问题在此期间变了（面板又询问了另一个服务），这个回答就不记录。翻译和摘要共用每个服务的一项同意。一个标签页至多有一个弹出窗口：下一个问题时聚焦它，没有问题时关闭它（`src/background/consent-window.ts`）。

## 由点击触发、发送内置内容的请求

有三种请求不经同意面板就到达服务，因为它们发送的是扩展内置的内容，不含用户的邮件，并且都由扩展页面上的一次点击触发。新手引导的“翻译示例邮件”按钮把页面内置的示例邮件发给所设置层级的服务，其中 AI 服务会带上密钥；`src/background/service.ts` 的 `translateForPage()` 对这种请求跳过同意检查，是否属于这种请求由 `src/background/tabs.ts` 的 `isExtensionPage(port.sender)` 判定，内容脚本的发送者地址是邮件的地址，因此无法冒充。“测试连接”（`testProvider()`）向被测试的服务发送一句固定的英文句子，“测试图片”（`ImageService.test()`）向被测试的视觉服务发送一张由扩展绘制、写着“TEST 42”的小图。“读取模型列表”（`listModels()`）同样由点击触发，不带任何内容；它和这两种测试一样，后台脚本只接受扩展页面发来的请求（`src/background/router.ts`）。翻译缓存除译文外还保存摘要（含待办的原句，每条 120 个字符）、精翻的分析和图片中识别出的文字；它在 IndexedDB 中，没有加密，隐私政策已经写明。发往 OpenRouter 的请求带有请求头 `X-Title`，内容是扩展名称（`src/background/providers/factory.ts`），OpenRouter 用它归属流量；隐私政策已经写明。

## 免费线路的连接检查

Google 翻译和 Microsoft Translator 的免费线路在一些网络中被屏蔽（Google 翻译在中国大陆不可用）。设置页把其中一项显示为已添加的服务时，或新手引导在机器翻译一步显示它时，页面向它发送一次“测试连接”所用的固定句子（后台脚本的 `testProvider` 请求，在服务显示 0.6 秒后发出，`navigator.onLine` 为 false 时不发送），并显示它是否应答。这次请求不含邮件文字，不需要同意；两个主机都在清单中（`src/options/provider-panel.ts` 的 `reachLine()`）。

## 使用用户自己密钥的机器翻译服务

DeepL、百度翻译、有道智云和彩云小译属于第 2 层机器翻译，各自需要用户在设置页填写自己账户的密钥；没有密钥时预设不会被添加，也不发送任何内容。密钥保存在 `storage.local` 中，只发给它所属的服务，与 AI 服务的密钥处理相同。请求只发往清单中的固定主机：

| 主机 | 服务 | 请求 |
| --- | --- | --- |
| `api.deepl.com`、`api-free.deepl.com` | DeepL API（以 `:fx` 结尾的密钥用第二个主机，其他密钥用第一个） | `POST /v2/translate`，请求头 `Authorization: DeepL-Auth-Key <key>`；“测试连接”读取 `GET /v2/usage`（`src/background/translators/deepl.ts`） |
| `fanyi-api.baidu.com` | 百度翻译 | `POST /api/trans/vip/translate`，签名为应用 ID、文本、salt 和密钥拼接后的 MD5（`baidu.ts`） |
| `openapi.youdao.com` | 有道智云 | `POST /v2/api`，用 Web Crypto 计算 SHA-256 签名（`youdao.ts`） |
| `api.interpreter.caiyunai.com` | 彩云小译 | `POST /v1/translator`，请求头 `X-Authorization: token <token>`（`caiyun.ts`） |

Web Crypto 不提供 MD5，所以 `src/shared/md5.ts` 按 RFC 1321 直接实现（48 行，源代码包中未压缩，用 RFC 的测试向量测试），只用于百度请求的签名。扩展在后台脚本中凭主机权限调用 DeepL，不改动任何请求头，不涉及 `webRequest` 权限。

## 摘要与待办

弹出面板中的“摘要与待办”把当前显示的邮件（正文最多 20,000 个字符，以及通过 `messageDisplay.getDisplayedMessage()` 读取的发件人、日期和标题）发给摘要所用的 AI 服务；用户没有另选时就是第 3 层的服务。摘要沿用翻译的同意：该服务第一次收到邮件文字之前，邮件上方的面板会询问；没有同意时后台脚本拒绝请求（`src/background/service.ts` 的 `summarize()`）。服务返回 JSON 对象，面板（`src/content/summary.ts`）只用 `createElement` 和文本节点构建。“复制为 Markdown”在用户点击时用 `navigator.clipboard.writeText()` 写入剪贴板，失败时改用 `document.execCommand("copy")`；不申请剪贴板权限。清单中的命令 `summarize` 没有默认快捷键。

用自己的 AI 密钥测试：在设置中为第 3 层选择一个 AI 服务，打开第 2 步的德语邮件，在弹出面板中点击“摘要与待办”，并在面板中允许该服务。邮件上方的面板列出摘要、待办、需要回复的问题和日期。

## 自动摘要，以及分析与摘要合并为一次请求

设置页“摘要与待办”部分的“自动摘要”默认关闭。选“翻译邮件时”，邮件开始翻译时打开摘要；选“每封打开的邮件”，每封显示的、有正文的邮件都会打开摘要。它与点击走同一条路径（`src/content/summary.ts` 的 `summaryOpener()`），每封邮件一次：该服务第一次收到邮件文字之前，同意面板会询问；点“取消”后，这封邮件不再自动请求。

开启精翻后，段落放不进一次请求的邮件会先做一次分析（摘要、术语表、语气）。如果摘要与第 3 层使用同一个 AI 服务和模型，并且该服务已被允许接收邮件文字，一次请求就同时写出分析和摘要（`src/background/summary.ts` 的 `buildCombinedSystem()`；`src/background/service.ts` 的 `analysisWithSummary()`）。这次请求发往同一个主机，内容与分开的两次请求相同，即邮件文字及其发件人、日期和标题；请求离开队列时再次检查同意。它不需要额外的权限或主机。

## 图片文字

开启精翻后，AI 服务可以读取当前显示邮件中图片里的文字；结果是图片下方的文字（原文与译文的对照表）。扩展不在图片上绘制任何内容，也不生成图片。

- 处理哪些图片：正文中的图片（`cid:` 和 `data:`），以及 Thunderbird 显示在正文下方的图片附件。远程图片只在 Thunderbird 已经显示它时参与翻译，见下一节。内容脚本还跳过跟踪像素、低于设置中尺寸下限的图片和签名里的图片（`src/shared/image.ts`）。
- 如何读取字节：后台脚本用 `messages.getAttachmentFile(messageId, partName)` 读取部件（`src/background/displayed.ts` 的 `messagePart()`），部件名取自 Thunderbird 给图片的地址，当前邮件的 id 来自 `messageDisplay.getDisplayedMessage()`。两者都只需要 `messagesRead`。只读取图片部件：翻译邮件开始时，读取通过内容脚本过滤的前几张图片的部件，在本机查找缓存结果、检查大小、动图和像素数；文件不是图片的部件，以及文件名与图片地址中的文件名不同的部件，都会被丢弃。只从内容脚本连接时显示的那封邮件读取，并且只在标签页仍显示这封邮件时读取。不读取其他任何附件。
- 何时发送图片：默认模式“图片下询问”下，用户点击某张图片下方的“翻译图片文字”之后；“开启”模式下自动发送，默认每封邮件最多 5 张。图片在后台页中用 `createImageBitmap()` 解码，缩小到长边不超过 1568 px，再用 `OffscreenCanvas` 重新编码为 JPEG，文件名和元数据随之丢弃（`src/background/images.ts`），然后经 AI SDK 发给视觉服务（用户没有另选时即第 3 层的 AI 服务）。
- 同意：图片有单独的列表 `imageConsent`，与文字的同意分开。第一张图片发给某个服务之前，图片下方的面板写明服务、主机、发送的内容，以及 Anthropic、Gemini 或 OpenAI 公布的数据政策；没有同意时后台脚本拒绝图片请求（`ImageService.request()`），并在请求离开队列时再次检查同意、模式和服务，所以撤销之后仍在队列中的图片不会发送；内容脚本离开时，它仍在等待的请求会被中止。精翻的术语表只随图片发给第 3 层的服务，或同时被允许接收邮件文字的服务。设置页列出并可撤销已允许接收图片的服务。
- 不需要额外的权限或主机：视觉服务就是各个 AI 预设，其默认接口地址是清单中的可选主机权限，在设置该服务时申请（见“权限”一节）。

不用 AI 密钥测试（确认面板，以及确认之前不发送任何内容）：

1. 在设置的“翻译服务”中选择 OpenAI，点击“添加”，再点击“使用此服务”（第 3 层）和“授权访问”；Thunderbird 会询问是否允许访问 api.openai.com。这些步骤都不需要密钥。“精翻”下方的图片设置呈灰色，并带有“开启精翻”按钮；点击它。之后“图片翻译”显示“图片下询问”。
2. 给自己发一封邮件，正文或附件中带一张至少 200 × 200 像素的图片，打开后按 Alt+A。邮件上方的面板这时询问谷歌翻译和 OpenAI；点击“允许…”，再在弹出窗口中点击“允许”后，各段落显示谷歌翻译的译文，并标有“AI 翻译失败”，因为 OpenAI 没有密钥。
3. 图片下方出现“翻译图片文字”按钮。点击后，图片发往 OpenAI 之前，图片下方的面板会询问。“取消”会恢复按钮；“允许…”打开显示这个问题的弹出窗口，在其中点击“允许并翻译图片”才发送请求，没有密钥时图片下方显示“OpenAI：缺少 API 密钥”。

使用自己的 AI 密钥时，结果以表格显示在图片下方；设置页视觉模型下方的“测试图片”会发送一张写着“TEST 42”的内置图片。

## Thunderbird 已经显示的远程图片

营销邮件的文字常在远程图片里。图片翻译在以下条件下处理远程图片（`http:`/`https:`）：

- 只处理 Thunderbird 已经显示的图片：内容脚本只在 `complete` 为真且 `naturalWidth` 大于 0 时接收 http(s) 地址的 `<img>`，即用户允许了这封邮件或其发件人的远程内容，并且图片已经加载（`src/content/images.ts` 的 `consider()`）。被阻止或加载失败的远程图片从不请求；邮件上方的提示统计它们的数量，并说明需要显示远程内容。
- 字节的来源：内容脚本无法读取已显示 `<img>` 的像素。Gecko 在画布上绘制其他来源的图片后把画布标记为只写（`CanvasUtils::DoDrawImageSecurityCheck`）；对扩展的例外只适用于主体属于扩展自身的图片，而邮件中图片的主体是它所在的远程服务器。所以后台脚本用 `fetch()` 重新请求图片（`src/background/remote-images.ts` 的 `fetchRemoteImage()`）：`credentials: "omit"`、`referrerPolicy: "no-referrer"`、`cache: "default"`、20 秒超时、最多 15 MB，读取前按 Content-Length 检查，读取流时再检查一次（`src/shared/download.ts` 的 `readBody()`）。只接受 http 和 https，不接受带用户名或密码的地址。类型为 `application/octet-stream` 或没有类型的响应，只有开头字节是 PNG、GIF、JPEG 或 WebP 时才算图片。
- 只读公共主机：本机和局域网中的地址从不请求（`src/shared/hosts.ts` 的 `isPublicHost()`：不含点的名称，`localhost`、`.local`、`.internal`、`.home.arpa` 等名称，IPv4 的私有、回环、链路本地、CGNAT 和保留地址段，以及对应的 IPv6 地址，包括 IPv4 映射、NAT64 和 6to4 地址；十进制、十六进制、八进制和缩写形式的 IPv4 已由 URL 解析器规范化）。`fetch()` 跟随重定向；扩展看不到中间各跳及其 `Location`（`redirect: "manual"` 只返回不透明响应），所以还检查最终地址 `response.url`，终点在上述主机上的响应不读取、直接丢弃。中间那次请求仍会发出，不带 Cookie；它的响应不进入扩展，也不发给任何服务。DNS 把域名解析到私有地址的情况拦不住，因为扩展没有 `dns` 权限。只有 e2e 构建通过 `src/hooks/servers.ts` 的 `localImageOrigin` 读取 127.0.0.1 上的模拟服务器，其他构建中这个值为 undefined。
- 请求时机：“开启”模式下，在开始翻译邮件时请求前若干张图片（至多每封上限的两倍）；“图片下询问”模式下，只在点击图片下的按钮之后请求。“询问”模式的预读不访问网络：它只通过一条缓存记录找到以前的结果，这条记录把同一封邮件中的地址对应到上次翻译时字节的 SHA-256。
- 绑定到当前显示的邮件：地址必须出现在内容脚本所属邮件的 HTML 的某个图片（`src`、`srcset`）中。HTML 用 `messages.getFull()`（`messagesRead`）读取，用 `DOMParser` 解析，不加载任何内容（`displayed.ts` 的 `messageImageAddresses()`）；标签页也必须仍在显示这封邮件。`srcset` 按 HTML 的解析规则拆分，带逗号的地址（图片 CDN 的变换参数）保持完整。内容脚本无法让扩展读取其他地址；重定向可以，但只限公共主机（见上文）。
- 权限：使用清单中的可选主机权限 `http://*/*` 和 `https://*/*`。扩展只在用户点击时申请：邮件头按钮弹出窗口中的“允许读取远程图片”，或设置页图片设置下的同名按钮。内容脚本没有 permissions API，所以图片下方的按钮和邮件上方的提示让后台脚本用 `messageDisplayAction.openPopup()` 打开弹出窗口（Thunderbird 113 起不需要用户操作），由用户在弹出窗口中点击。没有权限时，后台脚本对图片请求回答 “access”，不读取任何内容（`ImageService.request()`、`mayRead()`）。设置页的“撤销权限”调用 `permissions.remove()`。
- 其余规则与其他图片相同：过滤、按服务和主机记录的同意、每封邮件的上限、缩放和 JPEG 编码、缓存（键为字节的 SHA-256），以及内容脚本离开时中止请求。

不用 AI 密钥测试：

1. 和上文一样，为第 3 层选择 OpenAI 并开启精翻；“图片翻译”保持“图片下询问”。
2. 打开一封带有至少 200 × 200 像素远程图片的邮件（营销邮件），在 Thunderbird 显示于邮件上方的提示条中点击“显示远程内容”（或为该发件人设置允许）。按 Alt+A。
3. 每张通过过滤的远程图片下方出现“翻译图片文字”按钮，邮件上方的提示统计等待权限的远程图片。点击按钮，邮件头按钮的弹出窗口打开，其中有“允许读取远程图片”。点击它，Thunderbird 询问是否允许访问所有网站的数据。
4. 允许之后，图片被重新读取，图片下方的确认面板在发往 OpenAI 之前询问；没有密钥时，点击“允许…”和弹出窗口中的“允许并翻译图片”后以“OpenAI：缺少 API 密钥”结束。
5. 打开一封远程内容被 Thunderbird 阻止的邮件并按 Alt+A：扩展不为其中的图片发出请求，邮件上方的提示写明有几张远程图片没有加载。

## 源代码与构建

xpi 中的脚本由 esbuild 打包并压缩，因此随提交附上源代码包。包内的 `SOURCE-BUILD.md` 写明步骤：Node.js 24.21.0 和 npm 11.19.0（Ubuntu 24.04 或 Windows），依次运行 `npm ci`、`npm run build`。产物 `web-ext-artifacts/thunderbird-translate-<version>.xpi` 与提交的 xpi 逐字节相同，可用 `sha256sum` 核对。`npm ci` 之后构建不需要联网：Bergamot 引擎随源代码包提供，构建时按固定的 sha256 校验。源代码包不含测试、文档和端到端测试构建的代码（`src/e2e/`），常规构建都不读取这些文件；`src/e2e/` 的文件或 `experiment_apis` 条目进入常规构建时，构建会中止。

## 权限

| 权限 | 用途 |
| --- | --- |
| `messagesRead` | 当前显示邮件的邮件头：内容脚本运行在邮件正文中，看不到邮件头，所以后台脚本用 `messageDisplay.getDisplayedMessage()`（`src/background/displayed.ts`）读取它的发件人、日期和标题，供摘要使用；内容脚本连接时还读取它的 Message-ID，用来判断这封邮件的译文或摘要在离开时是否仍然打开。其中只有 Message-ID 的哈希值保存在缓存中。图片翻译用同样的方式读取当前邮件的 id，并用 `messages.getAttachmentFile()`（`displayed.ts` 的 `messagePart()`）读取它的图片部件，见上文：只读正文图片和图片附件，从不读取其他附件。处理远程图片时用 `messages.getFull()`（`displayed.ts` 的 `messageImageAddresses()`）在本机读取当前邮件的 HTML 部分，只用来核对邮件中是否出现该图片地址，读到的内容不保存也不发送。 |
| `messagesModify` | 后台脚本用 `messageDisplayScripts.register()`（`src/background/content-scripts.ts`）在显示的邮件中显示译文，并用 `tabs.executeScript()`/`insertCSS()` 把同一脚本注入扩展启动时已经打开的邮件。Thunderbird 只在有这项权限时允许这两种操作（没有它时 `messenger.messageDisplayScripts` 不存在，已在 Thunderbird 156 中验证）。扩展不修改任何已保存的邮件。 |
| `sensitiveDataUpload` | 显示的邮件文字会发往用户选定的翻译服务；用户请求摘要或开启了自动摘要时，整封邮件连同发件人、日期和标题发往摘要所用的 AI 服务；第一次发往每个在线服务之前，用户在邮件上方的面板中确认，确认连同该服务的主机一起记录。邮件中的图片发往用户选定的视觉服务，之前另有图片下方面板中的单独确认 |
| `storage` | 设置、新手引导的状态和“用量与预算”的用量数字，保存在 `storage.local` 中（通过 `src/shared/ext.ts` 的封装调用，所以 linter 看不到这些调用）；翻译缓存保存在 IndexedDB 中，每条一个记录；3.1.1 保存在 `storage.local` 中的列表在首次使用时迁入（`src/background/cache.ts`） |
| `unlimitedStorage` | IndexedDB 中的离线词典包（每个 0.3 至 3.6 MB）、Bergamot 模型（每个方向 13 至 48 MB）和翻译缓存，不能被浏览器清除 |
| 主机权限 | 只列出不需要账户就能使用的地址：谷歌翻译、微软翻译的免费线路（`edge.microsoft.com`）、Mozilla Remote Settings 及其附件 CDN（Bergamot 模型），以及 GitHub 和它的发布下载主机（词典包）。列表是 `src/shared/hosts.ts` 的 `FIXED_HOSTS`，单元测试保证它与清单一致。 |
| 可选，逐条列出：需要用户密钥的服务的 24 个默认主机 | 使用 Azure 密钥的微软翻译、DeepL 的两个地址、百度翻译、有道智云、彩云小译和 18 个 AI 预设的默认接口地址（`src/shared/hosts.ts` 的 `KEYED_HOSTS`，单元测试保证它与清单和预设一致）。这类服务在用户填写密钥之前不发送任何请求，所以在设置服务时申请主机权限：设置页和新手引导中该服务下的“授权访问”、“读取模型列表”、“测试连接”，视觉服务的“测试图片”，或新手引导中的“下一步”和“跳过此步”；没有权限时，翻译报错“扩展尚未获准连接……”。 |
| 可选的 `http://*/*`、`https://*/*` | 用户填写的接口地址（Ollama、LM Studio、DeepLX、Azure、自定义 OpenAI 兼容服务）。用户点击“授权访问”、“读取模型列表”或“测试连接”时，设置页用 `permissions.request()` 只申请这一个主机；没有权限的主机，后台脚本拒绝发送。用户在弹出窗口或设置页点击“允许读取远程图片”时，同时申请这两个模式，用来重新读取 Thunderbird 已经显示的远程图片（见上文）；没有这次点击就从不申请。 |

## 第三方代码

- 打包进脚本的 npm 包：Vercel AI SDK（`ai` 和各个 `@ai-sdk/*` 服务商包）、`zod` 和 `fzstd`，以及它们的依赖。xpi 中的 `THIRD-PARTY-NOTICES.txt` 列出每个打包进去的包及其版本、许可证和版权声明；构建根据 esbuild 实际读取的文件生成这份清单，缺少任何一个包时构建中止。
- `bergamot-translator.js` 和 `bergamot-translator.wasm.zst`：Mozilla 的 Bergamot 翻译引擎，与 Firefox 和 Thunderbird 自带的文件相同，未作修改（MPL-2.0）。源代码包中的 `VENDOR.md` 声明了这两个文件，来源与哈希值见英文版的表格。

内容安全策略中的 `'wasm-unsafe-eval'` 只用于在 worker 中编译这个随包提供的引擎。扩展自己的脚本不调用 `eval` 或 `Function` 构造器。随包的 zod 库（位于 `chunks/llm-*.js`，与 AI SDK 一起加载）含有用 `Function` 构造器生成函数的代码：一个特性探测、一个可选的对象 schema 编译器，以及没有任何调用方的 `z.compile()`。扩展在创建任何 schema 之前设置 `z.config({ jitless: true })`（见 `src/background/translators/zod-config.ts`），这些代码因此都不会运行；内容安全策略不含 `'unsafe-eval'`，同样会拦截它们。

AI 译文中的 Markdown 按格式显示。`src/shared/markdown.ts` 用 `createElement`、`createTextNode` 和 `setAttribute` 构建这些内容，从不把译文赋给 `innerHTML`；元素只有 `strong`、`em`、`code`、`del`、`a`、`ul`、`ol`、`li` 和 `br`，链接只在地址以 `http:`、`https:` 或 `mailto:` 开头时才带地址。图片的回答另加 `p`、`table`、`thead`、`tbody`、`tr`、`th` 和 `td`，构建方式相同；单元格最多带 `tt-align-center` 或 `tt-align-right` 这一个类名。

## 运行时下载的是数据

扩展不下载任何代码。用户请求时，它下载：

- 词典包：来自本项目 GitHub Releases 的 gzip 压缩制表符分隔词表，存储前按发布索引中的 sha256 校验；
- Bergamot 模型：来自 Mozilla Remote Settings 的 Marian 模型、词表和候选词表文件，与 Firefox 翻译功能使用的文件相同，存储前按 Remote Settings 记录中的 sha256 校验。

两者都只作为数据，由词典查词和随包的引擎读取。

## http://localhost 预设

Ollama 和 LM Studio 是运行在用户自己电脑上的 AI 服务器。它们的预设指向 `http://localhost:11434/v1` 和 `http://localhost:1234/v1`，即回环地址：这些请求不会离开这台电脑，接口地址字段下方也注明了这一点。它们仍然需要用户授予的可选主机权限。其他任何 `http://` 地址都是用户自己填写的。

## webext-linter

用 thunderbird/webext-linter 2.3.2 检查 3.4.0 的 xpi，并用 `--sca-root` 指向解压后的源代码包（审核 schema 为 Thunderbird 162.0.1 的 release-mv2）。unsafe-html 检查和依赖的已知漏洞检查都没有报告任何问题。它把 `messagesRead` 对应到四处调用（两处 `messageDisplay.getDisplayedMessage`、`messages.getAttachmentFile` 和 `messages.getFull`，都在 `src/background/displayed.ts` 中），判为通过。所有 API 权限、6 个主机权限和可选权限（需要密钥的服务的 24 个主机，以及 `http://*/*`、`https://*/*`）都是 schema 认识的条目，6 个主机权限也通过了宽泛主机检查。远程图片的 `fetch()`（`src/background/remote-images.ts`）以参数传入 fetch 函数，所以用户数据外传检查没有列出它：它只发送一个不带 Cookie、来源页和请求体的 GET，只请求当前显示邮件 HTML 中写明的、位于公共主机上的地址，并且只在用户允许读取远程图片之后。以下调用不需要 schema 中的权限：`messageDisplayAction.openPopup()`（打开弹出窗口，显示同意面板的问题或“允许读取远程图片”）、`windows.create()`（按钮不在工具栏中时在单独的窗口中打开弹出页面）、翻译缓存、词典包和 Bergamot 模型所用的 `indexedDB`、针对可选主机的 `permissions.request()` 和 `permissions.remove()`、“复制为 Markdown”所用的 `navigator.clipboard.writeText()`。剩余项目：

- sync-xhr（`bergamot-translator.js` 第 63、70 行）：Mozilla 原版胶水脚本中 Emscripten 文件加载器的两个同步 `XMLHttpRequest`。扩展不会执行到它们：worker 自行读取 wasm，并以 `wasmBinary` 传给 `loadBergamot()`（`src/offline/bergamot/worker.ts`、`worker-core.ts`），胶水脚本因此跳过加载器。这个文件已在 `VENDOR.md` 中声明；在源代码审核模式下，linter 只从源代码包读取 vendoring 声明，所以把 xpi 中的副本当作自写代码扫描。
- 第三方来源无法自动审计（info）：胶水脚本没有发布在 npm 上，来源是 Firefox 仓库的固定提交，sha256 一致。
- 本地化名称（de、es、fr、pt_BR、ru、vi）：“für”“para”“pour”“para”“для”“cho”都是“for”的意思，每个名称都是“<名称> for Thunderbird”的形式。
- 可能未使用的权限 `sensitiveDataUpload`、`storage`、`unlimitedStorage`：见上文“权限”。
- 可能未使用的文件：`bergamot-translator.js` 由 `bergamot-worker.js` 用 `importScripts()` 加载，`bergamot-translator.wasm.zst` 由它用 `fetch()` 读取；`welcome.html`（及 `welcome.css`）是新手引导，安装后以及从弹出面板和设置页通过 `tabs.create()` 打开。
- 针对 `fetch()` 调用的用户数据外传检查：`src/offline/bergamot/manager.ts`（从 Mozilla 读取模型列表和模型文件，两处调用）和 `src/offline/bergamot/index.ts`（它使用的 fetch）不发送用户数据；`src/offline/bergamot/worker.ts` 和 `src/shared/i18n-ext.ts` 读取扩展自身的文件。邮件文字只在用户通过同意面板后发往翻译服务。
- 构建过程审核和 `package.json` 的构建配置（未声明的构建来源，unsure）：只有 `npm ci` 和 `npm run build`；`package.json` 中没有生命周期脚本。
