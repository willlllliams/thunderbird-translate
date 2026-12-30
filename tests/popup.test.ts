// @vitest-environment jsdom
/** Popup: translation state of the message, the toggle and retranslate buttons, the tier selectors, offline services without their data, every switch, the links, changes made on the settings page and the interface language. */
import { readLocaleSources } from "../scripts/locales.mjs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ENGLISH } from "../src/shared/i18n"
import { IDLE_TAB_STATE, type OfflineStatus, type TabState } from "../src/shared/messages"
import { ADD_SERVICE } from "../src/shared/page"
import { createDefaultSettings } from "../src/shared/settings"
import { REFRESH_AFTER_ACTION_MS, REFRESH_INTERVAL_MS } from "../src/popup/timing"
import { openPage } from "./fixtures/pages"
import { nextTask, until, useFakeTimers } from "./helpers"

// Fake timers in every test: a page left open by a test cannot fire its timers into the next one.
beforeEach(() => useFakeTimers())

afterEach(() => vi.useRealTimers())

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const tabState = (over: Partial<TabState>): TabState => ({ ...IDLE_TAB_STATE, connected: true, ...over })
const optionTexts = (select: HTMLSelectElement) => Array.from(select.options).map((o) => o.value)
const choose = (el: HTMLSelectElement, value: string) => {
  el.value = value
  el.dispatchEvent(new Event("change"))
}
/** How often the popup asked for the state of the tab. */
const asked = (page: { sendMessage: { mock: { calls: [{ type: string }][] } } }) => page.sendMessage.mock.calls.filter(([req]) => req.type === "getTabState").length

/** The popup over a message tab whose content script reports `state`. */
async function popup(state: TabState | (() => TabState), settings = createDefaultSettings("en"), uiLanguage?: string) {
  const current = typeof state === "function" ? state : () => state
  const page = await openPage("popup", settings, {
    activeTab: { id: 3 },
    uiLanguage,
    respond: (req) => (req.type === "getTabState" ? current() : undefined),
  })
  await until(() => expect($("status").textContent).not.toBe(""))
  return page
}

describe("translation state", () => {
  it.each([
    ["no content script", IDLE_TAB_STATE, ENGLISH.t("popupNotConnected"), true],
    ["not translated", tabState({}), ENGLISH.t("popupIdle"), false],
    ["nothing to translate", tabState({ active: true }), ENGLISH.t("popupNothing"), false],
    ["in progress", tabState({ active: true, total: 12, done: 3 }), ENGLISH.t("popupProgress", [3, 12]), false],
    ["with provisional paragraphs", tabState({ active: true, total: 9, done: 7, provisional: 2 }), ENGLISH.t("popupProgressProvisional", [7, 9, 2]), false],
    ["with failures", tabState({ active: true, total: 9, done: 7, failed: 2 }), `${ENGLISH.t("popupProgress", [7, 9])} · ${ENGLISH.t("popupFailed", [2])}`, false],
  ])("%s", async (_name, state, status, disabled) => {
    await popup(state)
    await until(() => expect($("status").textContent).toBe(status))
    expect($<HTMLButtonElement>("toggle").disabled).toBe(disabled)
    expect($("toggle").classList.contains("active")).toBe(state.active)
    expect($("toggle").textContent).toBe(ENGLISH.t(state.active ? "popupShowOriginal" : "popupTranslate"))
    // Retranslating is offered only beside "Show original".
    expect($("retranslate").hidden).toBe(!state.active)
    expect($("lastError").hidden).toBe(true)
  })

  it("shows the questions of the consent panels of the message, answers them, and takes the focus on them, not on a button", async () => {
    const text = { kind: "text" as const, needs: [{ id: "google-free", host: "translate.googleapis.com" }], uses: ["paragraphs" as const, "summary" as const], id: 11 }
    const image = { id: 12, kind: "image" as const, need: { id: "openai", host: "api.openai.com" }, count: 3, each: false, glossary: true, maxLongEdge: 1568, format: "JPEG" }
    let questions = [text, image]
    const page = await popup(() => tabState({ consent: questions }))
    await until(() => expect($("consentAsk").hidden).toBe(false))
    const groups = Array.from($("consentAsk").querySelectorAll<HTMLElement>("[role=group]"))
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([ENGLISH.t("consentTitle"), ENGLISH.t("imageConsentTitleAuto", [3, "OpenAI"])])
    expect(groups[0].querySelector("li")!.textContent).toBe(ENGLISH.t("consentService", ["Google Translate (free)", "translate.googleapis.com"]))
    // What is sent: the paragraphs to translate and the message with sender, date and subject to summarize; one neutral button.
    expect(groups[0].textContent).toContain(ENGLISH.t("consentBody"))
    expect(groups[0].textContent).toContain(ENGLISH.t("consentBodySummary"))
    expect(groups[0].querySelector("button")!.textContent).toBe(ENGLISH.t("consentAllow"))
    expect(groups[1].textContent).toContain(ENGLISH.t("imageConsentGlossary"))
    expect(Array.from(groups[1].querySelectorAll("button"), (b) => [b.textContent, b.title])).toEqual([
      [ENGLISH.t("imageConsentAllowAuto"), ENGLISH.t("tipImageConsentAllow")],
      [ENGLISH.t("consentCancel"), ENGLISH.t("tipImageConsentCancel")],
    ])
    expect(document.activeElement).toBe($("consentAsk"))
    questions = [image]
    groups[0].querySelector<HTMLButtonElement>("button")!.click()
    await until(() => expect(page.sendMessage).toHaveBeenCalledWith({ type: "answerConsent", tabId: 3, kind: "text", id: 11, allowed: true }))
    await until(() => expect($("consentAsk").querySelectorAll("[role=group]")).toHaveLength(1))
    questions = []
    $("consentAsk").querySelectorAll<HTMLButtonElement>("button")[1].click()
    await until(() => expect(page.sendMessage).toHaveBeenCalledWith({ type: "answerConsent", tabId: 3, kind: "image", id: 12, allowed: false }))
    await until(() => expect($("consentAsk").hidden).toBe(true))
  })

  it("shows the first line of the most recent failure, shortened, with the full text as tooltip", async () => {
    const lastError = `OpenAI: HTTP 429 Too Many Requests ${"x".repeat(120)}\nTry again later.`
    await popup(tabState({ active: true, total: 2, done: 1, failed: 1, lastError }))
    await until(() => expect($("lastError").hidden).toBe(false))
    const shown = `OpenAI: HTTP 429 Too Many Requests ${"x".repeat(90 - 36)}…`
    expect(shown).toHaveLength(90)
    expect($("lastError").textContent).toBe(ENGLISH.t("popupLastError", [shown]))
    expect($("lastError").title).toBe(lastError)
  })

  it("hides an old error once no paragraph is failed", async () => {
    await popup(tabState({ active: true, total: 2, done: 2, failed: 0, lastError: "old" }))
    expect($("lastError").hidden).toBe(true)
    expect($("lastError").textContent).toBe("")
  })

  it("follows the state of the message every half second", async () => {
    let state = tabState({ active: true, total: 4, done: 1 })
    await popup(() => state)
    expect($("status").textContent).toBe(ENGLISH.t("popupProgress", [1, 4]))
    state = tabState({ active: true, total: 4, done: 4 })
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS)
    expect($("status").textContent).toBe(ENGLISH.t("popupProgress", [4, 4]))
  })

  it("asks no state and keeps the button disabled without a message tab", async () => {
    const { sendMessage } = await openPage("popup", createDefaultSettings("en"))
    await until(() => expect($("status").textContent).toBe(ENGLISH.t("popupNotConnected")))
    $("toggle").click()
    await nextTask()
    expect(sendMessage.mock.calls.map(([req]) => req.type)).not.toContain("toggleTab")
    $("retranslate").click()
    await vi.advanceTimersByTimeAsync(REFRESH_AFTER_ACTION_MS + REFRESH_INTERVAL_MS)
    expect(sendMessage.mock.calls.map(([req]) => req.type)).not.toContain("retranslateTab")
    expect(sendMessage.mock.calls.map(([req]) => req.type)).not.toContain("getTabState")
  })
})

describe("controls", () => {
  it("toggles the translation of the tab and shows the new state", async () => {
    let state = tabState({})
    const page = await popup(() => state)
    page.sendMessage.mockImplementation(async (req) => {
      if (req.type === "toggleTab") state = tabState({ active: true, total: 3, done: 3 })
      return req.type === "getTabState" ? state : undefined
    })
    $("toggle").click()
    expect(page.sendMessage).toHaveBeenCalledWith({ type: "toggleTab", tabId: 3 })
    await nextTask()
    const before = asked(page)
    // The state is asked again a moment after the click, before the next regular refresh.
    await vi.advanceTimersByTimeAsync(REFRESH_AFTER_ACTION_MS)
    expect(asked(page)).toBe(before + 1)
    expect($("toggle").textContent).toBe(ENGLISH.t("popupShowOriginal"))
  })

  it("retranslates a translated message and keeps offering it", async () => {
    const page = await popup(tabState({ active: true, total: 3, done: 3 }))
    expect($("retranslate").textContent).toBe(ENGLISH.t("popupRetranslate"))
    expect($("retranslate").title).toBe(ENGLISH.t("popupRetranslateHint"))
    $("retranslate").click()
    expect(page.sendMessage).toHaveBeenCalledWith({ type: "retranslateTab", tabId: 3 })
    expect(page.sendMessage).not.toHaveBeenCalledWith({ type: "toggleTab", tabId: 3 })
    await nextTask()
    const before = asked(page)
    await vi.advanceTimersByTimeAsync(REFRESH_AFTER_ACTION_MS)
    expect(asked(page)).toBe(before + 1)
    expect($("retranslate").hidden).toBe(false)
  })

  it("offers to refine a message whose AI tier waits, and names the language that kept a message from being translated", async () => {
    let state = tabState({ active: true, total: 3, done: 3, refinable: true })
    const page = await popup(() => state)
    expect([$("refine").hidden, $("refine").textContent]).toEqual([false, ENGLISH.t("popupRefine")])
    $("refine").click()
    expect(page.sendMessage).toHaveBeenCalledWith({ type: "refineTab", tabId: 3 })
    state = tabState({ readable: "de" })
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS)
    expect([$("refine").hidden, $("status").textContent]).toEqual([true, ENGLISH.t("popupReadable", ["German (Deutsch)"])])
  })

  it("hides the retranslate button once the original is shown again", async () => {
    let state = tabState({ active: true, total: 3, done: 3 })
    const page = await popup(() => state)
    page.sendMessage.mockImplementation(async (req) => {
      if (req.type === "toggleTab") state = tabState({})
      return req.type === "getTabState" ? state : undefined
    })
    $("toggle").click()
    await until(() => expect($("retranslate").hidden).toBe(true))
  })

  it("saves the display mode, automatic translation and the target language", async () => {
    const page = await popup(tabState({}))
    const only = document.querySelector<HTMLInputElement>('input[name="mode"][value="translation-only"]')!
    only.checked = true
    only.dispatchEvent(new Event("change"))
    await until(() => expect(page.stored().mode).toBe("translation-only"))
    // A radio button that is being unchecked does not save.
    const bilingual = document.querySelector<HTMLInputElement>('input[name="mode"][value="bilingual"]')!
    bilingual.dispatchEvent(new Event("change"))
    $<HTMLInputElement>("autoTranslate").click()
    await until(() => expect(page.stored().autoTranslate).toBe(true))
    expect(page.stored().mode).toBe("translation-only")
    const target = $<HTMLSelectElement>("targetLang")
    target.value = "ko"
    target.dispatchEvent(new Event("change"))
    await until(() => expect(page.stored().targetLang).toBe("ko"))
  })

  it("shows the stored switches", async () => {
    const s = createDefaultSettings("en")
    Object.assign(s, { mode: "translation-only", autoTranslate: true, sourceLang: "ja", targetLang: "ja" })
    s.tiers.ai = "openai"
    s.precise.enabled = true
    await popup(tabState({}), s)
    expect(document.querySelector<HTMLInputElement>('input[name="mode"]:checked')!.value).toBe("translation-only")
    expect($<HTMLInputElement>("autoTranslate").checked).toBe(true)
    expect($<HTMLInputElement>("preciseEnabled").checked).toBe(true)
    expect($("preciseRow").hidden).toBe(false)
    expect($("sameLanguage").hidden).toBe(false)
    expect($<HTMLSelectElement>("tier-ai").value).toBe("openai")
  })

  it("opens the settings page and closes", async () => {
    const page = await popup(tabState({}))
    const click = new MouseEvent("click", { cancelable: true })
    $("openOptions").dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(page.openOptionsPage).toHaveBeenCalledTimes(1)
    expect(page.close).toHaveBeenCalledTimes(1)
  })

  it("names the keyboard shortcuts", async () => {
    await popup(tabState({}))
    expect(document.querySelector("footer .hint")!.textContent).toBe(ENGLISH.t("popupShortcuts"))
  })

  it("offers the added services of each tier, with Not used, and as last entry the services of the tier on the settings page", async () => {
    const s = createDefaultSettings("en")
    s.providers.openai.enabled = true
    s.providers.openai.apiKey = "sk"
    const { created, close, stored } = await openPage("popup", s)
    await until(() => expect(optionTexts($<HTMLSelectElement>("tier-machine"))).toEqual(["", "google-free", "microsoft-free", ADD_SERVICE]))
    expect(optionTexts($<HTMLSelectElement>("tier-ai"))).toEqual(["", "openai", ADD_SERVICE])
    expect(optionTexts($<HTMLSelectElement>("tier-dictionary"))).toEqual(["", ADD_SERVICE])
    expect($<HTMLSelectElement>("tier-ai").options[0].textContent).toBe(ENGLISH.t("tierNotUsed"))
    expect($<HTMLSelectElement>("tier-ai").options[2].textContent).toBe(ENGLISH.t("tierAddService"))
    expect(document.querySelector("#tierLabel-machine")!.textContent).toBe(ENGLISH.t("tierLabel", ["2", ENGLISH.t("tierMachine")]))
    expect(document.querySelector<HTMLElement>("#preciseRow")!.hidden).toBe(true)
    expect(document.querySelector("#addProvider")).toBeNull()
    choose($<HTMLSelectElement>("tier-ai"), ADD_SERVICE)
    expect(created).toEqual(["moz-extension://test/options.html?tier=ai#providers"])
    expect(close).toHaveBeenCalled()
    // The selector shows the service of the tier again, and nothing was saved.
    expect($<HTMLSelectElement>("tier-ai").value).toBe("")
    expect(stored().tiers.ai).toBeNull()
  })

  it("sets a tier, and refuses to leave every tier empty", async () => {
    const s = createDefaultSettings("en")
    s.providers.openai = { enabled: true, apiKey: "sk", baseURL: "", model: "" }
    const { stored } = await openPage("popup", s)
    await until(() => expect(optionTexts($<HTMLSelectElement>("tier-ai"))).toContain("openai"))
    choose($<HTMLSelectElement>("tier-ai"), "openai")
    await until(() => expect(stored().tiers.ai).toBe("openai"))
    choose($<HTMLSelectElement>("tier-machine"), "")
    await until(() => expect(stored().tiers).toEqual({ dictionary: null, machine: null, ai: "openai" }))

    choose($<HTMLSelectElement>("tier-ai"), "")
    expect($<HTMLSelectElement>("tier-ai").value).toBe("openai")
    expect(document.querySelector<HTMLElement>("#tiersEmpty")!.hidden).toBe(false)
    // The popup writes a choice at once; the refused one is never written.
    await nextTask()
    expect(stored().tiers.ai).toBe("openai")
  })

  it("links to the setup guide", async () => {
    const { created } = await openPage("popup", createDefaultSettings("en"))
    await until(() => expect(document.querySelector("#openWelcome")!.textContent).toBe(ENGLISH.t("openWelcome")))
    document.querySelector<HTMLAnchorElement>("#openWelcome")!.click()
    expect(created).toEqual(["moz-extension://test/welcome.html"])
  })

  it("shows the precise switch with an AI tier", async () => {
    const s = createDefaultSettings("en")
    s.tiers.ai = "deepseek"
    const { stored } = await openPage("popup", s)
    await until(() => expect(document.querySelector<HTMLElement>("#preciseRow")!.hidden).toBe(false))
    const precise = document.querySelector<HTMLInputElement>("#preciseEnabled")!
    precise.checked = true
    precise.dispatchEvent(new Event("change"))
    await until(() => expect(stored().precise.enabled).toBe(true))
  })

  it("chooses the source language and warns when it equals the target language", async () => {
    const { stored } = await openPage("popup", createDefaultSettings("en"))
    await until(() => expect($<HTMLSelectElement>("sourceLang").options.length).toBeGreaterThan(1))
    expect($<HTMLSelectElement>("sourceLang").options[0]).toMatchObject({ value: "auto", textContent: ENGLISH.t("sourceLangAuto") })
    expect($<HTMLSelectElement>("sourceLang").value).toBe("auto")
    choose($<HTMLSelectElement>("sourceLang"), "de")
    await until(() => expect(stored().sourceLang).toBe("de"))
    expect(document.querySelector<HTMLElement>("#sameLanguage")!.hidden).toBe(true)
    choose($<HTMLSelectElement>("sourceLang"), "en")
    await until(() => expect(document.querySelector<HTMLElement>("#sameLanguage")!.hidden).toBe(false))
  })
})

describe("offline services without their data", () => {
  const offlineSettings = () => {
    const s = createDefaultSettings("en")
    s.targetLang = "zh-CN"
    s.tiers = { dictionary: "dictionary", machine: "bergamot", ai: null }
    return s
  }
  const ZH = "English → Simplified Chinese (简体中文)"

  it("marks the selected offline service in its selector, in words and in red, and follows installations elsewhere", async () => {
    const s = offlineSettings()
    let status: OfflineStatus = { dictionary: { missing: ["en>zh-Hans"], unsupported: false }, bergamot: { missing: [], unsupported: false } }
    const page = await openPage("popup", s, { respond: (req) => (req.type === "offlineStatus" ? status : undefined) })
    await until(() => expect($<HTMLSelectElement>("tier-dictionary").classList.contains("missing")).toBe(true))
    expect(page.sendMessage).toHaveBeenCalledWith({ type: "offlineStatus", sourceLang: "auto", targetLang: "zh-CN", tiers: s.tiers })
    const option = $<HTMLSelectElement>("tier-dictionary").selectedOptions[0]
    expect(option.textContent).toBe(ENGLISH.t("tierModelMissing", [ENGLISH.t("tierDictionary")]))
    expect(option.className).toBe("missing")
    expect($<HTMLSelectElement>("tier-machine").classList.contains("missing")).toBe(false)
    const hint = document.querySelector<HTMLElement>("#offlineMissing")!
    expect(hint.hidden).toBe(false)
    expect(hint.querySelector(".missing")!.textContent).toBe(ENGLISH.t("offlineMissing", [ENGLISH.t("tierDictionary"), ZH]))

    status = { dictionary: { missing: [], unsupported: false }, bergamot: { missing: ["en>zh-Hans"], unsupported: false } }
    page.notify({ type: "offlineDataChanged" })
    page.notify({ type: "something else" })
    await until(() => expect($<HTMLSelectElement>("tier-machine").classList.contains("missing")).toBe(true))
    expect($<HTMLSelectElement>("tier-machine").selectedOptions[0].textContent).toBe(ENGLISH.t("tierModelMissing", ["Bergamot"]))
    expect($<HTMLSelectElement>("tier-dictionary").classList.contains("missing")).toBe(false)
    expect($<HTMLSelectElement>("tier-dictionary").selectedOptions[0].textContent).toBe(ENGLISH.t("providerDictionary"))
  })

  it("links to the downloads of the settings page, filtered to what is missing", async () => {
    const status: OfflineStatus = { dictionary: { missing: [], unsupported: false, anyInto: "en" }, bergamot: { missing: ["ja>en", "en>de"], unsupported: false } }
    const { created, close } = await openPage("popup", offlineSettings(), { respond: (req) => (req.type === "offlineStatus" ? status : undefined) })
    const link = () => document.querySelector<HTMLAnchorElement>("#offlineMissing a")
    await until(() => expect(link()).not.toBeNull())
    expect(document.querySelector("#offlineMissing")!.textContent).toContain(ENGLISH.t("offlineMissingAnyInto", [ENGLISH.t("tierDictionary"), "English"]))
    expect(link()!.textContent).toBe(ENGLISH.t("offlineDownload"))
    link()!.click()
    expect(created).toEqual(["moz-extension://test/options.html?dict=%3Een&bergamot=ja%3Een%2Cen%3Ede#dictionaries"])
    expect(close).toHaveBeenCalled()
  })

  it("says when the service does not support the languages, without red and without a link, and asks nothing without an offline service", async () => {
    const status: OfflineStatus = { bergamot: { missing: [], unsupported: true } }
    await openPage("popup", offlineSettings(), { respond: (req) => (req.type === "offlineStatus" ? status : undefined) })
    await until(() => expect(document.querySelector<HTMLElement>("#offlineMissing")!.hidden).toBe(false))
    expect(document.querySelector("#offlineMissing")!.textContent).toBe(ENGLISH.t("offlineUnsupported", ["Bergamot"]))
    expect(document.querySelector("#offlineMissing")!.classList.contains("missing")).toBe(false)
    expect($<HTMLSelectElement>("tier-machine").classList.contains("missing")).toBe(false)

    const page = await openPage("popup", createDefaultSettings("en"), { respond: () => ({ dictionary: { missing: ["x>y"], unsupported: false } }) })
    await until(() => expect(optionTexts($<HTMLSelectElement>("tier-machine"))).toContain("google-free"))
    expect(page.sendMessage.mock.calls.some(([req]) => req.type === "offlineStatus")).toBe(false)
    expect(document.querySelector<HTMLElement>("#offlineMissing")!.hidden).toBe(true)
  })

  it("marks in red only what a service lacks, not that another one does not support the languages", async () => {
    const status: OfflineStatus = { dictionary: { missing: [], unsupported: true }, bergamot: { missing: ["en>zh-Hans"], unsupported: false } }
    await openPage("popup", offlineSettings(), { respond: (req) => (req.type === "offlineStatus" ? status : undefined) })
    const hint = document.querySelector<HTMLElement>("#offlineMissing")!
    await until(() => expect(hint.hidden).toBe(false))
    const statements = Array.from(hint.querySelectorAll("span"), (el) => [el.textContent, el.classList.contains("missing")])
    expect(statements).toEqual([
      [ENGLISH.t("offlineUnsupported", [ENGLISH.t("tierDictionary")]), false],
      [ENGLISH.t("offlineMissing", ["Bergamot", ZH]), true],
    ])
    expect(hint.classList.contains("missing")).toBe(false)
    expect(hint.textContent).toBe(`${statements[0][0]} ${statements[1][0]} ${ENGLISH.t("offlineDownload")}`)
  })

  it("asks again when the languages or the tiers change", async () => {
    const page = await openPage("popup", offlineSettings(), { respond: () => undefined })
    await until(() => expect(page.sendMessage.mock.calls.filter(([req]) => req.type === "offlineStatus")).toHaveLength(1))
    page.external((s) => (s.targetLang = "ja"))
    await until(() => expect(page.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "offlineStatus", targetLang: "ja" })))
    page.external((s) => (s.autoTranslate = true))
    await nextTask()
    expect(page.sendMessage.mock.calls.filter(([req]) => req.type === "offlineStatus")).toHaveLength(2)
  })
})

describe("interface language", () => {
  const de = readLocaleSources().de

  it("follows Thunderbird's language", async () => {
    await popup(tabState({}), createDefaultSettings("de"), "de-DE")
    expect(document.documentElement.lang).toBe("de")
    expect($("toggle").textContent).toBe(de.popupTranslate)
    expect($("status").textContent).toBe(de.popupIdle)
  })

  it("switches at once when the settings page changes it, and redraws the state", async () => {
    const page = await popup(tabState({ active: true, total: 1000, done: 1000 }))
    page.external((s) => (s.uiLanguage = "de"))
    await until(() => expect(document.documentElement.lang).toBe("de"))
    expect($("status").textContent).toBe(de.popupProgress.replace("$1", "1.000").replace("$2", "1.000"))
    expect($("openOptions").textContent).toBe(de.popupSettings)
    expect($("tierLabel-machine").textContent).toContain(de.tierMachine)
  })

  it("ignores changes of other storage areas and other keys", async () => {
    const page = await popup(tabState({}))
    page.emitChange({ settings: { newValue: { ...createDefaultSettings("en"), autoTranslate: true } } }, "sync")
    page.emitChange({ welcome: { newValue: { step: "ai" } } }, "local")
    expect($<HTMLInputElement>("autoTranslate").checked).toBe(false)
  })
})

describe("summary and to-dos", () => {
  it("asks the content script for the summary, with an AI service of its own or of the AI tier", async () => {
    await popup(tabState({}))
    const summarize = $<HTMLButtonElement>("summarize")
    expect([summarize.disabled, summarize.title]).toEqual([true, ENGLISH.t("tipSummarizeNone")])
    const settings = createDefaultSettings("en")
    settings.tiers.ai = "openai"
    const ready = await popup(tabState({}), settings)
    await until(() => expect($<HTMLButtonElement>("summarize").disabled).toBe(false))
    expect($("summarize").title).toBe(ENGLISH.t("tipSummarize"))
    $("summarize").click()
    await until(() => expect(ready.sendMessage).toHaveBeenCalledWith({ type: "summarizeTab", tabId: 3 }))
  })

  it("is disabled without a content script", async () => {
    const settings = createDefaultSettings("en")
    settings.tiers.ai = "openai"
    await popup(IDLE_TAB_STATE, settings)
    expect($<HTMLButtonElement>("summarize").disabled).toBe(true)
  })
})

describe("settings changed in another page", () => {
  it("popup: shows a change made on the settings page and keeps other settings when it saves", async () => {
    const page = await openPage("popup", createDefaultSettings("en"))
    await until(() => expect($<HTMLSelectElement>("targetLang").options.length).toBeGreaterThan(1))
    page.external((s) => {
      s.autoTranslate = true
      s.mode = "translation-only"
      s.providers.openai = { enabled: false, apiKey: "sk-set-elsewhere", baseURL: "", model: "" }
    })
    expect($<HTMLInputElement>("autoTranslate").checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('input[name="mode"][value="translation-only"]')!.checked).toBe(true)

    page.external((s) => (s.providers.openai.apiKey = "sk-newer"), false)
    $<HTMLSelectElement>("targetLang").value = "fr"
    $<HTMLSelectElement>("targetLang").dispatchEvent(new Event("change"))
    await until(() => expect(page.stored().targetLang).toBe("fr"))
    expect(page.stored().providers.openai.apiKey).toBe("sk-newer")
  })
})
