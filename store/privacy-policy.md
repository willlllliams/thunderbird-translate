# Privacy policy

The text below, from "Multi Translate for Thunderbird: privacy policy" to the end, goes into the privacy policy field of the listing on addons.thunderbird.net. A Simplified Chinese version is in [privacy-policy.zh-CN.md](privacy-policy.zh-CN.md).

---

## Multi Translate for Thunderbird: privacy policy

Multi Translate for Thunderbird translates the messages you read in Thunderbird. It has no server of its own and no accounts: its developer receives no data from it, and it sends no statistics, usage data or crash reports to anyone. How much each online service was used is counted on your computer only, as described under "What is stored on your computer".

### What is sent, and to whom

The extension sends message text only when you translate a message or change a setting that changes a translation (the display mode, the languages, the services): with the buttons of the popup, the keyboard shortcuts Alt+A, Alt+S and Alt+R, or automatic translation if you turned it on. It then sends the text of the message's paragraphs to the services of the translation tiers you chose:

| Service | Where the text goes |
| --- | --- |
| Google Translate | translate.googleapis.com |
| Microsoft Translator | edge.microsoft.com, or with your own Azure Translator key the endpoint of your Azure resource (api.cognitive.microsofttranslator.com by default) |
| DeepLX | the DeepLX server whose address you entered |
| DeepL API | api.deepl.com, or api-free.deepl.com for a key that ends in ":fx", or the address you entered |
| Baidu Translate | fanyi-api.baidu.com |
| Youdao | openapi.youdao.com |
| Caiyun | api.interpreter.caiyunai.com |
| An AI service (OpenAI, Anthropic, Google Gemini, DeepSeek and the other presets) | the endpoint of that service shown in the settings, or the address you entered |

With precise translation turned on, the AI service also receives the text of the whole message (up to 20,000 characters) as context, and for a long message one extra request that asks for an analysis of it (summary, glossary of names and terms, tone).

When you ask for the summary and to-dos of a message, with the button "Summary and to-dos" of the popup, a keyboard shortcut you assigned yourself or the "Summary" button above a translated message if you turned it on, or when "Automatic summary" opens it by itself (off by default; "When the message is translated" or "For every opened message"), the AI service of the summary receives the text of the whole message (up to 20,000 characters) together with its sender, date and subject, so that it can name who has to do what and turn "next Wednesday" into a date. With precise translation on, the request also carries the glossary of the analysis described above. When a long message needs that analysis and the summary uses the same AI service and model as tier 3, one request asks for both, and the message with its sender, date and subject goes to that service once. Nothing is sent for a summary unless you ask for one or turn on "Automatic summary".

### Images

The images of a message are sent only when you turn on precise translation, and then only:

- in the image translation mode "Ask under each image" (the default), when you click "Translate image text" under an image: that image only;
- in the mode "On", by themselves when you translate a message: the first images that pass the filters below, in the order of the message.

At most five images per message are sent (the default), counted for the message on screen whatever the extension draws again; translating the message again with "Retranslate" counts anew.

What is sent is the image itself, scaled down to at most 1568 pixels on its longer side (the default) and encoded again as JPEG, which drops its file name and metadata such as EXIF, together with the prompt and one line naming its place in the message and the target language. With "Use the message context" on, the glossary of names and terms that precise translation made of the message goes with it, but only to the service of tier 3 or to a service you also allowed to receive the text of messages; the consent panel then says so. At most 6 MB of images per message are sent (the default). The image goes to the vision service: the AI service of tier 3, or another AI service you chose for images, at the endpoint listed above.

Never sent: remote images that Thunderbird does not show (remote content blocked for the message, or an image that failed to load), tracking pixels, images with more than 40 megapixels, images under the size limits of the settings (100 pixels on the shorter side, 40,000 pixels of area, 4 KB of file by default), animated images unless you choose to send their first frame, and attachments that are not images. Images in a signature are not sent by default; the settings can turn this filter off.

A remote image, one that Thunderbird loads from the internet, takes part only when Thunderbird already shows it, that is when you allowed remote content for the message or its sender. To read its bytes the extension needs the access to remote images. Thunderbird asks you for it, as access to your data for all websites, when you click "Allow reading remote images" in the popup or on the settings page; the extension never asks by itself. With that access the extension requests the image once more from its server, at the address the message names, without cookies and without a referrer. The server therefore receives a second request from your IP address, like the one when Thunderbird showed the image. In the mode "On" this request goes out when the translation of the message starts; in the mode "Ask under each image" only when you click "Translate image text" under the image. The extension reads only http and https addresses that an image of the message on screen names, at most 15 MB per image, and only from a host on the public internet: an address on your computer or in your local network (localhost, a private or link-local IP address, a name such as printer.local) is never requested. The extension follows a redirect of the image server; when the redirect ends on your computer or in your local network, the extension drops the answer without reading it, so nothing of it is sent. A name that the DNS of your network resolves to a private address cannot be told apart, because the extension does not resolve names. The same access also covers an address you type for a service, which then needs no prompt of its own; the extension uses it for nothing else, and the settings page names the services that would lose their access together with it. Removing the access on the settings page or in the add-on manager ends the reading of remote images.

Together with the text, a service receives the source and target language, and the settings of the request that belong to it: for an AI service the model, the prompt, the temperature and the thinking switch (a request to OpenRouter also carries the header `X-Title` with the name of the extension, which OpenRouter uses to attribute traffic to an application); for Baidu and Youdao your app ID and a signature computed from your key, which itself is not sent; for DeepL the formality and the variant of English or Portuguese. An API key you saved is sent only to its own service. The recipients of a message and its attachments that are not images are never sent; its image attachments only as described under Images, its sender, date and subject only with a summary, as described above. Each service handles the text under its own privacy policy.

### What the extension reads in Thunderbird

To translate the images of a message, the extension reads the image parts of the message on screen with `messages.getAttachmentFile()`: the images of the body and the image attachments that pass the filters above, no other attachment. It reads them on your computer when the translation of the message starts, to find results it already has and to apply its filters, and only from the message that was on screen when the translation started, while it is still on screen; an image leaves your computer only as described above. For a remote image it reads the HTML of the message on screen with `messages.getFull()`, on your computer, to check that the message names the address of the image. For a summary the extension reads the sender, date and subject of the message on screen (the permission "Read your email messages", `messagesRead`, which also covers the image parts and the HTML of the message above). The extension reads no account settings and stores none of this; apart from the images described above, only the sender, date and subject of a message it summarizes leave your computer.

### Your consent

Before the text of a message first goes to an online service, a panel above the message names the service and the address its requests go to, and says what is sent. Nothing is sent to that service until you click "Allow…" in the panel and then "Allow" in the window of the extension that opens (the popup of the message header button): a message can restyle what it shows, but not a window of the extension, so it cannot make you allow by a click elsewhere. The panel says what is sent: the paragraphs of the message for a translation, with precise translation the whole message, and for a summary the whole message with its sender, date and subject. A summary uses the same consent as the translation: a service you allowed for one is not asked again for the other, and before its AI service first receives a message for a summary, the same panel appears, also for a summary that "Automatic summary" opens by itself. The extension asks once per service and address, records your answer with that address in its settings, and asks again when you change the address of the service. The settings page lists the services you allowed with their addresses, and "Revoke" takes the consent back: requests to the service that still wait in a queue are not sent, and the panel asks again.

Images need a consent of their own, apart from the text: before the first image goes to a service, a panel under the image names the service and its address, says that the image goes scaled down and encoded again without its file name and metadata, and, for Anthropic, Google Gemini and OpenAI, what the service states about its use of the data. Nothing is sent until you click "Allow…" under the image and then "Allow and translate image" in the window of the extension; an image that waits in a queue is not sent once you revoke the consent, turn image translation off or leave the message. With "Ask again for every message" on, the panel asks for every message and records nothing. The settings page lists the services allowed to receive images in a column of their own, each with "Revoke".

When the settings page or the setup guide shows Google Translate (free) or Microsoft Translator (free) as an added service, it sends the fixed test sentence of "Test connection" there once per page, to tell you whether the service can be reached from your network (Google Translate is not available in mainland China, for example). No message text goes with it; like any request, it shows the service your IP address.

Three more requests carry built-in content of the extension and no message of yours, and each starts with your click, so no consent panel comes before them: the button "Translate the sample message" of the setup guide sends the sample message built into the extension to the services of the tiers you set up, an AI service among them with your key; "Test connection" sends one fixed test sentence to the service you tested (for DeepL it only asks, with your key, how much of your plan is used); "Test image" sends a small built-in image with the text "TEST 42" to the vision service you tested. The code marks the first of these as a sample of a page of the extension, which a message cannot send.

The button "Read models" on the settings page and in the setup guide asks an AI service which models it offers you. The request goes to the address of that service with your API key when you click the button, and it carries no text.

The extension connects to the addresses listed in its manifest, to the address of a service you set up, and, after you allowed reading remote images, to the servers of the remote images Thunderbird shows, as described under Images. The manifest grants from the installation only the free routes of Google and Microsoft and the downloads of the offline data below. The address of a service that needs your key (Microsoft with an Azure key, DeepL, Baidu, Youdao, Caiyun and the AI services) and an address you type yourself, such as a local Ollama server or your DeepLX server, need your permission through Thunderbird's own prompt. The extension shows that prompt only when you click "Allow access", "Read models" or "Test connection" on the settings page or in the setup guide, "Test image" for the vision service on the settings page, or "Next" or "Skip this step" in the setup guide after you set the service up there. An update from version 3.0 or earlier keeps the access those services had.

### What is not sent

The offline dictionary and the offline Bergamot models translate on your computer and send nothing. If you use only these two, no message text leaves Thunderbird, and the extension never shows the consent panel.

### Downloads without your data

Two lists and the offline data come from the network, without any message text:

- the list of dictionary packs and the packs themselves, from the GitHub releases of the project (github.com, which redirects downloads to release-assets.githubusercontent.com);
- the list of Bergamot translation models and the model files, from Mozilla (firefox.settings.services.mozilla.com and firefox-settings-attachments.cdn.mozilla.net).

The extension reads the lists when the settings page or the setup guide shows them and, while the dictionary or Bergamot is the service of a tier, when Thunderbird starts, when the settings change and when the popup opens. Packs and models are downloaded only when you click a download button. Like every download, these requests show the server your IP address and the file asked for.

### What is stored on your computer

- The settings, including API keys and the prices and monthly limits you enter, in the extension storage (storage.local) of your Thunderbird profile. They are not encrypted, like the data of other add-ons.
- The counts shown under "Usage and limits" on the settings page, also in storage.local: for each online service and each of its models the number of answered requests and the tokens or characters they used, for today and for each month. They hold no text, sender or subject of a message and are sent to nobody. "Reset usage" deletes them.
- A cache of translations, summaries and the text of images in the extension's IndexedDB storage, up to 5,000 entries by default; up to version 3.1.1 it was in storage.local and moves at the first use. Its keys hold the text or the image they come from only as a hash, but its values are not free of message content: they are the translations, the summaries with their to-dos (the quotes of the message that the to-dos rest on, up to 120 characters each, and the names and dates), the analyses of precise translation (a summary of the message, the names and terms of its glossary and the tone), and the text found in images. The cache also notes which messages you left with their translation or summary open, so that both show again when you open the message again; the message is noted as a hash of its Message-ID. The entries are not encrypted and are not removed by revoking a consent. The settings page turns the cache off and clears it, and "Clear cache" also clears the summaries and analyses the extension keeps in memory.
- The dictionary packs and Bergamot models you downloaded, in the extension's IndexedDB storage.

Removing the extension removes all of this.

### Changes and contact

Changes to this policy are listed in the changelog of the project. Questions and reports: https://github.com/willlllliams/thunderbird-translate/issues
