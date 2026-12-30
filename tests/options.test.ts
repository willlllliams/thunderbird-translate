// @vitest-environment jsdom
/** Settings page: general, batching, style and cache fields, the tiers, the prompts and their presets, the service panel of each kind, dictionaries and offline models, changes made in another page and the interface language. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { IDBFactory } from "fake-indexeddb"
import { readLocaleSources } from "../scripts/locales.mjs"
import { describeError } from "../src/shared/errors"
import { ENGLISH } from "../src/shared/i18n"
import type { BackgroundRequest, OfflineStatus } from "../src/shared/messages"
import { ADD_SERVICE } from "../src/shared/page"
import { applyPreset, getPromptPreset, NO_PRESET } from "../src/shared/prompt-presets"
import { DEFAULT_PROMPTS, PROMPT_KINDS } from "../src/shared/prompts"
import { createDefaultSettings, normalizeSettings, type Settings } from "../src/shared/settings"
import { bergamotStandIn } from "./fixtures/offline"
import { flushSave, openPage } from "./fixtures/pages"
import { jsonResponse, until, useFakeTimers } from "./helpers"

// Fake timers in every test: a page left open by a test cannot fire its timers into the next one.
beforeEach(() => useFakeTimers())

afterEach(() => vi.useRealTimers())

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
/** A value chosen ("change"), or typed and committed ("input", then "change" as on blur). */
const set = (id: string, value: string, type: "change" | "input" = "change") => fire($<HTMLInputElement>(id), value, type)
const fire = (el: HTMLInputElement, value: string, type: "change" | "input" = "input") => {
  el.value = value
  el.dispatchEvent(new Event(type))
  if (type === "input") el.dispatchEvent(new Event("change"))
}

const optionTexts = (select: HTMLSelectElement) => Array.from(select.options).map((o) => o.value)
/** Choose a service in the list of the settings page. */
const pick = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === name)!.click()
const panel = () => $("providerPanel")
/** A button of the panel of the chosen service. */
const button = (text: string) => Array.from(panel().querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === text)!

async function options(change: (s: Settings) => void = () => {}, opts: Parameters<typeof openPage>[2] = {}) {
  const s = createDefaultSettings("en")
  change(s)
  const page = await openPage("options", s, opts)
  await until(() => expect(document.querySelector("#providerPanel h3")).not.toBeNull())
  return page
}

describe("general settings", () => {
  it("saves source language, display mode and automatic translation, and warns about equal languages", async () => {
    const page = await options()
    set("sourceLang", "en")
    expect($("sameLanguage").hidden).toBe(false)
    set("mode", "translation-only")
    $<HTMLInputElement>("autoTranslate").click()
    await flushSave()
    expect(page.stored()).toMatchObject({ sourceLang: "en", mode: "translation-only", autoTranslate: true })
    // The switch of the Markdown of AI translations sits under the translation style.
    expect($<HTMLInputElement>("renderMarkdown").checked).toBe(true)
    $<HTMLInputElement>("renderMarkdown").click()
    await flushSave()
    expect(page.stored()).toMatchObject({ renderMarkdown: false })
    set("sourceLang", "auto")
    expect($("sameLanguage").hidden).toBe(true)
  })

  it("shows the saved note for a moment, and a failed save until a save succeeds", async () => {
    const page = await options()
    const note = () => [$("saved").classList.contains("show"), $("saved").classList.contains("error")]
    $<HTMLInputElement>("autoTranslate").click()
    await flushSave()
    expect(note()).toEqual([true, false])
    expect($("saved").getAttribute("role")).toBe("status")
    expect($("saved").textContent).toBe(ENGLISH.t("saved"))
    await vi.advanceTimersByTimeAsync(1200)
    expect(note()).toEqual([false, false])
    // Empty again, so that the next note is announced as a change.
    expect($("saved").textContent).toBe("")
    // A save fails while the note of the save before is still shown: the failure stays.
    $<HTMLInputElement>("autoTranslate").click()
    await flushSave()
    page.browser.local.failWrites()
    $<HTMLInputElement>("autoTranslate").click()
    await flushSave()
    await vi.advanceTimersByTimeAsync(1200)
    expect(note()).toEqual([true, true])
  })

  it("switches the interface language at once and saves it", async () => {
    const fr = readLocaleSources().fr
    const page = await options()
    expect($<HTMLSelectElement>("uiLanguage").options[0].textContent).toBe(ENGLISH.t("uiLanguageAuto", ["English"]))
    set("uiLanguage", "fr")
    await until(() => expect(document.documentElement.lang).toBe("fr"))
    expect(document.querySelector("h1")!.textContent).toBe(fr.optionsTitle)
    expect($("tierLabel-machine").textContent).toContain(fr.tierMachine)
    // The sample sentences of the style preview follow.
    await until(() => expect($("preview").querySelector("p")!.firstChild!.textContent).toBe(fr.stylePreviewOriginal))
    expect($("preview").querySelector(".tt-translation")!.textContent).toBe(fr.stylePreviewTranslation)
    await flushSave()
    expect(page.stored().uiLanguage).toBe("fr")
    expect($<HTMLSelectElement>("uiLanguage").value).toBe("fr")
  })

  it("follows an interface language chosen in another page", async () => {
    const ja = readLocaleSources().ja
    const page = await options()
    page.external((s) => (s.uiLanguage = "ja"))
    await until(() => expect(document.documentElement.lang).toBe("ja"))
    expect(document.querySelector("h1")!.textContent).toBe(ja.optionsTitle)
  })

  it("enables precise translation only with an AI tier", async () => {
    const page = await options()
    expect($<HTMLInputElement>("preciseEnabled").disabled).toBe(true)
    // The popup chooses an AI service.
    page.external((s) => (s.tiers.ai = "openai"))
    expect($<HTMLInputElement>("preciseEnabled").disabled).toBe(false)
    expect($<HTMLSelectElement>("tier-ai").value).toBe("openai")
    $<HTMLInputElement>("preciseEnabled").click()
    await flushSave()
    expect(page.stored().precise.enabled).toBe(true)
  })

  it("keeps the languages the user reads, and names them under the list", async () => {
    const page = await options()
    const box = (code: string) => document.querySelector<HTMLInputElement>(`#readLanguages input[value="${code}"]`)!
    box("fr").click()
    box("en").click()
    expect($("readLanguagesList").textContent).toBe(ENGLISH.list(["English", "French (Français)"]))
    await flushSave()
    expect(page.stored().readLanguages).toEqual(["en", "fr"])
    box("en").click()
    await flushSave()
    expect(page.stored().readLanguages).toEqual(["fr"])
    page.external((s) => (s.readLanguages = ["de"]))
    expect([box("fr").checked, box("de").checked]).toEqual([false, true])
  })

  it("lets the AI tier wait for the user only beside a lower tier", async () => {
    const page = await options()
    const box = $<HTMLInputElement>("aiOnDemand")
    expect(box.disabled).toBe(true)
    page.external((s) => (s.tiers.ai = "openai"))
    expect(box.disabled).toBe(false)
    box.click()
    await flushSave()
    expect(page.stored().aiOnDemand).toBe(true)
    page.external((s) => (s.tiers = { dictionary: null, machine: null, ai: "openai" }))
    expect(box.disabled).toBe(true)
  })

  it("shows that the settings were saved", async () => {
    await options()
    $<HTMLInputElement>("autoTranslate").click()
    await until(() => expect($("saved").classList.contains("show")).toBe(true))
  })

  it("scrolls to the section named in the address, e.g. #providers from the popup", async () => {
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id)
    }
    history.replaceState(null, "", "#providers")
    try {
      await options()
      expect(scrolled).toEqual(["providers"])
      // Opened again at another place while it is open: the new hash goes there without a reload; an empty one stays.
      history.replaceState(null, "", "#imageRemote")
      window.dispatchEvent(new Event("hashchange"))
      history.replaceState(null, "", "#")
      window.dispatchEvent(new Event("hashchange"))
      // The pages of the tests before this one listen on the same window as well.
      expect(new Set(scrolled)).toEqual(new Set(["providers", "imageRemote"]))
    } finally {
      history.replaceState(null, "", "#")
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })
})

describe("batching, style and cache", () => {
  it.each([
    ["batchDelayMs", "batch", "120", 120],
    ["maxCharsPerBatch", "batch", "100", 200],
    ["cacheMax", "cache", "250000", 100000],
  ])("%s %s → %s", async (id, group, value, expected) => {
    const page = await options()
    set(id, value)
    expect($<HTMLInputElement>(id).value).toBe(String(expected))
    const key = id === "cacheMax" ? "maxEntries" : id
    await flushSave()
    expect((page.stored()[group as "batch"] as unknown as Record<string, number>)[key]).toBe(expected)
  })

  it.each(["batchDelayMs", "maxCharsPerBatch", "concurrency", "cacheMax"])("%s: an empty or invalid entry keeps the value", async (id) => {
    const page = await options()
    const before = $<HTMLInputElement>(id).value
    set(id, "")
    expect($<HTMLInputElement>(id).value).toBe(before)
    set(id, "lots")
    expect($<HTMLInputElement>(id).value).toBe(before)
    await flushSave()
    // The page saved after the delay, with the value as it was.
    expect(page.browser.local.set).toHaveBeenCalledTimes(1)
    expect(page.stored()).toEqual(createDefaultSettings("en"))
  })

  it("gives every number field and slider the range normalizeSettings keeps for its setting", async () => {
    const page = await options()
    const store = async (id: string, value: string) => {
      set(id, value, "input")
      await flushSave()
      return page.stored() as unknown as Record<string, Record<string, unknown>>
    }
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="number"][id], input[type="range"]'))
    expect(fields).toHaveLength(22)
    for (const { id, min, max } of fields) {
      const low = await store(id, min)
      const high = await store(id, max)
      // The one setting the field writes.
      const settings = ["batch", "cache", "image", "style", "summary"].flatMap((group) => Object.keys(low[group]).map((key) => [group, key]))
      const [[group, key], ...others] = settings.filter(([g, k]) => JSON.stringify(low[g][k]) !== JSON.stringify(high[g][k]))
      expect(others).toEqual([])
      const kept = (value: number) => (normalizeSettings({ ...high, [group]: { ...high[group], [key]: value } }) as unknown as typeof high)[group][key]
      expect([id, kept(-1e12), kept(1e12)]).toEqual([id, Number(min), Number(max)])
    }
  })

  it("stores every choice of the selectors as normalizeSettings keeps it", async () => {
    const page = await options()
    for (const id of ["mode", "stylePreset", "summaryDisplay", "summaryAuto", "imageMode", "imageAnimated", "imageFormat", "imageDetail", "imageOutput", "imageNoText", "imageDisplay"]) {
      const values = optionTexts($(id))
      const stored = new Set<string>()
      for (const value of values) {
        set(id, value)
        await flushSave()
        expect(normalizeSettings(page.stored())).toEqual(page.stored())
        stored.add(JSON.stringify(page.stored()))
      }
      expect([id, stored.size]).toEqual([id, values.length])
    }
  })

  it("saves the switches of batching and cache", async () => {
    const page = await options()
    $<HTMLInputElement>("llmBatchEnabled").click()
    $<HTMLInputElement>("cacheEnabled").click()
    await flushSave()
    expect([page.stored().batch.llmBatchEnabled, page.stored().cache.enabled]).toEqual([false, false])
  })

  it("previews and saves the translation style", async () => {
    const page = await options()
    const preview = $("preview")
    expect(preview.style.getPropertyValue("--tt-color")).toBe("#4c8bf5")
    set("stylePreset", "highlight")
    expect(preview.querySelector(".tt-translation")!.className).toBe("tt-translation tt-bilingual tt-style-highlight tt-flow")
    expect([preview.querySelector("p")!.firstChild!.textContent, preview.querySelector(".tt-translation")!.textContent, preview.querySelector(".tt-translation")!.getAttribute("lang")]).toEqual([ENGLISH.t("stylePreviewOriginal"), ENGLISH.t("stylePreviewTranslation"), "en"])
    set("styleColor", "#ff0000", "input")
    set("styleOpacity", "0.5", "input")
    set("styleFontScale", "1.2", "input")
    expect(preview.style.getPropertyValue("--tt-color")).toBe("#ff0000")
    expect(preview.style.getPropertyValue("--tt-opacity")).toBe("0.5")
    expect(preview.style.getPropertyValue("--tt-scale")).toBe("1.2")
    await flushSave()
    expect(page.stored().style).toEqual({ preset: "highlight", color: "#ff0000", textColor: "", opacity: 0.5, fontScale: 1.2 })
  })

  it("sets the text colour of the translations and restores the colour of the message", async () => {
    const page = await options()
    const preview = $("preview")
    const reset = $<HTMLButtonElement>("styleTextColorReset")
    // By default the translation has the colour of the message text; the field shows the colour of the page text.
    expect(preview.style.getPropertyValue("--tt-text-color")).toBe("")
    expect($<HTMLInputElement>("styleTextColor").value).toBe("#000000")
    expect([reset.disabled, $("styleTextColorAuto").hidden, $("styleTextColorAuto").textContent]).toEqual([true, false, ENGLISH.t("textColorAuto")])
    expect(document.querySelector('label:has(#styleTextColor) > span')!.textContent).toBe(ENGLISH.t("labelTextColor"))

    set("styleTextColor", "#202124", "input")
    expect(preview.style.getPropertyValue("--tt-text-color")).toBe("#202124")
    expect([reset.disabled, $("styleTextColorAuto").hidden]).toEqual([false, true])
    await flushSave()
    expect(page.stored().style.textColor).toBe("#202124")

    reset.click()
    expect(preview.style.getPropertyValue("--tt-text-color")).toBe("")
    expect([reset.disabled, $("styleTextColorAuto").hidden]).toEqual([true, false])
    await flushSave()
    expect(page.stored().style.textColor).toBe("")

    // Set in another page.
    page.external((s) => (s.style = { ...s.style, textColor: "#336699" }))
    expect($<HTMLInputElement>("styleTextColor").value).toBe("#336699")
    expect(reset.disabled).toBe(false)
  })

  it("leaves the field that has the focus alone and ignores other storage areas", async () => {
    const page = await options()
    $("targetLang").focus()
    page.external((s) => {
      s.targetLang = "ko"
      s.mode = "translation-only"
    })
    expect($<HTMLSelectElement>("targetLang").value).toBe("en")
    expect($<HTMLSelectElement>("mode").value).toBe("translation-only")
    page.emitChange({ settings: { newValue: { ...createDefaultSettings("en"), autoTranslate: true } } }, "sync")
    page.emitChange({ welcome: { newValue: { step: "ai" } } }, "local")
    expect($<HTMLInputElement>("autoTranslate").checked).toBe(false)
  })

  it("shows a style changed in another page", async () => {
    const page = await options()
    page.external((s) => (s.style = { ...s.style, preset: "dashed", color: "#00ff00" }))
    expect($<HTMLSelectElement>("stylePreset").value).toBe("dashed")
    expect($("preview").querySelector(".tt-translation")!.classList.contains("tt-style-dashed")).toBe(true)
    expect($("preview").style.getPropertyValue("--tt-color")).toBe("#00ff00")
  })

  it("shows the number of cached translations and clears the cache", async () => {
    let size = 1234
    const requests: BackgroundRequest[] = []
    await options(undefined, {
      respond: (req) => {
        requests.push(req)
        if (req.type === "clearCache") size = 0
        return req.type === "cacheStats" ? { size } : undefined
      },
    })
    await until(() => expect($("cacheCount").textContent).toBe(ENGLISH.t("cacheCount", [1234])))
    $("clearCache").click()
    await until(() => expect($("cacheCount").textContent).toBe(`${ENGLISH.t("cacheCount", [0])} · ${ENGLISH.t("cacheCleared")}`))
    expect(requests.map((r) => r.type)).toContain("clearCache")
  })

  it("counts 0 when the background script does not answer", async () => {
    await options(undefined, { respond: () => null })
    await until(() => expect($("cacheCount").textContent).toBe(ENGLISH.t("cacheCount", [0])))
  })
})

describe("service panel", () => {
  const inputs = () => Array.from(panel().querySelectorAll<HTMLInputElement>("input"))
  const input = (type: string, n = 0) => inputs().filter((i) => i.type === type)[n]

  it("lists every service as a button the keyboard reaches; the focus stays on the chosen one", async () => {
    await options()
    const items = Array.from(document.querySelectorAll("#providerList li:not(.group)"))
    expect(items.length).toBeGreaterThan(10)
    for (const li of items) expect(li.firstElementChild!.tagName).toBe("BUTTON")
    const deepl = Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === "DeepL API")!
    deepl.focus()
    // Enter on a focused button clicks it.
    deepl.click()
    expect(panel().querySelector("h3")!.textContent).toContain("DeepL API")
    const current = document.activeElement as HTMLElement
    expect([current.tagName, current.getAttribute("aria-current"), current.firstChild?.textContent]).toEqual(["BUTTON", "true", "DeepL API"])
    expect(document.querySelectorAll("#providerList [aria-current]")).toHaveLength(1)
  })

  it.each([
    ["Google Translate (free)", "hintFree"],
    ["Bergamot (offline)", "hintBergamot"],
    ["Azure OpenAI", "hintAzure"],
    ["Ollama (local)", "hintOllama"],
    ["DeepLX", "hintDeeplx"],
  ] as const)("%s explains its configuration", async (name, hint) => {
    await options()
    pick(name)
    expect(panel().textContent).toContain(ENGLISH.t(hint))
  })

  it("stores a prompt, a model and a key once they are committed, and what is typed when the page goes", async () => {
    const page = await options((s) => (s.providers.openai.enabled = true))
    const box = $<HTMLTextAreaElement>("prompt-bilingual")
    for (const text of ["T", "Tr", "Translate into {{to}}."]) {
      box.value = text
      box.dispatchEvent(new Event("input"))
      await flushSave()
    }
    expect(page.browser.local.set).not.toHaveBeenCalled()
    box.dispatchEvent(new Event("change"))
    await flushSave()
    expect(page.browser.local.set).toHaveBeenCalledTimes(1)
    expect(page.stored().prompts.bilingual).toBe("Translate into {{to}}.")
    pick("OpenAI")
    const [, model] = inputs().filter((i) => i.type === "text")
    model.value = "gpt-6.1-terra"
    model.dispatchEvent(new Event("input"))
    await flushSave()
    expect(page.browser.local.set).toHaveBeenCalledTimes(1)
    // Written at once, without a read of storage first, which an answer might not outlive.
    const reads = page.browser.local.get.mock.calls.length
    dispatchEvent(new Event("pagehide"))
    expect(page.browser.local.set).toHaveBeenCalledTimes(2)
    expect(page.browser.local.get.mock.calls.length).toBe(reads)
    await until(() => expect(page.stored().providers.openai.model).toBe("gpt-6.1-terra"))
    expect(page.stored().prompts.bilingual).toBe("Translate into {{to}}.")
  })

  it("switches the Microsoft mode only on the radio button that becomes checked", async () => {
    const page = await options()
    pick("Microsoft Translator (free)")
    const key = panel().querySelector<HTMLInputElement>('input[name="microsoftMode"][value="key"]')!
    key.dispatchEvent(new Event("change"))
    expect(panel().querySelector<HTMLElement>(".azure-fields")!.hidden).toBe(true)
    await flushSave()
    expect(page.browser.local.set).not.toHaveBeenCalled()
    expect(page.stored().providers["microsoft-free"].mode).toBeUndefined()
  })

  it("shows and hides the key", async () => {
    await options()
    pick("OpenAI")
    const key = input("password")
    button(ENGLISH.t("buttonShowKey")).click()
    expect(key.type).toBe("text")
    button(ENGLISH.t("buttonHideKey")).click()
    expect(key.type).toBe("password")
  })

  it("warns about a malformed endpoint or a website, and restores the default endpoint", async () => {
    const page = await options()
    pick("OpenAI")
    const endpoint = input("text")
    const warning = panel().querySelector<HTMLElement>(".field-warning")!
    expect(warning.hidden).toBe(true)
    fire(endpoint, "api.openai.com/v1")
    fire(endpoint, "api.openai.com/v1", "change")
    expect(warning.textContent).toContain(ENGLISH.t("warnBaseUrlInvalid"))
    fire(endpoint, " https://platform.openai.com/ ")
    fire(endpoint, endpoint.value, "change")
    expect(warning.textContent).toContain(ENGLISH.t("hintWebHost", ["platform.openai.com"]))
    expect(warning.textContent).toContain(ENGLISH.t("warnBaseUrlDefault", ["https://api.openai.com/v1"]))
    await flushSave()
    expect(page.stored().providers.openai.baseURL).toBe("https://platform.openai.com/")
    button(ENGLISH.t("buttonRestoreBaseUrl")).click()
    expect(endpoint.value).toBe("")
    expect(warning.hidden).toBe(true)
    await flushSave()
    expect(page.stored().providers.openai.baseURL).toBe("")
  })

  it("offers no default endpoint for a service without one", async () => {
    await options()
    pick("DeepLX")
    fire(input("text"), "deeplx", "change")
    const warning = panel().querySelector<HTMLElement>(".field-warning")!
    expect(warning.textContent).toBe(ENGLISH.t("warnBaseUrlInvalid"))
    expect(warning.querySelector("button")).toBeNull()
  })

  it("adds DeepLX when its endpoint is typed", async () => {
    const page = await options()
    pick("DeepLX")
    expect(button(ENGLISH.t("buttonAddProvider"))).toBeDefined()
    fire(input("text"), "https://deeplx.example.com/translate")
    expect(button(ENGLISH.t("buttonUse"))).toBeDefined()
    expect(Array.from($<HTMLSelectElement>("tier-machine").options).map((o) => o.value)).toContain("deeplx")
    await flushSave()
    expect(page.stored().providers.deeplx).toMatchObject({ enabled: true, baseURL: "https://deeplx.example.com/translate" })
  })

  it("saves model, temperature and thinking mode of an AI service", async () => {
    const page = await options((s) => (s.providers.openai.enabled = true))
    pick("OpenAI")
    const [, model] = inputs().filter((i) => i.type === "text")
    expect(model.placeholder).toBe("gpt-6-luna")
    expect(panel().querySelectorAll("datalist option").length).toBeGreaterThan(1)
    const temperature = input("number")
    expect(temperature.value).toBe("0.3")
    fire(model, " gpt-4.1 ")
    fire(temperature, "5")
    input("checkbox").click()
    await flushSave()
    expect(page.stored().providers.openai).toMatchObject({ model: "gpt-4.1", temperature: 2, thinking: true })
    fire(temperature, "")
    await flushSave()
    expect(page.stored().providers.openai.temperature).toBeNull()
  })

  it("shows an empty temperature field for a service that sends none", async () => {
    await options((s) => (s.providers.anthropic = { enabled: true, apiKey: "k", baseURL: "", model: "", temperature: null }))
    pick("Anthropic Claude")
    expect(input("number").value).toBe("")
  })

  it("keeps the keyboard focus in the panel of a service after Add and Use this service", async () => {
    await options()
    pick("DeepL API")
    button(ENGLISH.t("buttonAddProvider")).focus()
    button(ENGLISH.t("buttonAddProvider")).click()
    // The button that followed "Add".
    expect(document.activeElement).toBe(button(ENGLISH.t("buttonUse")))
    // "Use this service" is disabled once it has been used: the first button that takes the focus.
    button(ENGLISH.t("buttonUse")).click()
    expect(document.activeElement).toBe(button(ENGLISH.t("buttonTest")))
  })

  it("disables Use this service for the service of its tier", async () => {
    const page = await options()
    pick("Microsoft Translator (free)")
    button(ENGLISH.t("buttonUse")).click()
    expect(button(ENGLISH.t("buttonUse")).disabled).toBe(true)
    await flushSave()
    expect(page.stored().tiers.machine).toBe("microsoft-free")
  })

  describe("access to the endpoint", () => {
    const line = () => panel().querySelector<HTMLElement>(".host-access")!

    it("asks for an endpoint the user typed with Allow access, and hides the line once it is granted", async () => {
      const page = await options((s) => (s.providers.deeplx = { enabled: true, apiKey: "", baseURL: "https://deeplx.example/translate", model: "" }))
      pick("DeepLX")
      await until(() => expect(line().hidden).toBe(false))
      expect(line().textContent).toContain(ENGLISH.t("hostAccessMissing", ["deeplx.example"]))
      expect(button(ENGLISH.t("buttonAllowHost")).title).toBe(ENGLISH.t("tipAllowHost"))
      button(ENGLISH.t("buttonAllowHost")).click()
      expect(page.browser.api.permissions.request).toHaveBeenCalledWith({ origins: ["https://deeplx.example/*"] })
      await until(() => expect(line().hidden).toBe(true))
      // Another endpoint needs its own permission.
      fire(input("text"), "https://other.example/translate", "input")
      fire(input("text"), "https://other.example/translate", "change")
      await until(() => expect(line().textContent).toContain("other.example"))
      expect(line().hidden).toBe(false)
      // Granted elsewhere (another page, the add-ons manager): the line goes.
      await page.browser.api.permissions.request({ origins: ["https://other.example/*"] })
      await until(() => expect(line().hidden).toBe(true))
    })

    it("on a new install asks for the default host of a key service, also of one without an endpoint field", async () => {
      const page = await options((s) => ((s.providers.openai.enabled = true), (s.providers.baidu = { enabled: true, apiKey: "k", appId: "a", baseURL: "", model: "" }), (s.providers.youdao = { enabled: true, apiKey: "k", appId: "a", baseURL: "", model: "" }), (s.providers.caiyun = { enabled: true, apiKey: "k", baseURL: "", model: "" })), { permissions: { granted: [] } })
      pick("OpenAI")
      await until(() => expect(line().hidden).toBe(false))
      expect(line().textContent).toContain(ENGLISH.t("hostAccessMissing", ["api.openai.com"]))
      button(ENGLISH.t("buttonAllowHost")).click()
      expect(page.browser.api.permissions.request).toHaveBeenCalledWith({ origins: ["https://api.openai.com/*"] })
      await until(() => expect(line().hidden).toBe(true))
      for (const [name, host] of [["百度翻译 (Baidu Translate)", "fanyi-api.baidu.com"], ["有道智云 (Youdao)", "openapi.youdao.com"], ["彩云小译 (Caiyun)", "api.interpreter.caiyunai.com"]]) {
        pick(name)
        await until(() => expect(line().hidden).toBe(false))
        expect(line().textContent).toContain(ENGLISH.t("hostAccessMissing", [host]))
      }
      // The free routes are host permissions of the manifest.
      pick("Google Translate (free)")
      expect(panel().querySelector(".host-access")).toBeNull()
    })

    it("needs no new permission for the default endpoint of a preset after an update, and shows none for an endpoint that is not a URL", async () => {
      // The host permissions of 3.0 stay granted as optional ones (the default of the browser fixture).
      await options((s) => (s.providers.openai.enabled = true))
      pick("OpenAI")
      await until(() => expect(line()).not.toBeNull())
      await vi.advanceTimersByTimeAsync(0)
      expect(line().hidden).toBe(true)
      fire(input("text"), "not a url", "change")
      await vi.advanceTimersByTimeAsync(0)
      expect(line().hidden).toBe(true)
    })

    it("keeps the line when the user refuses, and says that localhost is this computer", async () => {
      const page = await options((s) => (s.providers.ollama.enabled = true), { permissions: { allowRequest: false } })
      const loopback = () => Array.from(panel().querySelectorAll<HTMLElement>(".hint")).find((el) => el.textContent === ENGLISH.t("hintLoopback"))!
      pick("Ollama (local)")
      expect(loopback().hidden).toBe(false)
      await until(() => expect(line().hidden).toBe(false))
      expect(line().textContent).toContain(ENGLISH.t("hostAccessMissing", ["localhost"]))
      button(ENGLISH.t("buttonAllowHost")).click()
      await until(() => expect(page.browser.api.permissions.request).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(0)
      expect(line().hidden).toBe(false)
      pick("OpenAI")
      expect(loopback().hidden).toBe(true)
      fire(input("text"), "http://127.0.0.1:8080/v1")
      expect(loopback().hidden).toBe(false)
    })

    it("counts a permission API that fails as no access, and forgets the lines of a panel no longer shown", async () => {
      const page = await options((s) => (s.providers.deeplx = { enabled: true, apiKey: "", baseURL: "https://deeplx.example/translate", model: "" }))
      const { permissions } = page.browser.api
      permissions.contains.mockRejectedValue(new Error("gone"))
      permissions.request.mockImplementation(() => {
        throw new Error("not from a user action")
      })
      pick("DeepLX")
      await until(() => expect(line().hidden).toBe(false))
      button(ENGLISH.t("buttonAllowHost")).click()
      await vi.advanceTimersByTimeAsync(0)
      expect(line().hidden).toBe(false)
      const old = line()
      pick("OpenAI")
      permissions.contains.mockResolvedValue(true)
      permissions.onAdded.fire({ origins: ["https://deeplx.example/*"] })
      await vi.advanceTimersByTimeAsync(0)
      expect(old.hidden).toBe(false)
    })

    it("counts a request that fails after the prompt as refused", async () => {
      const page = await options((s) => (s.providers.deeplx = { enabled: true, apiKey: "", baseURL: "https://deeplx.example/translate", model: "" }))
      page.browser.api.permissions.request.mockRejectedValue(new Error("prompt closed"))
      pick("DeepLX")
      await until(() => expect(line().hidden).toBe(false))
      button(ENGLISH.t("buttonAllowHost")).click()
      await until(() => expect(page.browser.api.permissions.request).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(0)
      expect(line().hidden).toBe(false)
    })

    it("asks for the endpoint first when the connection test is clicked, and tests also when refused", async () => {
      const order: string[] = []
      const page = await options((s) => (s.providers.custom = { enabled: true, apiKey: "", baseURL: "https://llm.example/v1", model: "m" }), {
        permissions: { allowRequest: false },
        respond: (req) => {
          if (req.type !== "testProvider") return undefined
          order.push("test")
          return { ok: false, error: ENGLISH.t("errHostPermission", ["llm.example"]) }
        },
      })
      page.browser.api.permissions.request.mockImplementation(async () => {
        order.push("request")
        return false
      })
      pick("Custom OpenAI-compatible")
      button(ENGLISH.t("buttonTest")).click()
      expect(order).toEqual(["request"])
      await until(() => expect(order).toEqual(["request", "test"]))
      await until(() => expect(panel().querySelector(".test-reason")!.textContent).toBe(ENGLISH.t("errHostPermission", ["llm.example"])))
    })
  })

  describe("connection test", () => {
    const run = async (respond: (req: BackgroundRequest) => unknown) => {
      await options((s) => (s.providers.openai = { enabled: true, apiKey: "sk-unsaved", baseURL: "", model: "" }), { respond })
      pick("OpenAI")
      const test = button(ENGLISH.t("buttonTest"))
      test.click()
      expect(test.disabled).toBe(true)
      const result = panel().lastElementChild as HTMLElement
      expect(result.textContent).toBe(ENGLISH.t("probeRunning"))
      await until(() => expect(test.disabled).toBe(false))
      return result
    }

    it("shows the sample translation", async () => {
      const box = await run((req) => (req.type === "testProvider" ? { ok: true, text: "Bonjour" } : undefined))
      expect(box.className).toBe("test-result ok")
      expect(box.textContent).toBe(ENGLISH.t("testOk", ["Bonjour"]))
    })

    it("shows a failure on several lines", async () => {
      const box = await run((req) => (req.type === "testProvider" ? { ok: false, error: "HTTP 401 Unauthorized\n\nInvalid key\nCheck the key." } : undefined))
      expect(box.className).toBe("test-result fail")
      expect(Array.from(box.children).map((el) => [el.className, el.textContent])).toEqual([
        ["test-title", ENGLISH.t("testFailed")],
        ["test-reason", "HTTP 401 Unauthorized"],
        ["test-line", "Invalid key"],
        ["test-line", "Check the key."],
      ])
    })

    it("describes a failure without a description and a failed request", async () => {
      const empty = await run((req) => (req.type === "testProvider" ? { ok: false, error: " " } : undefined))
      expect(empty.querySelector(".test-reason")!.textContent).toBe(describeError(undefined, ENGLISH))
      const thrown = await run((req) => {
        if (req.type === "testProvider") throw new Error("Could not establish connection. Receiving end does not exist.")
        return undefined
      })
      expect(thrown.querySelector(".test-reason")!.textContent).toBe("Could not establish connection. Receiving end does not exist.")
    })
  })
})

describe("online services allowed to receive message text", () => {
  it("lists them with the host each was allowed for and a button that takes the consent back, and says when there is none", async () => {
    const page = await options((s) => (s.onlineConsent = ["google-free@translate.googleapis.com", "openai@api.openai.com"]))
    const items = () => Array.from($("consentList").querySelectorAll("li"))
    expect(items().map((li) => li.querySelector("span")?.textContent)).toEqual([
      ENGLISH.t("consentService", ["Google Translate (free)", "translate.googleapis.com"]),
      ENGLISH.t("consentService", ["OpenAI", "api.openai.com"]),
    ])
    const revoke = items()[1].querySelector("button")!
    expect([revoke.textContent, revoke.title]).toEqual([ENGLISH.t("buttonRevokeConsent"), ENGLISH.t("tipRevokeConsent")])
    revoke.click()
    await flushSave()
    expect(page.stored().onlineConsent).toEqual(["google-free@translate.googleapis.com"])
    items()[0].querySelector("button")!.click()
    await flushSave()
    expect(page.stored().onlineConsent).toEqual([])
    expect(items().map((li) => li.textContent)).toEqual([ENGLISH.t("consentListNone")])
    // Allowed in a message meanwhile: the list follows.
    page.external((s) => (s.onlineConsent = ["deeplx@", "gone@example.com"]))
    await until(() => expect(items().map((li) => li.querySelector("span")?.textContent)).toEqual(["DeepLX"]))
  })
})

describe("the machine translators with a key of their own", () => {
  const field = (label: string) => Array.from(panel().querySelectorAll("label.panel-field")).find((l) => l.firstChild?.textContent === label)!
  const control = <T extends HTMLElement>(label: string) => field(label).querySelector<T>("input, select")!

  it("DeepL: tells a free key from a Pro key, and saves formality and the variants of English and Portuguese", async () => {
    const page = await options()
    pick("DeepL API")
    const key = control<HTMLInputElement>(ENGLISH.t("labelApiKey"))
    const plan = () => field(ENGLISH.t("labelApiKey")).querySelectorAll(".hint")[1].textContent
    expect(plan()).toBe("")
    fire(key, "abc:fx")
    expect(plan()).toBe(ENGLISH.t("hintDeeplFreeKey"))
    fire(key, "abc")
    expect(plan()).toBe(ENGLISH.t("hintDeeplProKey"))
    expect(panel().textContent).toContain(ENGLISH.t("hintDeeplEndpoint"))
    fire(control(ENGLISH.t("labelFormality")), "more", "change")
    fire(control(ENGLISH.t("labelDeeplEnglish")), "EN-GB", "change")
    fire(control(ENGLISH.t("labelDeeplPortuguese")), "PT-PT", "change")
    await flushSave()
    expect(page.stored().providers.deepl).toMatchObject({ enabled: true, apiKey: "abc", deepl: { formality: "more", english: "EN-GB", portuguese: "PT-PT" } })
    pick("DeepLX")
    pick("DeepL API")
    expect(control<HTMLSelectElement>(ENGLISH.t("labelDeeplEnglish")).value).toBe("EN-GB")
  })

  it("Baidu: saves app ID, secret key and edition, with the quota and the languages of the edition", async () => {
    const page = await options()
    pick("百度翻译 (Baidu Translate)")
    expect(panel().textContent).toContain(ENGLISH.t("hintBaiduAppId"))
    const edition = control<HTMLInputElement>(ENGLISH.t("labelBaiduEdition"))
    const hint = () => field(ENGLISH.t("labelBaiduEdition")).querySelector(".hint")!.textContent
    expect([edition.value, hint()]).toEqual(["standard", ENGLISH.t("hintBaiduStandard")])
    fire(control(ENGLISH.t("labelAppId")), " 20240101 ")
    fire(control(ENGLISH.t("labelSecretKey")), "secret")
    for (const [value, key] of [["advanced", "hintBaiduAdvanced"], ["premium", "hintBaiduPremium"]] as const) {
      fire(edition, value, "change")
      expect(hint()).toBe(ENGLISH.t(key))
    }
    await flushSave()
    expect(page.stored().providers.baidu).toMatchObject({ enabled: true, appId: "20240101", apiKey: "secret", edition: "premium" })
  })

  it("Youdao and Caiyun: app ID and secret, a token and the directions", async () => {
    const page = await options()
    pick("有道智云 (Youdao)")
    fire(control(ENGLISH.t("labelAppId")), "app")
    fire(control(ENGLISH.t("labelAppSecret")), "secret")
    pick("彩云小译 (Caiyun)")
    expect(panel().textContent).toContain(ENGLISH.t("hintCaiyun"))
    fire(control(ENGLISH.t("labelToken")), "token")
    await flushSave()
    expect(page.stored().providers.youdao).toMatchObject({ enabled: true, appId: "app", apiKey: "secret" })
    expect(page.stored().providers.caiyun).toMatchObject({ enabled: true, apiKey: "token" })
  })
})

describe("summary and to-dos", () => {
  it("chooses the service among the AI tier and the added AI services, and saves model, length, panel, parts, button and the automatic summary", async () => {
    const page = await options((s) => {
      s.providers.anthropic = { enabled: true, apiKey: "k", baseURL: "", model: "" }
    })
    const provider = $<HTMLSelectElement>("summaryProvider")
    expect(Array.from(provider.options, (o) => [o.value, o.textContent])).toEqual([
      ["", ENGLISH.t("aiServiceOfTier")],
      ["anthropic", "Anthropic Claude"],
    ])
    // Without an AI tier and with no service chosen there is no summary.
    expect($("summaryNone").hidden).toBe(false)
    expect($<HTMLInputElement>("summaryModel").placeholder).toBe("")
    set("summaryProvider", "anthropic")
    expect($("summaryNone").hidden).toBe(true)
    expect($<HTMLInputElement>("summaryModel").placeholder).toBe("claude-haiku-5-5")
    set("summaryModel", " claude-sonnet-5-5 ", "input")
    // A fraction is rounded, a value below the range clamped.
    set("summaryMaxTokens", "850.5")
    expect($<HTMLInputElement>("summaryMaxTokens").value).toBe("851")
    set("summaryMaxTokens", "50")
    expect($<HTMLInputElement>("summaryMaxTokens").value).toBe("200")
    set("summaryDisplay", "collapsed")
    expect([$<HTMLSelectElement>("summaryAuto").value, Array.from($<HTMLSelectElement>("summaryAuto").options, (o) => o.textContent)]).toEqual(["off", [ENGLISH.t("summaryAutoOff"), ENGLISH.t("summaryAutoTranslated"), ENGLISH.t("summaryAutoAlways")]])
    set("summaryAuto", "translated")
    $<HTMLInputElement>("summaryPart-questions").click()
    $<HTMLInputElement>("summaryInline").click()
    await flushSave()
    expect(page.stored().summary).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5", inlineButton: true, auto: "translated", parts: ["summary", "actions", "dates"], maxOutputTokens: 200, display: "collapsed" })
    set("summaryDisplay", "expanded")
    $<HTMLInputElement>("summaryPart-questions").click()
    set("summaryProvider", "")
    set("summaryAuto", "always")
    await flushSave()
    expect(page.stored().summary).toMatchObject({ provider: null, auto: "always", parts: ["summary", "actions", "questions", "dates"], display: "expanded" })
  })

  it("follows the services that are added and removed", async () => {
    await options((s) => {
      s.tiers.ai = "openai"
      s.providers.openai.apiKey = "k"
      s.summary.provider = "deepseek"
    })
    // A chosen service that is not added: the summary uses the AI tier.
    expect($<HTMLSelectElement>("summaryProvider").value).toBe("")
    expect($<HTMLInputElement>("summaryModel").placeholder).toBe("gpt-6-luna")
    Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === "DeepSeek")!.click()
    Array.from($("providerPanel").querySelectorAll("button")).find((b) => b.textContent === ENGLISH.t("buttonAddProvider"))!.click()
    expect($<HTMLSelectElement>("summaryProvider").value).toBe("deepseek")
  })

  it("edits the summary prompt beside the prompts of the AI tier, with its Restore button", async () => {
    const page = await options()
    const box = $<HTMLTextAreaElement>("prompt-summary")
    expect(box.value).toBe(box.placeholder)
    set("prompt-summary", "Summarize in {{to}}.", "input")
    await flushSave()
    expect(page.stored().prompts.summary).toBe("Summarize in {{to}}.")
    $("reset-summary").click()
    await flushSave()
    expect(page.stored().prompts.summary).toBe("")
  })
})

describe("the connection check of the free routes", () => {
  const reach = () => document.querySelector<HTMLElement>("#providerPanel .reach")
  const tests = (page: Awaited<ReturnType<typeof options>>) => page.sendMessage.mock.calls.filter(([req]) => (req as BackgroundRequest).type === "testProvider")

  it("checks Google with the fixed test sentence once per page a moment after it is shown, and says it is reachable", async () => {
    const page = await options(undefined, { respond: (req) => (req.type === "testProvider" ? { ok: true, text: "你好！" } : undefined) })
    expect(document.querySelector("#providerPanel h3")!.textContent).toContain("Google")
    expect(reach()!.textContent).toBe(ENGLISH.t("reachRunning"))
    expect(tests(page)).toEqual([])
    await vi.advanceTimersByTimeAsync(600)
    await until(() => expect(reach()!.classList.contains("ok")).toBe(true))
    // The time of the answer: performance.now() is faked as well, and no time passes while the answer comes.
    expect(reach()!.textContent).toBe(ENGLISH.t("reachOk", [0]))
    expect(tests(page)).toEqual([[{ type: "testProvider", providerId: "google-free", config: expect.objectContaining({ apiKey: "" }), targetLang: "en" }]])
    // Shown again: the result of the page, no second request. Another service in passing sends nothing.
    Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === "Microsoft Translator (free)")!.click()
    Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === "Google Translate (free)")!.click()
    await vi.advanceTimersByTimeAsync(600)
    await until(() => expect(reach()!.classList.contains("ok")).toBe(true))
    expect(tests(page)).toHaveLength(1)
    // A service with a key of its own is not checked.
    Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === "DeepL API")!.click()
    expect(reach()).toBeNull()
  })

  it("names the reason and the services that work without the route when it cannot be reached, and checks nothing offline", async () => {
    const error = `${ENGLISH.t("errNetwork", ["Google", "translate.googleapis.com"])}\n${ENGLISH.t("hintNetwork")}\n${ENGLISH.t("hintUnreachableGoogle")}`
    await options(undefined, { respond: (req) => (req.type === "testProvider" ? { ok: false, error } : undefined) })
    await vi.advanceTimersByTimeAsync(600)
    await until(() => expect(reach()!.classList.contains("fail")).toBe(true))
    expect(reach()!.querySelector(".test-title")!.textContent).toBe(ENGLISH.t("reachFailed"))
    expect(reach()!.textContent).toContain("mainland China")
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    const offline = await options(undefined, { respond: (req) => (req.type === "testProvider" ? { ok: true, text: "x" } : undefined) })
    expect(reach()!.textContent).toBe(ENGLISH.t("reachOffline"))
    await vi.advanceTimersByTimeAsync(600)
    expect(tests(offline)).toEqual([])
  })
})

describe("settings page", () => {
  const providerList = () =>
    Array.from(document.querySelectorAll("#providerList li")).map((li) => (li.classList.contains("group") ? `# ${li.textContent}` : li.firstChild!.firstChild!.textContent))

  it("groups services into added and available ones, and fills the tiers", async () => {
    await openPage("options", createDefaultSettings("en"))
    await until(() => expect(document.querySelector("#providerPanel button")).not.toBeNull())
    const list = providerList()
    expect(list.slice(0, 4)).toEqual([`# ${ENGLISH.t("providerGroupAdded")}`, "Google Translate (free)", "Microsoft Translator (free)", `# ${ENGLISH.t("providerGroupAvailable")}`])
    expect(list).toContain("OpenAI")
    expect(list).toContain(ENGLISH.t("providerDictionary"))
    expect(list).toContain("Bergamot (offline)")
    expect(optionTexts($<HTMLSelectElement>("tier-machine"))).toEqual(["", "google-free", "microsoft-free", ADD_SERVICE])
    expect($<HTMLSelectElement>("tier-machine").value).toBe("google-free")
    expect(document.querySelector("#providerList .tag")!.textContent).toBe(ENGLISH.t("providerInUse"))
  })

  it("does not remove a service that a tier uses, and explains why", async () => {
    await openPage("options", createDefaultSettings("en"))
    await until(() => expect(button(ENGLISH.t("buttonRemoveProvider"))).toBeDefined())
    expect(button(ENGLISH.t("buttonRemoveProvider")).disabled).toBe(true)
    expect(document.querySelector("#providerPanel .remove-hint")!.textContent).toBe(ENGLISH.t("removeBlockedTier", [ENGLISH.t("tierMachine")]))
    pick("Microsoft Translator (free)")
    expect(button(ENGLISH.t("buttonRemoveProvider")).disabled).toBe(false)
  })

  it("adds the dictionary and uses it in its tier", async () => {
    const { stored } = await openPage("options", createDefaultSettings("en"))
    await until(() => expect(document.querySelector("#providerList li")).not.toBeNull())
    pick(ENGLISH.t("providerDictionary"))
    expect(document.querySelector("#providerPanel .hint")!.textContent).toBe(ENGLISH.t("hintDictionaryProvider"))
    button(ENGLISH.t("buttonAddProvider")).click()
    button(ENGLISH.t("buttonUse")).click()
    expect($<HTMLSelectElement>("tier-dictionary").value).toBe("dictionary")
    await flushSave()
    expect(stored().tiers).toEqual({ dictionary: "dictionary", machine: "google-free", ai: null })
    expect(button(ENGLISH.t("buttonRemoveProvider")).disabled).toBe(true)
  })

  it("adds a service with the Add button or by typing its key, and removes it again", async () => {
    const { stored } = await openPage("options", createDefaultSettings("en"))
    await until(() => expect(document.querySelector("#providerList li")).not.toBeNull())

    pick("Mistral AI")
    button(ENGLISH.t("buttonAddProvider")).click()
    expect(optionTexts($<HTMLSelectElement>("tier-ai"))).toContain("mistral")

    pick("OpenAI")
    const key = document.querySelector<HTMLInputElement>('#providerPanel input[type="password"]')!
    key.value = "sk-test"
    key.dispatchEvent(new Event("input"))
    expect(optionTexts($<HTMLSelectElement>("tier-ai"))).toContain("openai")
    expect(button(ENGLISH.t("buttonRemoveProvider")).disabled).toBe(false)
    await flushSave()
    expect(stored().providers.openai.enabled).toBe(true)

    button(ENGLISH.t("buttonRemoveProvider")).click()
    expect(optionTexts($<HTMLSelectElement>("tier-ai"))).not.toContain("openai")
    await flushSave()
    expect(stored().providers.openai.enabled).toBe(false)
    // The key stays, so adding the service again restores its configuration.
    expect(stored().providers.openai.apiKey).toBe("sk-test")
  })

  it("refuses to leave every tier empty", async () => {
    const { stored, browser } = await openPage("options", createDefaultSettings("en"))
    await until(() => expect($<HTMLSelectElement>("tier-machine").options.length).toBeGreaterThan(1))
    set("tier-machine", "")
    expect($<HTMLSelectElement>("tier-machine").value).toBe("google-free")
    expect(document.querySelector<HTMLElement>("#tiersEmpty")!.hidden).toBe(false)
    await flushSave()
    expect(browser.local.set).not.toHaveBeenCalled()
    expect(stored().tiers.machine).toBe("google-free")
    set("tier-machine", "microsoft-free")
    expect(document.querySelector<HTMLElement>("#tiersEmpty")!.hidden).toBe(true)
    await flushSave()
    expect(stored().tiers.machine).toBe("microsoft-free")
  })

  it("edits the three prompts and restores a default; the built-in prompt shows in the box and is stored as empty", async () => {
    const { stored } = await openPage("options", createDefaultSettings("en"))
    const box = (kind: string) => document.querySelector<HTMLTextAreaElement>(`#prompt-${kind}`)!
    await until(() => expect(box("precise").value).toBe(DEFAULT_PROMPTS.precise))
    expect(box("bilingual").value).toBe(DEFAULT_PROMPTS.bilingual)
    box("translationOnly").value = "Natural {{to}}."
    box("translationOnly").dispatchEvent(new Event("input"))
    box("translationOnly").dispatchEvent(new Event("change"))
    await flushSave()
    expect(stored().prompts.translationOnly).toBe("Natural {{to}}.")
    document.querySelector<HTMLButtonElement>("#reset-translationOnly")!.click()
    expect(box("translationOnly").value).toBe(DEFAULT_PROMPTS.translationOnly)
    await flushSave()
    expect(stored().prompts.translationOnly).toBe("")
    // Typing the built-in text back stores nothing either.
    box("precise").value = "Short."
    box("precise").dispatchEvent(new Event("input"))
    box("precise").dispatchEvent(new Event("change"))
    await flushSave()
    expect(stored().prompts.precise).toBe("Short.")
    box("precise").value = `${DEFAULT_PROMPTS.precise}\n`
    box("precise").dispatchEvent(new Event("input"))
    box("precise").dispatchEvent(new Event("change"))
    await flushSave()
    expect(stored().prompts.precise).toBe("")
  })

  it("applies presets to each of the three prompts, keeps the box editable and restores the default", async () => {
    const s = createDefaultSettings("en")
    s.targetLang = "pt"
    const { stored } = await openPage("options", s)
    const box = (kind: string) => document.querySelector<HTMLTextAreaElement>(`#prompt-${kind}`)!
    await until(() => expect(optionTexts($<HTMLSelectElement>("presetId"))).toEqual([NO_PRESET, "dialect", "keepTerms", "explainTerms", "style"]))
    set("presetId", "dialect")
    expect(optionTexts($<HTMLSelectElement>("presetOption"))).toEqual(["pt-BR", "pt-PT"])
    const dialect = getPromptPreset("dialect")!
    for (const kind of PROMPT_KINDS) {
      set("presetOption", "pt-PT")
      set("presetKind", kind)
      document.querySelector<HTMLButtonElement>("#presetApply")!.click()
      expect(box(kind).value).toBe(applyPreset(DEFAULT_PROMPTS[kind], dialect, dialect.options!.find((o) => o.id === "pt-PT")))
    }
    await flushSave()
    expect(stored().prompts.precise).toContain(dialect.heading)
    expect(stored().prompts.bilingual).toContain(dialect.heading)

    box("bilingual").value += "\n- Keep it short."
    box("bilingual").dispatchEvent(new Event("input"))
    box("bilingual").dispatchEvent(new Event("change"))
    await flushSave()
    expect(stored().prompts.bilingual.endsWith("- Keep it short.")).toBe(true)
    document.querySelector<HTMLButtonElement>("#reset-bilingual")!.click()
    await flushSave()
    expect(stored().prompts.bilingual).toBe("")
    expect(box("bilingual").value).toBe(DEFAULT_PROMPTS.bilingual)

    // Another target language changes the offered variants.
    set("targetLang", "en")
    expect(optionTexts($<HTMLSelectElement>("presetOption"))).toEqual(["en-GB", "en-US"])
    set("targetLang", "ja")
    expect(optionTexts($<HTMLSelectElement>("presetId"))).not.toContain("dialect")
  })

  it("shows the services of a tier: from the address, from the list's filter and from the last entry of a tier selector", async () => {
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id)
    }
    history.replaceState(null, "", "?tier=dictionary#providers")
    try {
      await openPage("options", createDefaultSettings("en"))
      await until(() => expect(providerList()).toEqual([`# ${ENGLISH.t("providerGroupAvailable")}`, ENGLISH.t("providerDictionary")]))
      expect($<HTMLSelectElement>("providerTierFilter").value).toBe("dictionary")
      expect(document.querySelector("#providerPanel h3")!.textContent).toBe(ENGLISH.t("providerDictionary"))
      expect(scrolled).toEqual(["providers"])
      set("providerTierFilter", "")
      expect(providerList()).toContain("OpenAI")
      set("tier-ai", ADD_SERVICE)
      expect($<HTMLSelectElement>("providerTierFilter").value).toBe("ai")
      expect(providerList()).not.toContain("Google Translate (free)")
      expect($<HTMLSelectElement>("tier-ai").value).toBe("")
      expect(scrolled).toEqual(["providers", "providers"])
    } finally {
      history.replaceState(null, "", location.pathname)
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it("lists the muted notices about missing offline data and brings them back", async () => {
    const s = createDefaultSettings("en")
    s.offlineMutedPairs = ["dictionary:ja>zh-Hans", "bergamot:de>en"]
    const page = await openPage("options", s)
    await until(() => expect(document.querySelector("#mutedPairs")!.textContent).not.toBe(""))
    const entries = [ENGLISH.t("mutedPairEntry", [ENGLISH.t("tierDictionary"), "Japanese (日本語) → Simplified Chinese (简体中文)"]), ENGLISH.t("mutedPairEntry", ["Bergamot", "German (Deutsch) → English"])]
    expect(document.querySelector("#mutedPairs")!.textContent).toBe(ENGLISH.t("mutedPairsList", [ENGLISH.list(entries)]))
    document.querySelector<HTMLButtonElement>("#clearMuted")!.click()
    expect(document.querySelector("#mutedPairs")!.textContent).toBe(ENGLISH.t("mutedPairsNone"))
    expect(document.querySelector<HTMLButtonElement>("#clearMuted")!.disabled).toBe(true)
    await flushSave()
    expect(page.stored().offlineMutedPairs).toEqual([])
    page.external((s) => (s.offlineMutedPairs = ["bergamot:fr>en"]))
    expect(document.querySelector("#mutedPairs")!.textContent).toContain("French")
  })

  it("marks the offline services of the tiers and filters both offline lists from the address or from its link", async () => {
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id)
    }
    history.replaceState(null, "", "?dict=en%3Ezh-Hans&bergamot=ja%3Een%2Cen%3Ezh-Hans#dictionaries")
    try {
      const s = createDefaultSettings("en")
      s.tiers = { dictionary: "dictionary", machine: "bergamot", ai: null }
      let status: OfflineStatus = { bergamot: { missing: ["de>en"], unsupported: false } }
      const page = await openPage("options", s, { respond: (req) => (req.type === "offlineStatus" ? status : req.type === "cacheStats" ? { size: 0 } : undefined) })
      expect(document.querySelector<HTMLInputElement>("#dictFilter")!.value).toBe("en>zh-Hans")
      expect(document.querySelector<HTMLInputElement>("#bergamotFilter")!.value).toBe("ja>en, en>zh-Hans")
      expect(scrolled).toEqual(["dictionaries"])
      await until(() => expect($<HTMLSelectElement>("tier-machine").classList.contains("missing")).toBe(true))
      document.querySelector<HTMLAnchorElement>("#offlineMissing a")!.click()
      expect(document.querySelector<HTMLInputElement>("#bergamotFilter")!.value).toBe("de>en")
      expect(scrolled).toEqual(["dictionaries", "bergamot"])
      // New languages ask again.
      status = {}
      set("targetLang", "ja")
      await until(() => expect($<HTMLSelectElement>("tier-machine").classList.contains("missing")).toBe(false))
      status = { dictionary: { missing: ["en>ko"], unsupported: false } }
      set("sourceLang", "en")
      await until(() => expect($<HTMLSelectElement>("tier-dictionary").classList.contains("missing")).toBe(true))
      status = {}
      page.external((s) => (s.tiers.ai = "openai"))
      await until(() => expect($<HTMLSelectElement>("tier-dictionary").classList.contains("missing")).toBe(false))
      status = { dictionary: { missing: ["en>de"], unsupported: false } }
      page.notify({ type: "offlineDataChanged" })
      await until(() => expect($<HTMLSelectElement>("tier-dictionary").classList.contains("missing")).toBe(true))
    } finally {
      history.replaceState(null, "", location.pathname)
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it("opens the setup guide", async () => {
    const { created } = await openPage("options", createDefaultSettings("en"))
    await until(() => expect(document.querySelector("#openWelcome")!.textContent).toBe(ENGLISH.t("openWelcome")))
    document.querySelector<HTMLButtonElement>("#openWelcome")!.click()
    expect(created).toEqual(["moz-extension://test/welcome.html"])
  })

  it("disables the thinking switch for providers without a thinking parameter", async () => {
    const s = createDefaultSettings("en")
    s.tiers.ai = "lmstudio"
    await openPage("options", s)
    await until(() => expect(document.querySelector("#providerPanel button")).not.toBeNull())
    const box = Array.from(document.querySelectorAll<HTMLInputElement>('#providerPanel input[type="checkbox"]'))[0]
    expect(box.disabled).toBe(true)
    expect(document.querySelector("#providerPanel")!.textContent).toContain(ENGLISH.t("hintThinkingUnsupported"))
  })
})

describe("dictionaries on the settings page", () => {
  const INDEX = {
    version: 1,
    packs: [
      {
        src: "en",
        tgt: "zh-Hans",
        file: "dict-en-zh-Hans.tsv.gz",
        bytes: 718971,
        rawBytes: 1916711,
        entries: 57640,
        forms: 32827,
        sha256: "f2".repeat(32),
        source: "ECDICT",
        license: "MIT",
        attribution: "ECDICT by skywind3000 (https://github.com/skywind3000/ECDICT); MIT License",
      },
    ],
  }
  const rows = () => Array.from(document.querySelectorAll<HTMLLIElement>("#dictList li"))

  it("lists the packs of the release with size, license and attribution", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory())
    await openPage("options", createDefaultSettings("en"), { fetchUrl: async () => jsonResponse(INDEX) })
    await until(() => expect(rows()).toHaveLength(1))
    const text = rows()[0].textContent!
    expect(text).toContain("English → ")
    expect(text).toContain(ENGLISH.t("dictPackMeta", ["0.7", "57,640", "MIT"]))
    expect(text).toContain("ECDICT by skywind3000")
    expect(rows()[0].querySelector("button")!.textContent).toBe(ENGLISH.t("buttonDownload"))
    expect(document.querySelector("#dictStatus")!.textContent).toBe("")
  })

  it("says why the list could not be loaded", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory())
    await openPage("options", createDefaultSettings("en"), { fetchUrl: async () => new Response("Not Found", { status: 404 }) })
    await until(() => expect(document.querySelector("#dictStatus")!.textContent).toContain("HTTP 404"))
    expect(document.querySelector("#dictStatus")!.textContent!.startsWith(ENGLISH.t("dictIndexFailed", [""]).trim())).toBe(true)
    expect(rows()).toHaveLength(0)
  })

  it("loads the list of another release tag at once, before the tag is saved", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory())
    const urls: string[] = []
    const { stored, offline } = await openPage("options", createDefaultSettings("en"), {
      fetchUrl: async (url) => {
        urls.push(url)
        return jsonResponse(INDEX)
      },
    })
    await until(() => expect(urls).toHaveLength(1))
    const tag = document.querySelector<HTMLInputElement>("#dictReleaseTag")!
    expect(tag.value).toBe("dicts-v1")
    tag.value = "dicts-v2"
    tag.dispatchEvent(new Event("change"))
    // The settings are written 300 ms later; the request names the tag of the page, so the list does not show the old release.
    expect(offline.requests.filter((r) => r.type === "offlineList").at(-1)).toEqual({ type: "offlineList", service: "dictionary", refresh: false, tag: "dicts-v2" })
    expect(stored().dictionary.releaseTag).toBe("dicts-v1")
    await until(() => expect(urls.at(-1)).toContain("/dicts-v2/dict-index.json"))
    await until(() => expect(document.querySelectorAll("#dictList li")).toHaveLength(1))
    await flushSave()
    expect(stored().dictionary.releaseTag).toBe("dicts-v2")
  })
})

describe("offline models on the settings page", () => {
  const PAIRS = [
    { src: "en", tgt: "zh-Hans", version: "3.0", architecture: "base", bytes: 36_175_872, rawBytes: 1, installed: true },
    { src: "ja", tgt: "en", version: "3.0", architecture: "base", bytes: 30_000_000, rawBytes: 1, installed: false },
    { src: "de", tgt: "en", version: "3.1", architecture: "base", bytes: 25_000_000, rawBytes: 1, installed: true, installedVersion: "3.0" },
  ]
  const rows = () => Array.from(document.querySelectorAll<HTMLLIElement>("#bergamotList li"))
  const row = (start: string) => rows().find((li) => li.textContent!.startsWith(start))!
  const rowButton = (li: HTMLLIElement, text: string) => Array.from(li.querySelectorAll("button")).find((b) => b.textContent === text)!

  /** The Bergamot manager of the background script: an installation reaches half of its bytes and ends when cancelled; `requests` records what the page asks. */
  function background() {
    const requests: BackgroundRequest[] = []
    const bergamot = bergamotStandIn(PAIRS, {
      install: (_src, _tgt, onProgress, signal) =>
        new Promise((_, reject) => {
          onProgress?.(15_000_000, 30_000_000)
          signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
        }),
    })
    return { requests, page: { bergamot, respond: (req: BackgroundRequest) => void requests.push(req) } }
  }

  it("lists the pairs with size, state and updates, the needed ones first", async () => {
    const s = createDefaultSettings("en")
    s.sourceLang = "ja"
    s.targetLang = "zh-CN"
    const bg = background()
    await openPage("options", s, bg.page)
    await until(() => expect(rows()).toHaveLength(3))
    expect(document.querySelector("#bergamotNeeded")!.textContent).toContain("Japanese")
    expect(rows()[0].textContent).toMatch(/^English → /)
    expect(rows()[1].textContent!.startsWith("Japanese (日本語) → English")).toBe(true)
    expect(row("English → ").textContent).toContain(ENGLISH.t("bergamotPairMeta", ["34.5", "3.0"]))
    expect(row("English → ").textContent).toContain(ENGLISH.t("dictInstalled"))
    expect(row("German").textContent).toContain(ENGLISH.t("bergamotUpdateAvailable", ["3.0", "3.1"]))
    expect(rowButton(row("German"), ENGLISH.t("buttonUpdate"))).toBeDefined()
    expect(rowButton(row("Japanese"), ENGLISH.t("buttonDownload"))).toBeDefined()
  })

  it("filters by language", async () => {
    await openPage("options", createDefaultSettings("en"), background().page)
    await until(() => expect(rows()).toHaveLength(3))
    const filter = document.querySelector<HTMLInputElement>("#bergamotFilter")!
    filter.value = "japan"
    filter.dispatchEvent(new Event("input"))
    expect(rows().map((li) => li.querySelector(".dict-name")!.textContent)).toEqual(["Japanese (日本語) → English"])
    filter.value = "xyz"
    filter.dispatchEvent(new Event("input"))
    expect(document.querySelector("#bergamotStatus")!.textContent).toBe(ENGLISH.t("offlineNoMatch"))
  })

  it("downloads a pair with progress and can cancel", async () => {
    const bg = background()
    await openPage("options", createDefaultSettings("en"), bg.page)
    await until(() => expect(rows()).toHaveLength(3))
    rowButton(row("Japanese"), ENGLISH.t("buttonDownload")).click()
    expect(bg.requests).toContainEqual({ type: "offlineInstall", service: "bergamot", src: "ja", tgt: "en" })
    await until(() => expect(row("Japanese").textContent).toContain(ENGLISH.t("dictDownloading", ["50"])), 2000)
    rowButton(row("Japanese"), ENGLISH.t("buttonCancel")).click()
    expect(bg.requests).toContainEqual({ type: "offlineCancel", service: "bergamot", src: "ja", tgt: "en" })
    await until(() => expect(rowButton(row("Japanese"), ENGLISH.t("buttonDownload"))).toBeDefined())
    expect(row("Japanese").querySelector(".test-result")).toBeNull()
  })

  it("shows the progress of a download another page started, and reads the list again when it has ended", async () => {
    const bg = background()
    const page = await openPage("options", createDefaultSettings("en"), bg.page)
    await until(() => expect(rows()).toHaveLength(3))
    page.notify({ type: "offlineProgressChanged", progress: { bergamot: { "ja>en": { state: "running", done: 6_000_000, total: 30_000_000 } } } })
    expect(row("Japanese").textContent).toContain(ENGLISH.t("dictDownloading", ["20"]))
    expect(rowButton(row("Japanese"), ENGLISH.t("buttonCancel")).title).toBe(ENGLISH.t("tipCancelDownload"))
    const lists = () => bg.requests.filter((r) => r.type === "offlineList" && r.service === "bergamot").length
    const before = lists()
    page.notify({ type: "offlineProgressChanged", progress: { bergamot: {} } })
    page.notify({ type: "offlineDataChanged" })
    await until(() => expect(lists()).toBe(before + 1))
    expect(rowButton(row("Japanese"), ENGLISH.t("buttonDownload"))).toBeDefined()
  })

  it("asks before deleting a pair the current languages need", async () => {
    const bg = background()
    const s = createDefaultSettings("en")
    s.targetLang = "zh-CN"
    await openPage("options", s, bg.page)
    await until(() => expect(rows()).toHaveLength(3))
    rowButton(row("English → "), ENGLISH.t("buttonDelete")).click()
    expect(row("English → ").textContent).toContain(ENGLISH.t("bergamotDeleteNeeded"))
    expect(bg.requests.some((r) => r.type === "offlineRemove")).toBe(false)
    rowButton(row("English → "), ENGLISH.t("buttonDeleteAnyway")).click()
    await until(() => expect(bg.requests).toContainEqual({ type: "offlineRemove", service: "bergamot", src: "en", tgt: "zh-Hans" }))
    // A pair nobody needs goes at once.
    rowButton(row("German"), ENGLISH.t("buttonDelete")).click()
    await until(() => expect(bg.requests).toContainEqual({ type: "offlineRemove", service: "bergamot", src: "de", tgt: "en" }))
  })
})

describe("Microsoft Translator interface", () => {
  const radio = (value: string) => document.querySelector<HTMLInputElement>(`#providerPanel input[name="microsoftMode"][value="${value}"]`)!
  const azureFields = () => document.querySelector<HTMLElement>("#providerPanel .azure-fields")!
  const change = (input: HTMLInputElement, value: string) => {
    input.value = value
    input.dispatchEvent(new Event("input"))
  }

  it("shows the key, region and endpoint fields only in key mode", async () => {
    const { stored, sendMessage } = await openPage("options", createDefaultSettings("en"))
    await until(() => expect(document.querySelector("#providerList li")).not.toBeNull())
    pick("Microsoft Translator (free)")
    expect(radio("free").checked).toBe(true)
    expect(azureFields().hidden).toBe(true)
    expect(document.querySelector("#providerPanel .hint")!.textContent).toBe(ENGLISH.t("hintFree"))

    radio("key").checked = true
    radio("key").dispatchEvent(new Event("change"))
    expect(azureFields().hidden).toBe(false)
    const [endpoint, key, region] = Array.from(azureFields().querySelectorAll<HTMLInputElement>("input"))
    expect(endpoint.placeholder).toBe("https://api.cognitive.microsofttranslator.com/translate")
    expect(key.type).toBe("password")
    change(key, " azure-key ")
    change(region, "westeurope")
    await flushSave()
    expect(stored().providers["microsoft-free"]).toMatchObject({ mode: "key", apiKey: "azure-key", region: "westeurope" })

    // The connection test sends the unsaved configuration with the mode.
    button(ENGLISH.t("buttonTest")).click()
    await until(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "testProvider", providerId: "microsoft-free", config: expect.objectContaining({ mode: "key", apiKey: "azure-key", region: "westeurope" }) }),
      ),
    )

    radio("free").checked = true
    radio("free").dispatchEvent(new Event("change"))
    expect(azureFields().hidden).toBe(true)
    await flushSave()
    expect(stored().providers["microsoft-free"].mode).toBeUndefined()
  })

  it("opens in key mode when the settings say so, with the saved values", async () => {
    const s = createDefaultSettings("en")
    s.providers["microsoft-free"] = { ...s.providers["microsoft-free"], mode: "key", apiKey: "k", region: "eastus" }
    await openPage("options", s)
    await until(() => expect(document.querySelector("#providerList li")).not.toBeNull())
    pick("Microsoft Translator (free)")
    expect(radio("key").checked).toBe(true)
    expect(azureFields().hidden).toBe(false)
    expect(Array.from(azureFields().querySelectorAll<HTMLInputElement>("input")).map((i) => i.value)).toEqual(["", "k", "eastus"])
  })
})

describe("settings changed in another page", () => {
  const ready = () => until(() => expect($<HTMLSelectElement>("targetLang").options.length).toBeGreaterThan(1))
  const edit = (el: HTMLTextAreaElement, value: string, type: "change" | "input") => {
    el.value = value
    el.dispatchEvent(new Event(type))
  }

  it("settings page: shows a change made in the popup and does not overwrite it on save", async () => {
    const page = await openPage("options", createDefaultSettings("en"))
    await ready()
    page.external((s) => {
      s.autoTranslate = true
      s.targetLang = "de"
    })
    expect($<HTMLInputElement>("autoTranslate").checked).toBe(true)
    expect($<HTMLSelectElement>("targetLang").value).toBe("de")

    set("mode", "translation-only")
    await flushSave()
    expect(page.stored().mode).toBe("translation-only")
    expect(page.stored()).toMatchObject({ autoTranslate: true, targetLang: "de" })
  })

  it("settings page: a save made before the change event arrives keeps the change too", async () => {
    const page = await openPage("options", createDefaultSettings("en"))
    await ready()
    page.external((s) => (s.autoTranslate = true), false)
    set("mode", "translation-only")
    await flushSave()
    expect(page.stored().mode).toBe("translation-only")
    expect(page.stored().autoTranslate).toBe(true)
    expect($<HTMLInputElement>("autoTranslate").checked).toBe(true)
  })

  it("settings page: a field being edited wins over a change of the same field elsewhere", async () => {
    const page = await openPage("options", createDefaultSettings("en"))
    await ready()
    const prompt = document.querySelector<HTMLTextAreaElement>("#prompt-bilingual")!
    edit(prompt, "my prompt", "input")
    page.external((s) => {
      s.prompts.bilingual = "other prompt"
      s.tiers.machine = "microsoft-free"
    })
    expect(prompt.value).toBe("my prompt")
    expect($<HTMLSelectElement>("tier-machine").value).toBe("microsoft-free")
    prompt.dispatchEvent(new Event("change"))
    await flushSave()
    expect(page.stored().prompts.bilingual).toBe("my prompt")
    expect(page.stored().tiers.machine).toBe("microsoft-free")
  })

  it("settings page: keeps the typed key when the popup switches the service", async () => {
    const page = await openPage("options", createDefaultSettings("en"))
    await until(() => expect(document.querySelector("#providerList li")).not.toBeNull())
    Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === "OpenAI")!.click()
    const key = document.querySelector<HTMLInputElement>('#providerPanel input[type="password"]')!
    key.focus()
    key.value = "sk-typing"
    key.dispatchEvent(new Event("input"))
    page.external((s) => (s.tiers.machine = "microsoft-free"))
    // The panel is not redrawn under the cursor.
    expect(document.querySelector('#providerPanel input[type="password"]')).toBe(key)
    expect(key.value).toBe("sk-typing")
    key.dispatchEvent(new Event("change"))
    await flushSave()
    expect(page.stored().providers.openai.apiKey).toBe("sk-typing")
    expect(page.stored().tiers.machine).toBe("microsoft-free")
  })
})
