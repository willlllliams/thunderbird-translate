// What each run of the end-to-end test must have seen, and the line it prints: from the report of the probe in the
// extension (src/e2e/content.ts, src/e2e/welcome.ts), what the set-up told (`ready`) and the requests the mock server
// received (`calls`). A check calls expect(ok, message, detail) for everything it asserts, so one run names all its
// failures; run.mjs has checked before that the set-up worked and that the probe reported no error.

const TIER_ORDER = ["dictionary", "machine", "ai"]
const CJK = /[一-鿿]/
/** Letters and digits only, for comparing a translation with the text it came from. */
const words = (s) => s.replace(/[^\p{L}\p{N}]+/gu, " ").trim()
const online = (calls) => calls.filter((x) => x.type === "google" || x.type === "ai")
const progress = (state) => `${state?.done ?? "?"} of ${state?.total ?? "?"} paragraphs translated`

/** Each paragraph has the answers of the three tiers, in their order. */
function expectTiers({ expect, c }, events, round = "") {
  const requests = Map.groupBy(events, (e) => e.id)
  expect(requests.size === c.paragraphs, `${round}expected ${c.paragraphs} requests, one per paragraph`, requests.size)
  for (const [id, answers] of requests) {
    expect(JSON.stringify(answers.map((e) => e.tier)) === JSON.stringify(TIER_ORDER) && answers.every((e) => e.ok), `${round}request ${id}: tiers arrived as ${answers.map((e) => `${e.tier}:${e.ok}`).join(", ")}`, answers.filter((e) => !e.ok).map((e) => e.text))
  }
}

function checkMessage(run) {
  const { expect, c, ready, report, calls } = run
  expect(ready.packs?.includes("en>zh-Hans"), "dictionary pack not installed", ready.packs)
  // The Bergamot worker started its wasm engine and then refused the request without model files.
  expect(ready.bergamotWorker === "no model file for en → zh-Hans", "Bergamot worker did not start its engine", ready.bergamotWorker)
  const original = words(report.originalText ?? "")
  const units = c.paragraphs

  // Paragraphs and the final AI translations in bilingual mode.
  const translated = report.translated
  expect(translated?.state?.total === units, `expected ${units} paragraphs`, translated?.state)
  expect(translated?.state?.done === units && translated.state.failed === 0, "not every paragraph has the AI translation", translated?.state)
  expect(translated?.shown?.length === units, `expected ${units} translations on screen`, translated?.shown?.length)
  for (const s of translated?.shown ?? []) {
    const ok = s.mode === "bilingual" && s.mark === null && s.text.startsWith("[AI bilingual] ") && original.includes(words(s.text.slice(15)).slice(0, 40))
    expect(ok, "final bilingual translation is not the AI translation of a paragraph", s)
  }

  // The Markdown of the AI translations: the label in bold, the link where the paragraph has "report", a line break where a
  // paragraph of the plain-text message keeps one (the quote), no other element.
  const rendered = translated?.shown ?? []
  expect(rendered.length > 0 && rendered.every((s) => s.tags[0] === "strong" && s.tags.every((tag) => ["strong", "a", "br"].includes(tag))), "an AI translation does not show its Markdown as bold text, links and line breaks", rendered.map((s) => s.tags))
  const links = rendered.flatMap((s) => s.links)
  expect(links.length > 0 && links.every((l) => l.href === "https://example.com/report" && l.rel === "noopener noreferrer"), "no AI translation shows the link of its Markdown", links)
  // The style of the translations reaches the rendered elements.
  const style = translated?.style
  expect(style && style.strong.color === style.block.color && style.strong.fontSize === style.block.fontSize && Number(style.strong.fontWeight) >= 600, "the bold text of an AI translation does not take the colour and size of its translation", style)

  // Tier order per paragraph request: dictionary, then Google, then AI.
  const first = report.events.filter((e) => e.phase === "translate")
  expectTiers(run, first)

  // Provisional translations of the lower tiers were on screen before the AI result.
  const provisional = first.flatMap((e) => e.shown).filter((s) => s.mark === "provisional")
  expect(provisional.some((s) => CJK.test(s.text) && !s.text.startsWith("[")), "no provisional dictionary translation was shown", provisional.slice(0, 3))
  expect(provisional.some((s) => s.text.startsWith("[G] ")), "no provisional Google translation was shown", provisional.slice(0, 3))
  // Machine translation keeps the asterisks of its answer as text.
  const google = provisional.filter((s) => s.text.startsWith("[G] "))
  expect(google.every((s) => s.tags.length === 0 && /^\[G\] \*[\s\S]*\*$/.test(s.text)), "a provisional Google translation does not show its asterisks as text", google.slice(0, 3))

  // Translation-only: only the AI tier is requested again, with the translation-only prompt.
  const second = report.events.filter((e) => e.phase === "mode")
  expect(second.length === units && second.every((e) => e.tier === "ai" && e.ok), "after the mode switch only the AI tier must answer, once per paragraph", second.map((e) => `${e.tier}:${e.ok}`))
  const only = report.translationOnly
  expect(only?.shown?.length === units, "translation-only: wrong number of translations", only?.shown?.length)
  for (const s of only?.shown ?? []) {
    expect(s.mode === "only" && s.mark === null && s.text.startsWith("[AI translation-only] ") && s.tags[0] === "strong", "translation-only shows something other than the rendered AI translation", s)
  }

  // Requests the mock server saw, split at the mode switch and at the retranslation.
  const switchAt = calls.findIndex((x) => x.type === "mark" && x.command === "toggle-display-mode")
  const retranslateAt = calls.findIndex((x) => x.type === "mark" && x.command === "retranslate")
  expect(switchAt !== -1, "the mode switch command never reached the background script")
  expect(retranslateAt > switchAt, "the retranslate command never reached the background script")
  const before = calls.slice(0, switchAt)
  const after = calls.slice(switchAt + 1, retranslateAt)
  const retranslated = calls.slice(retranslateAt + 1)
  const ai = (list) => list.filter((x) => x.type === "ai")
  expect(before.some((x) => x.type === "google"), "Google was not requested")
  expect(ai(before).length > 0 && ai(before).every((x) => x.mode === "bilingual"), "AI requests before the switch must use the bilingual prompt", ai(before))
  expect(!after.some((x) => x.type === "google"), "Google was requested again after the mode switch", after)
  expect(ai(after).length > 0 && ai(after).every((x) => x.mode === "translation-only"), "AI requests after the switch must use the translation-only prompt", ai(after))
  expect(ai(calls).every((x) => x.model === "e2e-model" && x.auth === "Bearer e2e-test-key"), "AI requests carry the wrong model or key", ai(calls)[0])

  // Restoring gives back the original DOM.
  const restored = report.restored
  expect(restored?.identical === true, "the restored message differs from the original", restored && { original: restored.original, after: restored.after })
  expect(restored?.leftovers === 0 && restored?.styleLeft === false, "elements of the extension remain after restoring", restored)
  expect(restored?.state?.active === false, "the content script still reports itself active", restored?.state)

  // Translated again: every paragraph from what the page remembers, nothing requested.
  const cachedAt = calls.findLastIndex((x, i) => i < retranslateAt && x.type === "mark" && x.command === "toggle-translation")
  expect(cachedAt > switchAt && !calls.slice(cachedAt, retranslateAt).some((x) => x.type === "google" || x.type === "ai"), "translating again requested a service", calls.slice(cachedAt, retranslateAt))
  expect(report.events.every((e) => e.phase !== "cached"), "translating again asked the background", report.events.filter((e) => e.phase === "cached"))
  expect(report.cached?.state?.done === units && report.cached.shown?.every((s) => s.mode === "only" && s.text.startsWith("[AI translation-only] ")), "translating again does not show the remembered AI translations", report.cached)

  // Retranslation: every tier answers again for every paragraph, in tier order, with provisional results on the way.
  const third = report.events.filter((e) => e.phase === "retranslate")
  expectTiers(run, third, "retranslation: ")
  expect(third.flatMap((e) => e.shown).some((s) => s.mark === "provisional"), "retranslation: no provisional translation was shown")
  expect(retranslated.some((x) => x.type === "google"), "retranslation: Google was not requested again", retranslated)
  expect(ai(retranslated).length > 0 && ai(retranslated).every((x) => x.mode === "translation-only"), "retranslation: AI requests must use the translation-only prompt of the current mode", ai(retranslated))
  const again = report.retranslated
  expect(again?.state?.done === units && again.state.failed === 0 && again.shown?.length === units, "retranslation: not every paragraph has the AI translation", again?.state)
  for (const s of again?.shown ?? []) {
    expect(s.mode === "only" && s.mark === null && /^\[AI translation-only #\d+\] /.test(s.text) && s.tags[0] === "strong", "retranslation shows something other than the new AI translation", s)
  }
}

/** Automatic translation translated the message alone. */
function checkAuto(run) {
  const { expect, c, report, calls } = run
  const translated = report.translated
  expect(translated?.active === true, "the message is not translated", translated)
  expect(translated?.state?.total === c.paragraphs && translated.state.done === c.paragraphs && translated.state.failed === 0, `expected ${c.paragraphs} translated paragraphs`, translated?.state)
  expect(translated?.shown?.length === c.paragraphs, `expected ${c.paragraphs} translations on screen`, translated?.shown?.length)
  for (const s of translated?.shown ?? []) {
    expect(s.mode === "bilingual" && s.mark === null && s.text.startsWith("[AI bilingual] "), "final translation is not the AI translation", s)
  }
  // Every paragraph went through the three tiers in order: nothing came from the cache.
  expectTiers(run, report.events)
  expect(calls.some((x) => x.type === "google"), "Google was not requested")
  const ai = calls.filter((x) => x.type === "ai")
  expect(ai.length > 0 && ai.every((x) => x.mode === "bilingual"), "AI requests must use the bilingual prompt", ai)
  expect(!calls.some((x) => x.type === "mark"), "a keyboard command was run", calls.filter((x) => x.type === "mark"))
}

/** A message in the target language is left alone. */
function checkAutoSkip({ expect, report, calls }) {
  const skipped = report.skipped
  expect(skipped?.waitedMs >= 2000, "the probe did not wait for a translation that must not start", skipped)
  expect(skipped?.active === false && skipped.shown === 0 && (skipped.state === null || skipped.state.total === 0), "the message was translated", skipped)
  expect(report.events?.length === 0, "a paragraph was requested", report.events)
  expect(online(calls).length === 0, "a service was requested", online(calls))
}

/** Nothing is sent before the user allows it. */
function checkConsent({ expect, c, report, calls }) {
  const panel = report.panel
  expect(panel?.first === true, "the consent panel is not above the message", panel)
  expect(panel?.services?.length === 2 && panel.services[0].startsWith("Google") && panel.services[1].includes("127.0.0.1"), "the panel does not name Google and the AI service with its host", panel?.services)
  expect(panel?.buttons?.length === 2, "the panel needs two buttons", panel?.buttons)
  expect(report.beforeAllow?.tierResults === 0 && report.beforeAllow.active === false && report.beforeAllow.shown === 0, "something was translated before the consent", report.beforeAllow)
  const requests = online(calls)
  // A comparison with a missing time is always false: without the time the check below would pass for nothing.
  expect(typeof report.allowedAt === "number", "the probe reported no time of the consent")
  const early = requests.filter((x) => x.at < report.allowedAt)
  expect(early.length === 0, "a service was requested before the consent", early)
  expect(requests.some((x) => x.type === "google") && requests.some((x) => x.type === "ai"), "Google and the AI service were not both requested after the consent", requests)
  const translated = report.translated
  expect(translated?.active === true && translated.state?.done === c.paragraphs && translated.state.failed === 0, `expected ${c.paragraphs} translated paragraphs after the consent`, translated?.state)
  expect(translated?.panelLeft === false, "the consent panel stayed on screen")
  for (const s of translated?.shown ?? []) expect(s.mark === null && s.text.startsWith("[AI bilingual] "), "final translation is not the AI translation", s)
}

/** The AI tier waits: nothing reaches the AI service before "Refine with AI" and the consent; the refined translation stays. */
function checkRefine({ expect, c, report, calls }) {
  const units = c.paragraphs
  const complete = (seen, text) => seen?.state?.total === units && seen.state.done === units && seen.shown?.length === units && seen.shown.every((s) => s.mark === null && s.text.startsWith(text))
  const { before, refined, again } = report
  expect(complete(before, "[G] ") && before.state.refinable === true, "the lower tiers did not translate every paragraph, or the popup offers no refining", before)
  expect(before?.panel === false, "the consent panel asked for the AI service before the refining")
  expect(report.services?.length === 1 && report.services[0].includes("127.0.0.1"), "the consent panel does not name the AI service alone", report.services)
  const answers = (phase) => report.events.filter((e) => e.phase === phase)
  expect(answers("translate").length === 2 * units && answers("translate").every((e) => e.ok && e.tier !== "ai"), "the first translation is not that of the two lower tiers", answers("translate").map((e) => `${e.tier}:${e.ok}`))
  expect(answers("refine").length === units && answers("refine").every((e) => e.ok && e.tier === "ai"), "the refining asked another tier than the AI tier", answers("refine").map((e) => `${e.tier}:${e.ok}`))
  expect(typeof report.allowedAt === "number" && typeof report.againAt === "number", "the probe reported no times")
  const ai = calls.filter((x) => x.type === "ai")
  expect(ai.length > 0 && ai.every((x) => x.at >= report.allowedAt), "the AI service was not requested, or before the consent", ai)
  expect(complete(refined, "[AI bilingual] ") && !refined.state.refinable, "not every paragraph has the AI translation", refined)
  expect(complete(again, "[AI bilingual] ") && !again.state.refinable, "the refined translation did not come back", again)
  expect(online(calls).every((x) => x.at < report.againAt), "a service was requested for the refined message shown again", online(calls))
}

/** The language codes each machine translator gets for automatic detection into Simplified Chinese. */
const MACHINE_CODES = { deepl: { to: "ZH-HANS", from: "" }, baidu: { to: "zh", from: "auto" }, youdao: { to: "zh-CHS", from: "auto" }, caiyun: { to: "auto2zh", from: "auto" } }

/** One machine translator with a key of its own translated the message. */
function checkMachine({ expect, c, report, calls }) {
  const units = c.paragraphs
  const translated = report.translated
  expect(translated?.state?.total === units && translated.state.done === units && translated.state.failed === 0, `expected ${units} paragraphs translated by ${c.service}`, translated?.state)
  expect(translated?.shown?.length === units && translated.shown.every((s) => s.mark === null && s.tags.length === 0 && s.text.startsWith(`[${c.service}] `)), `a paragraph does not show the translation of ${c.service} as text`, translated?.shown)
  const requests = calls.filter((x) => x.type === "mt" && x.service === c.service)
  expect(requests.length > 0 && requests.every((x) => x.auth), `${c.service}: no request, or one with a wrong key or signature`, requests)
  expect(requests.every((x) => x.to === MACHINE_CODES[c.service].to && x.from === MACHINE_CODES[c.service].from), `${c.service}: wrong language codes`, requests)
  // Batches: fewer requests than units, except for Baidu's standard edition, which sends at most 950 characters per request.
  if (c.service !== "baidu") expect(requests.length < units, `${c.service}: the paragraphs were not batched`, requests.length)
  expect(online(calls).length === 0, "another service was requested", online(calls))
}

/** Every answer is counted in storage.local; at its monthly limit the AI service gets no more requests, and Google's translation stays. */
function checkLimit({ expect, c, report, calls }) {
  const units = c.paragraphs
  const translated = report.translated
  expect(translated?.state?.done === units && translated.state.failed === 0 && translated.shown?.every((s) => s.mark === null && s.text.startsWith("[AI bilingual] ")), "the limit stopped the first translation", translated)
  const before = online(calls).filter((x) => x.at < report.againAt)
  const count = (type) => before.filter((x) => x.type === type).length
  const days = Object.values(report.usage ?? {})
  // The mock server answers every AI request with one input and one output token; Google is counted in the characters sent.
  const [requests, characters, output] = days[0]?.["google-free|"] ?? []
  expect(days.length === 1 && Object.keys(report.usage).every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)), "the usage is not counted under one day", report.usage)
  expect(count("ai") > 0 && days[0]?.["custom|e2e-model"]?.every((n) => n === count("ai")), "the AI requests are not counted with their tokens", [count("ai"), report.usage])
  expect(count("google") > 0 && requests === count("google") && characters > 100 && output === 0, "the characters sent to Google are not counted", [count("google"), report.usage])
  const later = online(calls).filter((x) => x.at >= report.againAt)
  expect(later.length > 0 && later.every((x) => x.type === "google"), "the AI service was requested past its monthly limit", later)
  expect(report.again?.state?.total === units && report.again.shown?.length === units && report.again.shown.every((s) => s.mark === "fallback" && s.text.startsWith("[G] ")), "the translation of Google does not stay once the limit is reached", report.again)
  expect(report.refused?.length === units && report.refused.every((text) => text.includes(`the monthly limit is reached (${2 * count("ai")} of 1)`)), "a paragraph does not say that the monthly limit is reached", report.refused)
}

/** Consent first, then the four parts, the cache and "Regenerate". */
function checkSummary({ expect, report, calls }) {
  const summaries = calls.filter((x) => x.type === "ai" && x.mode === "summary")
  expect(report.beforeAllow?.panel === null && report.beforeAllow.services?.length === 1 && report.beforeAllow.services[0].includes("127.0.0.1"), "the consent panel does not name the AI service alone, or the summary came before it", report.beforeAllow)
  expect(typeof report.allowedAt === "number", "the probe reported no time of the consent")
  expect(!summaries.some((x) => x.at < report.allowedAt), "the AI service got the message before the consent", summaries)
  const first = report.first
  expect(first?.atTop === true && first.open === true && first.copyDisabled === false && first.markup === 0, "the panel is not open at the top of the message with its copy button", first)
  expect(first?.title?.startsWith("Summary and to-dos · ") === true, "the panel does not name the service", first?.title)
  const parts = (first?.parts ?? []).map((p) => [p.heading, p.lines.map((l) => l.text)])
  const expected = [
    ["Summary", ["Anna asks to move the client meeting."]],
    ["To-dos", ["Me: Confirm the new date (due 2026-10-23 · by Thursday)"]],
    ["Questions to answer", ["Anna: Does Thursday work for you?"]],
    ["Dates and meetings", ["Client meeting · 2026-10-23 15:00 · Room 4"]],
  ]
  expect(JSON.stringify(parts) === JSON.stringify(expected), "the panel does not show the four parts of the summary", parts)
  // The quote is words of the message: the to-do is not marked as unverified.
  expect(first?.parts?.[1]?.lines?.[0]?.title === "The meeting with the client has been moved to Thursday morning", "the to-do does not show its quote as hover text", first?.parts?.[1])
  // The message with its header went out once before "Regenerate", whenever the second command arrived; the cache answered it.
  expect(summaries.filter((x) => x.at < report.regenerateAt).length === 1, "the second request of the same summary was not answered by the cache", summaries)
  expect(summaries.length === 2, "Regenerate did not ask the AI service again", summaries)
  expect(summaries.every((x) => x.maxTokens === 800 && x.model === "e2e-model" && x.user?.startsWith("<email from=")), "a summary request carries the wrong limit, model or message", summaries)
  expect(JSON.stringify((report.regenerated?.parts ?? []).map((p) => p.heading)) === JSON.stringify(expected.map(([h]) => h)), "the regenerated summary does not show the four parts", report.regenerated)
  expect(!calls.some((x) => x.type === "google" || (x.type === "ai" && x.mode !== "summary")), "the summary translated the message", calls.filter((x) => x.type !== "mark"))
}

/**
 * The parts of image.eml that get a button: the chart (cid:), the notice and the receipt (attachment).
 * Thunderbird numbers them from the top multipart/mixed (part 1), as in the address of each image (part=1.1.2).
 */
const CHART = "1.1.2"
const NOTICE = "1.1.6"
const RECEIPT = "1.2"

/** The parts of the images under which something appeared: exactly these three. */
const underTheThree = (slots) => (slots ?? []).filter((slot) => slot.button || slot.result || slot.consent).map((slot) => slot.part).sort().join() === [CHART, NOTICE, RECEIPT].join()
/** The slot shows the table of the mock server, open, under the column names of the interface. */
const hasResult = (slot) => slot?.result && slot.result.header.join("|") === "Original|Translation" && slot.result.cells.join("|") === "Umsatz|[AI image] Revenue|Kosten|[AI image] Costs" && slot.result.open
const imageCalls = (calls) => calls.filter((x) => x.type === "ai" && x.image)

/** The requests with an image, each checked for what the settings ask. */
function expectImages({ expect, calls }) {
  const images = imageCalls(calls)
  expect(images.every((x) => x.mode === "image" && x.image.jpeg && x.image.withinLimit && x.model === "e2e-model" && x.maxTokens === 1024 && /^Image \d of the email\. Target language: Simplified Chinese\./.test(x.image.text)), "an image request is no JPEG within the limit, or carries the wrong model, limit or text", images)
  return images
}

function checkImageOff(run) {
  const { expect, report } = run
  const images = expectImages(run)
  expect((report.off?.slots ?? []).length === 0, "something appeared under an image while image translation is off", report.off)
  expect(images.length === 0, "an image was sent while image translation is off", images)
}

function checkImageRemote(run) {
  const { expect, report, calls } = run
  const images = expectImages(run)
  const slots = report.remote?.slots ?? []
  const offer = slots.find((slot) => slot.remote === "/remote/offer.png")
  expect(hasResult(offer) && !offer.result.title.includes("cached"), "the remote banner has no result of its own request", slots)
  expect(slots.every((slot) => slot.remote === "/remote/offer.png"), "something appeared under another image than the remote banner", slots)
  expect(images.length === 1 && images[0].image.text.startsWith("Image 1 "), "mode auto did not send the remote banner alone", images)
  const fetched = calls.filter((x) => x.type === "remote" && x.path === "/remote/offer.png")
  // Thunderbird once to show it, the extension once to read it: the peek keeps the bytes for the upload.
  expect(fetched.length === 2 && fetched.every((x) => !x.cookie), "the remote banner was not requested once by Thunderbird and once by the extension, or a request carried a cookie", fetched)
  expect(report.remote?.notice?.some((line) => line.startsWith("Remote images not loaded: 1.")) && report.remote.leftOut?.unloaded === 1 && report.remote.leftOut.access === 0, "the notice does not count the remote image that did not load", report.remote)
}

function checkImageAuto(run) {
  const { expect, report } = run
  const images = expectImages(run)
  const slot = (part) => report.auto?.find((s) => s.part === part)
  const [chart, notice, receipt] = [CHART, NOTICE, RECEIPT].map(slot)
  expect(hasResult(chart) && chart.result.title.startsWith("Image text · ") && !chart.result.title.includes("cached"), "the chart has no result of its own request", chart)
  expect(receipt?.button === "Translate image text" && !receipt.result, "the receipt beyond the limit does not keep its button", receipt)
  expect(notice?.button === "Translate image text" && !notice.result, "the notice beyond the images peeked at does not get its button", notice)
  expect(images.length === 1 && images[0].image.text.startsWith("Image 1 "), "mode auto did not send the chart alone", images)
  expect(underTheThree(report.auto), "an image other than the chart, the notice and the receipt shows something", report.auto)
}

/** In mode "ask" the three images that may be sent have their button. */
const expectButtons = ({ expect, report }) => expect(underTheThree(report.ask) && report.ask.every((slot) => !slot.button || slot.button === "Translate image text"), "the buttons are not under the chart, the notice and the receipt only", report.ask)

function checkImageSwitch(run) {
  const { expect, report } = run
  const images = expectImages(run)
  expectButtons(run)
  expect(report.auto?.filter(hasResult).length === 3, "mode auto did not show the three results", report.auto)
  expect(images.length === 3 && images.every((x) => x.at > report.switchAt), "mode auto did not send each image once", images)
  expect(report.back?.filter(hasResult).length === 3 && report.back.every((slot) => !slot.button), "back in mode ask the results are not shown at once", report.back)
  expect(!images.some((x) => x.at > report.offAt), "back in mode ask an image was sent again", images)
  expect(report.tierResults === 0, "a change of the image mode translated the paragraphs again", report.tierResults)
}

function checkImageAsk(run) {
  const { expect, report } = run
  const images = expectImages(run)
  expectButtons(run)
  expect(typeof report.allowedAt === "number", "the probe reported no time of the consent")
  expect(!images.some((x) => x.at < report.allowedAt), "the AI service got an image before the consent", images)
  expect(report.panel?.title === "Send this image to Custom OpenAI-compatible?" && report.panel.lines.some((line) => line.includes("127.0.0.1")) && report.panel.lines.some((line) => /1,?568 pixels/.test(line) && line.includes("JPEG")), "the consent panel does not say what is sent where", report.panel)
  expect(report.panel?.slots.find((slot) => slot.consent)?.part === CHART, "the consent panel is not under the clicked image", report.panel?.slots)
  expect(hasResult(report.first?.find((slot) => slot.part === CHART)), "the chart does not show the table with the column names of the interface", report.first)
  // The notice has no Content-Disposition: its bytes arrive all the same.
  expect(hasResult(report.second?.find((slot) => slot.part === NOTICE)), "the notice without Content-Disposition does not show its result", report.second)
  expect(report.second?.filter(hasResult).length === 3, "the notice and the receipt do not show their results after a click without a second question", report.second)
  expect(images.length === 3 && images.filter((x) => x.at < report.cachedAt).length === 3, "the three clicks did not send one request each", images)
  expect(report.restored?.identical === true && report.restored.leftovers === 0, "the message did not come back as it was", report.restored)
  expect(report.cached?.filter((slot) => hasResult(slot) && slot.result.title.endsWith("cached")).length === 3 && report.cached.every((slot) => !slot.button), "translated again, the results do not come from the cache at once", report.cached)
}

/** The notice about missing offline data, muted, gone, and Google instead. */
function checkMissing({ expect, c, report, calls }) {
  const both = ["bergamot:en>zh-Hans", "dictionary:en>zh-Hans"]

  // Both offline tiers lack en -> zh-Hans: one notice above the message with a line for each; every paragraph is failed.
  const first = report.first
  const units = c.paragraphs
  expect(first?.state?.total === units && first.state.failed === units, `expected ${units} failed paragraphs`, first?.state)
  expect(first?.notice?.lines?.length === 2 && first.notice.first === true, "expected the notice above the message with two lines", first?.notice)
  expect(JSON.stringify(first?.entries) === JSON.stringify(both), "the notice lists the wrong entries", first?.entries)

  // "Don't remind me" stores both entries; the notice closes and stays away when translating again.
  expect(JSON.stringify(report.muted) === JSON.stringify(both), "the settings do not hold the muted entries", report.muted)
  expect(report.closed === true, "the close button left the notice on screen")
  expect(report.again?.notice === null && report.again.entries?.length === 0, "a notice or unmuted entries after translating again", report.again)

  // Google without the dictionary (mutes cleared): no offline tier, no notice, every paragraph translated by Google.
  const google = report.google
  expect(google?.notice === null && google.entries?.length === 0, "a notice or entries with Google and no dictionary", google)
  expect(google?.state?.done === units && google.state.failed === 0, "not every paragraph has the Google translation", google?.state)
  expect(google?.shown?.every((s) => s.text.startsWith("[G] ")), "a paragraph shows something other than the Google translation", google?.shown?.slice(0, 3))
  expect(calls.some((x) => x.type === "google"), "Google was not requested")
}

/** The tour and the demo of the tiers step (first run only), then the downloads of the offline step. */
function checkWelcome({ expect, c, report, calls }) {
  const auto = c.name === "welcome-auto"
  if (!auto) {
    // Tiers step: the tour opens at the first selector with the focus on "Next", and Skip closes it. The demo ends with
    // the machine translation (dictionary and Bergamot in use) and, after DeepSeek is chosen for the AI tier, with the AI text.
    expect(report.tour?.target === "tier-dictionary" && report.tour.text && report.tour.focus === "tourNext", "the tour did not open at the first tier selector", report.tour)
    expect(report.tourAfterSkip?.open === false && report.tourAfterSkip.tipHidden === true, "Skip did not close the tour", report.tourAfterSkip)
    const demo = report.demo
    expect(demo?.first === demo?.texts.machine && demo.final === demo.texts.ai && demo.status?.includes("DeepSeek"), "the demo did not end with the highest tier, or did not play again after the choice", demo)
    // AI step: "Read models" offers the models of the mock server that translate, and the chosen one goes into the field.
    const models = report.models
    expect(JSON.stringify(models?.offered) === JSON.stringify(["", "e2e-model", "e2e-model-vision"]) && models.chosen === "e2e-model-vision", "Read models does not offer the models of the service", models)
    expect(calls.filter((x) => x.type === "models").map((x) => x.auth).join() === "Bearer e2e-test-key", "the list of models was not requested once with the key", calls.filter((x) => x.type === "models"))
  }
  const row = (screen, kind, id) => screen?.[kind]?.rows.find((r) => r.id === id)
  const ids = auto ? ["en>zh-Hans", "zh-Hans>en"] : ["en>zh-Hans"]

  // The offline step lists both directions of the mock server in both lists. With English as source language
  // en -> zh-Hans is ticked and zh-Hans -> en is not; with automatic detection both are recommended, labelled and ticked.
  for (const kind of ["dictionary", "bergamot"]) {
    for (const id of ["en>zh-Hans", "zh-Hans>en"]) {
      const r = row(report.offered, kind, id)
      const ticked = ids.includes(id)
      expect(r && !r.installed && r.checkbox?.checked === ticked && r.checkbox.disabled === false, `${kind} ${id}: expected a row ${ticked ? "ticked" : "not ticked"}`, report.offered?.[kind])
      if (auto) expect(r?.labels > 0, `${kind} ${id}: a recommended direction without labels`, r)
    }
  }
  if (auto) expect(report.autoHint === true, "the hint about automatic detection is hidden")
  const empty = { bergamotInstalled: [], dictionaryInstalled: [], bergamotRecords: { pairs: 0, files: 0 }, dictionaryRecords: { packs: 0, data: 0 } }
  expect(JSON.stringify(report.initial) === JSON.stringify(empty), "something was installed before the download", report.initial)

  if (auto) {
    // "Download common languages": the confirmation lists the two packs; afterwards they are installed.
    expect(report.commonConfirm?.items === 2, "the confirmation of Download common languages does not list two packs", report.commonConfirm)
    expect(report.commonAfter?.allInstalled === true && report.commonAfter.disabled === true, "Download common languages does not say that all are installed", report.commonAfter)
    expect(report.untickedPicks === true && report.retickedPicks === true, "the check box of a model did not follow the clicks", { untickedPicks: report.untickedPicks, retickedPicks: report.retickedPicks })
  } else {
    // The page shows the progress the background script reports at most every 250 ms: some value between 0 and 100 %, never going back.
    for (const kind of ["dictionary", "bergamot"]) {
      const seen = report.progress?.[kind] ?? []
      expect(seen.some((p) => p > 0 && p < 100), `${kind}: no progress between 0 and 100 % on the page`, seen)
      expect(seen.every((p, i) => i === 0 || p >= seen[i - 1]), `${kind}: the progress on the page went back`, seen)
    }
  }
  // "Download selected" is disabled while it runs, says so, and reports the end.
  expect(report.disabledWhileDownloading === true && report.statusWhileDownloading, "Download selected stayed enabled or silent while downloading", report.statusWhileDownloading)
  expect(report.downloadStatus === "done", "Download selected did not report success", report.downloadStatus)
  for (const kind of ["dictionary", "bergamot"]) {
    for (const id of ids) {
      const r = row(report.finished, kind, id)
      expect(r?.installed === true && r.checkbox === null && r.error === null, `${kind} ${id}: the page does not show the download as finished`, report.finished?.[kind])
    }
  }

  // Stored for real: the answers of the background script and the object stores of the two databases.
  const done = { bergamotInstalled: ids, dictionaryInstalled: ids, bergamotRecords: { pairs: ids.length, files: 3 * ids.length }, dictionaryRecords: { packs: ids.length, data: ids.length } }
  expect(JSON.stringify(report.downloaded) === JSON.stringify(done), "stored data after the download", report.downloaded)
  expect(JSON.stringify(report.removed) === JSON.stringify(empty), "data left after the deletion", report.removed)

  // What the mock server saw: model list, three model files per direction, the packs.
  const seen = calls.filter((x) => x.type === "bergamot").map((x) => x.what)
  expect(seen.includes("server root") && seen.includes("records") && seen.filter((w) => w.endsWith(".zst")).length === 3 * ids.length, "Remote Settings requests of the mock server", seen)
  for (const id of ["en>zh-Hans", "zh-Hans>en"]) {
    const file = `dict-${id.replace(">", "-")}.tsv.gz`
    expect(calls.some((x) => x.type === "download" && x.file === file) === ids.includes(id), `the dictionary pack ${file} was ${ids.includes(id) ? "not " : ""}downloaded`)
  }
}

const imageLine = ({ report, calls }) =>
  `images ${JSON.stringify(report.images?.map((i) => `${i.src?.match(/part=([\d.]+)/)?.[1] ?? i.src?.slice(0, 20)} ${i.width}×${i.height}`))}; ${imageCalls(calls).length} image requests, ${imageCalls(calls).map((x) => `${x.image.bytes} B`).join(", ")}`

function welcomeLine({ report }) {
  const { dictionary, bergamot } = report.progress ?? {}
  const downloads = dictionary ? `progress of the pack ${dictionary.join(", ")} %, of the model ${bergamot?.join(", ")} %; ` : ""
  const demo = report.demo ? `demo replayed with the AI tier in ${report.demo.replayMs} ms; ` : ""
  return `${demo}${downloads}stored ${JSON.stringify(report.downloaded?.bergamotRecords)}, then deleted; system languages ${JSON.stringify(report.systemLanguages)}`
}

/** The AI translation of every paragraph and the four parts of the summary. */
function expectBoth({ expect, c }, seen) {
  expect(seen?.state?.active === true && seen.state.total === c.paragraphs && seen.state.done === c.paragraphs, "not every paragraph is translated", seen?.state)
  expect(seen?.shown?.length === c.paragraphs && seen.shown.every((s) => s.mark === null && s.text.startsWith("[AI bilingual] ")), "a paragraph does not show its AI translation", seen?.shown)
  expect(seen?.summary?.atTop === true && seen.summary.parts.length === 4, "the summary is not at the top of the message with its four parts", seen?.summary)
}

function checkLeftOpen(run) {
  expectBoth(run, run.report.left)
}

/** Everything from the cache, none of it asked for by the probe. */
function checkAgain(run) {
  const { expect, report, calls } = run
  expectBoth(run, report.again)
  expect(online(calls).length === 0, "a service was requested for a message shown again", online(calls))
  expect(report.events.length === report.again?.state?.total && report.events.every((e) => e.tier === "ai" && e.ok), "the lower tiers were asked as well", report.events.map((e) => `${e.tier}:${e.ok}`))
}

/** By the name of the run, or the kind several runs share: its check, and its line in the log. */
export const KINDS = {
  message: {
    check: checkMessage,
    line({ ready, report }) {
      const first = report.events?.filter((e) => e.phase === "translate" && e.id === report.events[0].id).map((e) => `${e.tier} ${e.at} ms`)
      return `${progress(report.translated?.state)}; first paragraph: ${first?.join(" → ")}; retranslated: ${report.retranslated?.shown?.[0]?.text?.slice(0, 40)}; Bergamot worker: ${ready.bergamotWorker}`
    },
  },
  auto: { check: checkAuto, line: ({ report, calls }) => `${progress(report.translated?.state)} automatically; ${online(calls).length} requests` },
  "auto-skip": { check: checkAutoSkip, line: ({ report, calls }) => `after ${report.skipped?.waitedMs} ms ${report.events?.length} tier results, ${online(calls).length} requests` },
  "auto-read": {
    check(run) {
      checkAutoSkip(run)
      run.expect(run.report.skipped?.state?.readable === "en", "the popup does not learn that the user reads the language of the message", run.report.skipped)
    },
    line: ({ report, calls }) => `after ${report.skipped?.waitedMs} ms ${report.events?.length} tier results, ${online(calls).length} requests; read by the user: ${report.skipped?.state?.readable}`,
  },
  consent: { check: checkConsent, line: ({ report, calls }) => `panel ${JSON.stringify(report.panel?.services)}; ${online(calls).filter((x) => x.at < report.allowedAt).length} requests before "Allow…", ${online(calls).length} in all; ${progress(report.translated?.state)}` },
  refine: { check: checkRefine, line: ({ report, calls }) => `${progress(report.before?.state)} without the AI tier, ${progress(report.refined?.state)} refined; ${calls.filter((x) => x.type === "ai" && x.at < report.allowedAt).length} AI requests before "Allow…", ${calls.filter((x) => x.type === "ai").length} in all` },
  machine: { check: checkMachine, line: ({ report, calls }) => `${progress(report.translated?.state)} in ${calls.filter((x) => x.type === "mt").length} requests` },
  limit: { check: checkLimit, line: ({ report, calls }) => `usage ${JSON.stringify(report.usage)}; ${online(calls).filter((x) => x.at >= report.againAt).length} requests after the limit, ${report.again?.shown?.length} translations of Google kept` },
  summary: { check: checkSummary, line: ({ report, calls }) => `${report.first?.parts?.length} parts; ${calls.filter((x) => x.type === "ai" && x.mode === "summary").length} summary requests for 3 summaries` },
  "left-open": { check: checkLeftOpen, line: ({ report }) => `${progress(report.left?.state)}, summary with ${report.left?.summary?.parts?.length} parts` },
  again: { check: checkAgain, line: ({ report, calls }) => `after a restart ${progress(report.again?.state)}, summary with ${report.again?.summary?.parts?.length} parts; ${online(calls).length} requests` },
  "image-ask": { check: checkImageAsk, line: imageLine },
  "image-auto": { check: checkImageAuto, line: imageLine },
  "image-off": { check: checkImageOff, line: imageLine },
  "image-switch": { check: checkImageSwitch, line: imageLine },
  "image-remote": { check: checkImageRemote, line: imageLine },
  missing: { check: checkMissing, line: ({ report }) => `notice ${JSON.stringify(report.first?.notice?.lines)}; muted ${JSON.stringify(report.muted)}` },
  welcome: { check: checkWelcome, line: welcomeLine },
}
