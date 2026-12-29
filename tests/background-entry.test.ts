/** Background script entry: settings, content script ports, requests from pages, shortcuts, installation and script registration. */
import { IDBFactory } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CACHE_STORAGE_KEY } from "../src/background/cache"
import type { BackgroundHookDeps } from "../src/hooks/background"
import { installPack } from "../src/offline/dictionary/download"
import { DictionaryStore } from "../src/offline/dictionary/store"
import { createMailContext } from "../src/shared/mail-context"
import { IDLE_TAB_STATE, type PortPush, type TranslateRequest } from "../src/shared/messages"
import { createDefaultSettings, SETTINGS_KEY, type Settings, toPublicSettings } from "../src/shared/settings"
import { USAGE_KEY, type UsageLog } from "../src/shared/usage"
import { localeText, stubBackgroundApi } from "./fixtures/background-api"
import { packEntry, releaseServer, tsv } from "./fixtures/dictionary"
import { asFetch, chatCompletion, googleAnswer, jsonResponse, until, useFakeTimers } from "./helpers"

beforeEach(() => useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock("../src/offline/bergamot")
  vi.doUnmock("../src/hooks/background")
  vi.resetModules()
})

/** Google endpoint answering G(<text>). */
const google = vi.fn(async (_url: string, init?: RequestInit) => googleAnswer(init, (q) => `G(${q})`))

/** Load the background script over a fake API and wait until its settings are read. */
async function start(options: Parameters<typeof stubBackgroundApi>[0] = {}) {
  google.mockClear()
  const bg = stubBackgroundApi({ fetchUrl: google, ...options })
  vi.resetModules()
  await import("../src/background/index")
  await until(() => expect(bg.api.messageDisplayAction.setTitle).toHaveBeenCalled())
  return bg
}

const stored = (s: Settings) => ({ [SETTINGS_KEY]: structuredClone(s) })
/** The default settings after the user allowed Google Translate in the consent panel. */
const allowed = () => Object.assign(createDefaultSettings(), { onlineConsent: ["google-free@translate.googleapis.com"] })
const settingsWrites = (bg: Awaited<ReturnType<typeof start>>) => bg.api.storage.local.set.mock.calls.filter(([v]) => SETTINGS_KEY in v)
const request = (text: string): TranslateRequest => ({ text, sourceLang: "auto", targetLang: "zh-CN", tiers: ["machine"] })

describe("hook of the e2e build", () => {
  it("runs before the settings are read and reaches the tabs, which are created after it was called", async () => {
    const beforeSettingsRead = vi.fn(async (_deps: BackgroundHookDeps) => {})
    vi.doMock("../src/hooks/background", () => ({ beforeSettingsRead }))
    const bg = await start()
    expect(beforeSettingsRead).toHaveBeenCalledTimes(1)
    expect(beforeSettingsRead.mock.invocationCallOrder[0]).toBeLessThan(bg.api.storage.local.get.mock.invocationCallOrder[0])
    expect(beforeSettingsRead.mock.calls[0][0].tabs().stateOf(1)).toEqual(IDLE_TAB_STATE)
  })
})

describe("settings", () => {
  it("stores the settings of a fresh installation", async () => {
    const bg = await start()
    expect(settingsWrites(bg)).toHaveLength(1)
    expect((bg.local[SETTINGS_KEY] as Settings).tiers).toEqual(createDefaultSettings().tiers)
  })

  it("titles the header button in the interface language", async () => {
    const s = createDefaultSettings()
    s.uiLanguage = "de"
    const bg = await start({ stored: stored(s) })
    expect(bg.api.messageDisplayAction.setTitle).toHaveBeenLastCalledWith({ title: localeText("de", "actionTitle") })
  })

  it("starts when the header button cannot be titled", async () => {
    const bg = stubBackgroundApi({ stored: stored(createDefaultSettings()) })
    bg.api.messageDisplayAction.setTitle.mockRejectedValue(new Error("not supported"))
    vi.resetModules()
    await import("../src/background/index")
    expect(await bg.send({ type: "getTabState", tabId: 1 })).toEqual(IDLE_TAB_STATE)
  })

  it("serves content scripts while the header button title is still pending (Thunderbird starting with a message on screen)", async () => {
    const bg = stubBackgroundApi({ stored: stored(createDefaultSettings()) })
    bg.api.messageDisplayAction.setTitle.mockReturnValue(new Promise(() => {}))
    vi.resetModules()
    await import("../src/background/index")
    const port = bg.connect(3)
    await until(() => expect(port.posted).toEqual([{ type: "settings", settings: toPublicSettings(createDefaultSettings()) }]))
    expect(await bg.send({ type: "getTabState", tabId: 3 })).toMatchObject({ connected: true })
  })

  it("passes a settings change to every content script and applies a new interface language", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const [a, b] = [bg.connect(1), bg.connect(2)]
    await until(() => expect(b.posted).toHaveLength(1))
    bg.api.messageDisplayAction.setBadgeText.mockClear()
    const s = createDefaultSettings()
    s.targetLang = "ja"
    s.uiLanguage = "de"
    bg.storageChanged({ [SETTINGS_KEY]: { newValue: s } }, "local")
    const push: PortPush = { type: "settings", settings: toPublicSettings(s) }
    expect(a.posted.at(-1)).toEqual(push)
    expect(b.posted.at(-1)).toEqual(push)
    await until(() => expect(bg.api.messageDisplayAction.setTitle).toHaveBeenLastCalledWith({ title: localeText("de", "actionTitle") }))
    // The badges of the connected tabs are redrawn in the new language.
    await until(() => expect(bg.api.messageDisplayAction.setBadgeText.mock.calls.map(([d]) => d.tabId).sort()).toEqual([1, 2]))
  })

  it("keeps the interface language when another setting changes, and ignores other keys and areas", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const port = bg.connect(1)
    await until(() => expect(port.posted).toHaveLength(1))
    const titles = bg.api.messageDisplayAction.setTitle.mock.calls.length
    bg.storageChanged({ [SETTINGS_KEY]: { newValue: createDefaultSettings() } }, "sync")
    bg.storageChanged({ other: { newValue: 1 } }, "local")
    expect(port.posted).toHaveLength(1)
    const s = createDefaultSettings()
    s.targetLang = "fr"
    bg.storageChanged({ [SETTINGS_KEY]: { newValue: s } }, "local")
    expect(port.posted).toHaveLength(2)
    await Promise.resolve()
    expect(bg.api.messageDisplayAction.setTitle).toHaveBeenCalledTimes(titles)
  })

  it("applies the cache setting of a change", async () => {
    const bg = await start({ stored: stored(allowed()) })
    const port = bg.connect(1)
    const translate = async (id: number) => {
      port.send({ type: "translate", id, request: request("Hello") })
      await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id }))
    }
    await translate(1)
    await translate(2)
    expect(google).toHaveBeenCalledTimes(1)
    const s = allowed()
    s.cache.enabled = false
    bg.storageChanged({ [SETTINGS_KEY]: { newValue: s } }, "local")
    await translate(3)
    expect(google).toHaveBeenCalledTimes(2)
  })
})

describe("usage", () => {
  it("is counted in storage.local with every answer, until the settings page resets it", async () => {
    const bg = await start({ stored: stored(allowed()) })
    const port = bg.connect(1)
    port.send({ type: "translate", id: 1, request: request("Hello") })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(Object.values(bg.local[USAGE_KEY] as UsageLog)).toEqual([{ "google-free|": [1, 5, 0] }])
    await bg.send({ type: "resetUsage" })
    expect(bg.local[USAGE_KEY]).toEqual({})
  })
})

describe("content script ports", () => {
  it("sends the settings to a new content script and clears its badge", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const port = bg.connect(4)
    await until(() => expect(port.posted).toEqual([{ type: "settings", settings: toPublicSettings(createDefaultSettings()) }]))
    expect(bg.api.messageDisplayAction.setBadgeText).toHaveBeenCalledWith({ tabId: 4, text: "" })
    expect(await bg.send({ type: "getTabState", tabId: 4 })).toEqual({ ...IDLE_TAB_STATE, connected: true })
  })

  it("translates a paragraph: one report per tier, then done", async () => {
    const bg = await start({ stored: stored(allowed()) })
    const port = bg.connect(4)
    port.send({ type: "translate", id: 7, request: request("Hello") })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 7 }))
    expect(port.posted.slice(1)).toEqual([
      { type: "tier", id: 7, tier: "machine", result: { ok: true, text: "G(Hello)" } },
      { type: "done", id: 7 },
    ])
  })

  it("sends nothing to an online service the user has not allowed, and translates at once after the consent panel", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const port = bg.connect(4)
    await until(() => expect(port.posted[0]).toMatchObject({ type: "settings", settings: { consent: [{ id: "google-free", host: "translate.googleapis.com" }] } }))
    port.send({ type: "translate", id: 1, request: request("Hello") })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    expect(port.posted.at(-2)).toEqual({ type: "tier", id: 1, tier: "machine", result: { ok: false, error: localeText("en", "errConsentRequired").replace("$1", "Google Translate (free)") } })
    expect(google).not.toHaveBeenCalled()
    // The content script of the message cannot record a consent; the popup answers its panel, recorded before the
    // panel hears it, and the next request goes out before the storage event arrives.
    expect(await bg.send({ type: "grantConsent", ids: ["google-free"] }, { tab: { id: 4 } })).toBeUndefined()
    port.send({ type: "consentAsk", question: { kind: "text", needs: [{ id: "google-free", host: "translate.googleapis.com" }], uses: ["paragraphs"] } })
    await until(() => expect(bg.api.messageDisplayAction.openPopup).toHaveBeenCalled())
    const asked = (await bg.send({ type: "getTabState", tabId: 4 })) as { consent: { kind: string; id: number }[] }
    expect(asked.consent).toMatchObject([{ kind: "text" }])
    // An answer to another question than the one asked is not recorded.
    await bg.send({ type: "answerConsent", tabId: 4, kind: "text", id: asked.consent[0].id + 1, allowed: true })
    expect(port.posted.at(-1)).not.toEqual({ type: "consentAnswer", kind: "text", allowed: true })
    expect((bg.local[SETTINGS_KEY] as Settings).onlineConsent).toEqual([])
    expect(await bg.send({ type: "answerConsent", tabId: 4, kind: "text", id: asked.consent[0].id, allowed: true })).toBeUndefined()
    expect(port.posted.at(-1)).toEqual({ type: "consentAnswer", kind: "text", allowed: true })
    expect((bg.local[SETTINGS_KEY] as Settings).onlineConsent).toEqual(["google-free@translate.googleapis.com"])
    port.send({ type: "translate", id: 2, request: request("Hello") })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 2 }))
    expect(port.posted.at(-2)).toEqual({ type: "tier", id: 2, tier: "machine", result: { ok: true, text: "G(Hello)" } })
  })

  it("translates the sample message of an extension page without consent: it is no message of the user", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const page = bg.connect(5, undefined, "moz-extension://test/welcome.html")
    page.send({ type: "translate", id: 1, request: request("Hello") })
    await until(() => expect(page.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    expect(page.posted.at(-2)).toEqual({ type: "tier", id: 1, tier: "machine", result: { ok: true, text: "G(Hello)" } })
  })

  it("registers the message for precise mode with a reader of the header of its tab, for a retranslation with a new analysis", async () => {
    const bg = stubBackgroundApi({ stored: stored(createDefaultSettings()) })
    vi.resetModules()
    // Spy on the module instance the background script is about to load.
    const setContext = vi.spyOn((await import("../src/background/service")).TranslationService.prototype, "setContext")
    await import("../src/background/index")
    const context = createMailContext(["Hello", "World"], [0, 1])
    bg.connect(4).send({ type: "context", context })
    expect(setContext).toHaveBeenCalledWith(context, false, expect.any(Function))
    bg.connect(4).send({ type: "context", context, bypassCache: true })
    expect(setContext).toHaveBeenLastCalledWith(context, true, expect.any(Function))
    setContext.mockRestore()
  })
})

describe("requests from pages", () => {
  it("tests a service and describes its failure", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const config = { enabled: true, apiKey: "", baseURL: "", model: "" }
    expect(await bg.send({ type: "testProvider", providerId: "google-free", config, targetLang: "zh-CN" })).toEqual({
      ok: true,
      text: "G(Hello! This is a connection test from Multi Translate for Thunderbird.)",
    })
    const failed = (await bg.send({ type: "testProvider", providerId: "openai", config, targetLang: "zh-CN" })) as { ok: boolean; error: string }
    expect(failed.ok).toBe(false)
    expect(failed.error).toMatch(/API key/)
  })

  it("describes a failed test in the interface language", async () => {
    const s = createDefaultSettings()
    s.uiLanguage = "de"
    const bg = await start({ stored: stored(s) })
    const failed = (await bg.send({ type: "testProvider", providerId: "nope", config: { enabled: true, apiKey: "", baseURL: "", model: "" }, targetLang: "zh-CN" })) as {
      error: string
    }
    expect(failed.error).toBe(localeText("de", "errUnknownProvider").replace("$1", "nope"))
  })

  it("counts and clears the translation cache, which moves from storage.local into IndexedDB", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory())
    const bg = await start({ stored: { ...stored(createDefaultSettings()), [CACHE_STORAGE_KEY]: [["k1", "v1"], ["k2", "v2"]] } })
    expect(await bg.send({ type: "cacheStats" })).toEqual({ size: 2 })
    await bg.send({ type: "clearCache" })
    expect(bg.api.storage.local.remove).toHaveBeenCalledWith(CACHE_STORAGE_KEY)
    expect(await bg.send({ type: "cacheStats" })).toEqual({ size: 0 })
  })

  it("answers the messages of a locale for content scripts", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const answer = (await bg.send({ type: "getLocaleMessages", uiLanguage: "de" })) as { locale: string; messages: Record<string, string> }
    expect(answer.locale).toBe("de")
    expect(answer.messages.actionTitle).toBe(localeText("de", "actionTitle"))
    // "auto" follows Thunderbird's language.
    expect(((await bg.send({ type: "getLocaleMessages", uiLanguage: "auto" })) as { locale: string }).locale).toBe("en")
  })

  it("reads the catalogs of the offline services in use when it starts and when the settings change", async () => {
    const bergamot = { catalog: vi.fn(async () => new Set(["en>de"])), signature: async () => "" }
    vi.doMock("../src/offline/bergamot", () => ({ getBergamot: () => bergamot }))
    const fetchUrl = vi.fn(async (url: string) => (url.endsWith("dict-index.json") ? jsonResponse({ version: 1, packs: [] }) : google(url)))
    const s = createDefaultSettings()
    s.tiers.dictionary = "dictionary"
    const bg = await start({ stored: stored(s), fetchUrl })
    expect(fetchUrl.mock.calls.filter(([url]) => url.endsWith("dict-index.json"))).toHaveLength(1)
    expect(bergamot.catalog).not.toHaveBeenCalled()
    s.tiers.machine = "bergamot"
    bg.storageChanged({ [SETTINGS_KEY]: { newValue: structuredClone(s) } }, "local")
    expect(bergamot.catalog).toHaveBeenCalledTimes(1)
    vi.doUnmock("../src/offline/bergamot")
  })

  it("translates with the installed dictionary packs at once while the index of the release does not answer", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory())
    const EN_ZH = tsv("en", "zh-Hans", { hello: "你好", world: "世界" })
    await installPack(packEntry(EN_ZH), "dicts-v1", new DictionaryStore(), { fetchFn: asFetch(releaseServer([EN_ZH])) })
    const fetchUrl = vi.fn((url: string) => (url.endsWith("dict-index.json") ? new Promise<Response>(() => {}) : google(url)))
    const s = createDefaultSettings()
    s.tiers.dictionary = "dictionary"
    const bg = await start({ stored: stored(s), fetchUrl })
    const port = bg.connect(5)
    const dictionaryOnly = (text: string, sourceLang: string): TranslateRequest => ({ text, sourceLang, targetLang: "zh-CN", tiers: ["dictionary"] })
    port.send({ type: "translate", id: 1, request: dictionaryOnly("hello world", "en") })
    port.send({ type: "translate", id: 2, request: dictionaryOnly("Bonjour", "fr") })
    await until(() => expect(port.posted.filter((m) => m.type === "done")).toHaveLength(2))
    expect(port.posted).toContainEqual({ type: "tier", id: 1, tier: "dictionary", result: { ok: true, text: "你好世界" } })
    expect(port.posted).toContainEqual({ type: "tier", id: 2, tier: "dictionary", result: { ok: false, error: expect.stringContaining("fr → zh-Hans") } })
    expect(port.posted.find((m) => m.type === "tier" && m.id === 2)).not.toHaveProperty("result.missing")
  })

  it("names the source language for the dictionary with the thresholds of the offline translator", async () => {
    const s = createDefaultSettings()
    s.tiers.dictionary = "dictionary"
    const bg = stubBackgroundApi({ stored: stored(s) })
    vi.stubGlobal("indexedDB", new IDBFactory())
    // A reliable answer that covers less than 60 % of the text is a guess.
    Object.assign(bg.api.i18n, { detectLanguage: vi.fn(async () => ({ isReliable: true, languages: [{ language: "fr", percentage: 45 }] })) })
    vi.resetModules()
    await import("../src/background/index")
    const port = bg.connect(4)
    port.send({ type: "translate", id: 1, request: { ...request("Bonjour tout le monde, merci pour votre message"), tiers: ["dictionary"] } })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    expect(port.posted[1]).toMatchObject({ type: "tier", tier: "dictionary", result: { ok: false, error: expect.stringContaining("en → zh-Hans") } })
  })
})

describe("offline data in the background script", () => {
  const EN_ZH = tsv("en", "zh-Hans", { hello: "你好", world: "世界" })
  const JA_EN = tsv("ja", "en", { こんにちは: "hello" })
  const dictionaryOnly = (text: string): TranslateRequest => ({ text, sourceLang: "en", targetLang: "zh-CN", tiers: ["dictionary"] })

  /** The background script with the dictionary tier; the release serves EN_ZH at once and JA_EN never (a download that is still running). */
  async function withRelease() {
    vi.stubGlobal("indexedDB", new IDBFactory())
    const server = releaseServer([EN_ZH, JA_EN])
    const fetchUrl = vi.fn((url: string, init?: RequestInit) => (url.includes("/releases/download/") ? (url.endsWith("dict-ja-en.tsv.gz") ? new Promise<Response>(() => {}) : server(url)) : google(url, init)))
    const s = createDefaultSettings()
    s.tiers.dictionary = "dictionary"
    const bg = await start({ stored: stored(s), fetchUrl })
    const port = bg.connect(5)
    let id = 0
    /** The dictionary result of a paragraph. */
    const translate = async (text: string) => {
      const request = ++id
      port.send({ type: "translate", id: request, request: dictionaryOnly(text) })
      await until(() => expect(port.posted).toContainEqual({ type: "done", id: request }))
      return (port.posted.find((m) => m.type === "tier" && m.id === request) as Extract<PortPush, { type: "tier" }>).result
    }
    const notices = () => ({
      contentScripts: port.posted.filter((m) => m.type === "offlineDataChanged").length,
      pages: bg.api.runtime.sendMessage.mock.calls.filter(([m]) => (m as { type?: string }).type === "offlineDataChanged").length,
    })
    return { bg, port, translate, notices }
  }

  it("translates with a pack installed while the page that asked for it is gone, also after a translation found the pack missing", async () => {
    const { bg, translate, notices } = await withRelease()
    expect(await translate("hello world")).toMatchObject({ ok: false, error: expect.stringContaining("en → zh-Hans") })
    // The page asks for two packs and is closed: nothing more comes from it, and the second pack is still downloading.
    for (const [src, tgt] of [["en", "zh-Hans"], ["ja", "en"]]) void bg.send({ type: "offlineInstall", service: "dictionary", src, tgt, tag: "dicts-v1" })
    await until(async () => expect((await new DictionaryStore().list()).map((p) => p.id)).toEqual(["en>zh-Hans"]))
    expect(await translate("hello world")).toEqual({ ok: true, text: "你好世界" })
    // The installation has ended once the pages heard of it; a notice after this test would reach the stand-ins of the next one.
    await until(() => expect(notices().pages).toBe(1))
  })

  it("completes an installation that no page waits for, reads the packs again and tells the content scripts and the pages once", async () => {
    const { bg, translate, notices } = await withRelease()
    const { Dictionary } = await import("../src/offline/dictionary")
    const invalidate = vi.spyOn(Dictionary.prototype, "invalidate")
    void bg.send({ type: "offlineInstall", service: "dictionary", src: "en", tgt: "zh-Hans", tag: "dicts-v1" })
    await until(() => expect(notices()).toEqual({ contentScripts: 1, pages: 1 }))
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(await translate("hello")).toEqual({ ok: true, text: "你好" })
    expect(notices()).toEqual({ contentScripts: 1, pages: 1 })
  })

  it("lists the packs of the release tag the page names, and removes a pack", async () => {
    const { bg, translate, notices } = await withRelease()
    expect(await bg.send({ type: "offlineList", service: "dictionary", tag: "dicts-v1" })).toMatchObject({ ok: true, items: [{ src: "en", tgt: "zh-Hans", installed: false }, { src: "ja", tgt: "en" }] })
    expect(await bg.send({ type: "offlineInstall", service: "dictionary", src: "en", tgt: "zh-Hans" })).toEqual({ ok: true })
    expect(await translate("hello")).toEqual({ ok: true, text: "你好" })
    expect(await bg.send({ type: "offlineRemove", service: "dictionary", src: "en", tgt: "zh-Hans" })).toEqual({ ok: true })
    expect(notices()).toEqual({ contentScripts: 2, pages: 2 })
    expect(await translate("hello")).toMatchObject({ ok: false })
  })
  it("installs five packs of one request two at a time after the page is gone, leaves out a cancelled queued one, and installs a pack two pages ask for once", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory())
    const texts = [tsv("en", "de", { hello: "hallo" }), tsv("de", "en", { hallo: "hello" }), tsv("en", "fr", { hello: "bonjour" }), tsv("fr", "en", { bonjour: "hello" }), tsv("en", "ja", { hello: "こんにちは" })]
    const server = releaseServer(texts)
    /** Pack downloads wait until the test lets them go. */
    const waiting: (() => void)[] = []
    const files: string[] = []
    const fetchUrl = vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.includes("/releases/download/")) return google(url, init)
      if (!url.endsWith("dict-index.json")) {
        files.push(url.split("/").pop()!)
        await new Promise<void>((resolve) => waiting.push(resolve))
      }
      return server(url)
    })
    const s = createDefaultSettings()
    s.tiers.dictionary = "dictionary"
    const bg = await start({ stored: stored(s), fetchUrl })
    const port = bg.connect(5)
    const pair = (key: string) => ({ src: key.split(">")[0]!, tgt: key.split(">")[1]! })
    const results = Promise.all(["en>de", "de>en", "en>fr", "fr>en", "en>ja"].map((key) => bg.send({ type: "offlineInstall", service: "dictionary", ...pair(key) })))
    // A second page asks for a pack of the first one.
    const second = bg.send({ type: "offlineInstall", service: "dictionary", ...pair("en>de") }) as Promise<unknown>
    await until(() => expect(files).toEqual(["dict-en-de.tsv.gz", "dict-de-en.tsv.gz"]))
    expect(await bg.send({ type: "offlineProgress" })).toMatchObject({ dictionary: { "en>de": { state: "running" }, "de>en": { state: "running" }, "en>fr": { state: "queued" }, "fr>en": { state: "queued" }, "en>ja": { state: "queued" } } })
    await bg.send({ type: "offlineCancel", service: "dictionary", src: "fr", tgt: "en" })
    // The pages that asked are gone: nothing more comes from them.
    await until(() => {
      waiting.splice(0).forEach((resolve) => resolve())
      expect(files).toHaveLength(4)
    })
    waiting.splice(0).forEach((resolve) => resolve())
    expect(await results).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: false, cancelled: true }, { ok: true }])
    expect(await second).toEqual({ ok: true })
    expect(files.sort()).toEqual(["dict-de-en.tsv.gz", "dict-en-de.tsv.gz", "dict-en-fr.tsv.gz", "dict-en-ja.tsv.gz"])
    expect((await new DictionaryStore().list()).map((p) => p.id).sort()).toEqual(["de>en", "en>de", "en>fr", "en>ja"])
    // The content scripts forget their results once, after the last pack; the pages hear of every pack.
    expect(port.posted.filter((m) => m.type === "offlineDataChanged")).toHaveLength(1)
    expect(bg.api.runtime.sendMessage.mock.calls.filter(([m]) => (m as { type?: string }).type === "offlineDataChanged")).toHaveLength(4)
    // The pages follow the progress, at most every 250 ms; the last notice has nothing left.
    await vi.advanceTimersByTimeAsync(250)
    const progress = bg.api.runtime.sendMessage.mock.calls.flatMap(([m]) => ((m as { type?: string }).type === "offlineProgressChanged" ? [(m as unknown as { progress: unknown }).progress] : []))
    expect(progress.length).toBeGreaterThan(0)
    expect(progress.at(-1)).toEqual({ dictionary: {} })
  })
})

describe("remote images", () => {
  it("sends the settings again after the host permissions changed, and opens the popup or else the settings page for the access", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()), tabs: [{ id: 9, url: "moz-extension://test/options.html#providers" }] })
    const port = bg.connect(4)
    await until(() => expect(port.posted).toHaveLength(1))
    const hostAccess = () => port.posted.map((push) => (push.type === "settings" ? push.settings.image.hostAccess : null))
    bg.api.permissions.onAdded.fire({ origins: ["https://*/*"] })
    await until(() => expect(hostAccess()).toEqual([0, 1]))
    bg.api.permissions.onRemoved.fire({ origins: ["https://*/*"] })
    await until(() => expect(hostAccess()).toEqual([0, 1, 2]))
    // A click in the message asks for the access: the popup of its window opens.
    port.send({ type: "remoteAccess" })
    await until(() => expect(bg.api.messageDisplayAction.openPopup).toHaveBeenCalledWith({}))
    // The button is in no toolbar: the settings page, in the tab that shows it already, goes to the line.
    bg.api.messageDisplayAction.openPopup.mockResolvedValue(false)
    port.send({ type: "remoteAccess" })
    await until(() => expect(bg.api.tabs.update).toHaveBeenCalledWith(9, { url: "moz-extension://test/options.html#imageRemote", active: true }))
    expect(bg.api.tabs.create).not.toHaveBeenCalled()
  })

  it("opens one settings page for the requests of the pages and of the notices", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    await bg.send({ type: "openOptions", place: { section: "providers", tier: "ai" } })
    expect(bg.api.tabs.create).toHaveBeenCalledWith({ url: "moz-extension://test/options.html?tier=ai#providers" })
    // The query of the tabs fails: a new tab, as before.
    bg.api.tabs.query.mockRejectedValueOnce(new Error("no tabs"))
    await bg.send({ type: "openOptions", place: { section: "dictionaries" } })
    expect(bg.api.tabs.create).toHaveBeenCalledTimes(2)
    expect(bg.api.tabs.update).not.toHaveBeenCalled()
  })
})

describe("keyboard shortcuts", () => {
  it("switches the display mode back and forth and tells the content scripts", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    const port = bg.connect(4)
    const mode = () => (bg.local[SETTINGS_KEY] as Settings).mode
    expect(mode()).toBe("bilingual")
    await bg.command("toggle-display-mode")
    expect(mode()).toBe("translation-only")
    expect(port.posted.at(-1)).toMatchObject({ type: "settings", settings: { mode: "translation-only" } })
    await bg.command("toggle-display-mode")
    expect(mode()).toBe("bilingual")
  })
})

describe("images of the displayed message", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("reads a part of the message, waits for the consent the content script sent, records it and sends the image to the AI service", async () => {
    const s = allowed()
    s.tiers.ai = "openai"
    s.providers.openai = { enabled: true, apiKey: "sk-image", baseURL: "", model: "" }
    s.precise.enabled = true
    s.onlineConsent.push("openai@api.openai.com")
    const bodies: Record<string, unknown>[] = []
    const fetchUrl = vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.startsWith("https://api.openai.com/")) return google(url, init)
      bodies.push(JSON.parse(String(init?.body)))
      return chatCompletion("| Original | Translation |\n| --- | --- |\n| Umsatz | Revenue |")
    })
    const bg = await start({ stored: stored(s), fetchUrl })
    const getAttachmentFile = vi.fn(async (_id: number, _part: string) => new File([new Uint8Array(6000)], "chart.png", { type: "image/png" }))
    Object.assign(bg.api, { messageDisplay: { getDisplayedMessage: async () => ({ id: 42 }) }, messages: { getAttachmentFile } })
    vi.stubGlobal("createImageBitmap", async () => ({ width: 400, height: 200, close: () => {} }))
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = () => ({ fillRect: () => {}, drawImage: () => {} })
        convertToBlob = async ({ type }: { type: string }) => new Blob([new Uint8Array(900)], { type })
      },
    )
    const port = bg.connect(3)
    await until(() => expect(port.posted[0]?.type).toBe("settings"))
    const image = { source: { part: "1.2" }, width: 400, height: 200, index: 1, action: "translate" as const, round: 1, context: "mail-1" }
    port.send({ type: "image", id: 1, image })
    await until(() => expect(port.posted.at(-1)).toMatchObject({ type: "imageResult", id: 1, result: { status: "error" } }))
    expect(bodies).toEqual([])
    // The button of the message is in no toolbar: the popup page opens in a window of its own for the tab.
    bg.api.messageDisplayAction.openPopup.mockResolvedValue(false)
    const { create } = bg.api.windows
    port.send({ type: "consentAsk", question: { kind: "image", need: { id: "openai", host: "api.openai.com" }, count: 0, each: false, glossary: false, maxLongEdge: 1568, format: "JPEG" } })
    await until(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: "popup", url: "moz-extension://test/popup.html?tab=3" })))
    const [question] = ((await bg.send({ type: "getTabState", tabId: 3 })) as { consent: { id: number }[] }).consent
    await bg.send({ type: "answerConsent", tabId: 3, kind: "image", id: question.id, allowed: true })
    // The last question is answered: the window of the popup page closes.
    await until(() => expect(bg.api.windows.remove).toHaveBeenCalledWith(1))
    port.send({ type: "image", id: 2, image })
    await until(() => expect(port.posted.at(-1)).toMatchObject({ type: "imageResult", id: 2, result: { status: "done", service: "OpenAI", cached: false } }))
    expect(getAttachmentFile).toHaveBeenCalledWith(42, "1.2")
    expect((bg.local[SETTINGS_KEY] as Settings).imageConsent).toEqual(["openai@api.openai.com"])
    expect(JSON.stringify(bodies[0])).toContain('"image_url":{"url":"data:image/jpeg;base64,')
    port.disconnect()
  })
})

describe("installation and content scripts", () => {
  it("opens the welcome page after a new installation only", async () => {
    const bg = await start({ stored: stored(createDefaultSettings()) })
    bg.install("update")
    expect(bg.api.tabs.create).not.toHaveBeenCalled()
    bg.install("install")
    expect(bg.api.tabs.create).toHaveBeenCalledWith({ url: "moz-extension://test/welcome.html" })
  })

  it("registers its eight listeners while the entry module runs, before the content script and without waiting for anything", async () => {
    const bg = stubBackgroundApi({ stored: stored(createDefaultSettings()) })
    const { storage, runtime, commands, permissions, windows } = bg.api
    const listeners = () => [storage.onChanged, runtime.onConnect, runtime.onMessage, commands.onCommand, runtime.onInstalled, permissions.onAdded, permissions.onRemoved, windows.onRemoved].map((event) => event.listeners.length)
    let atRegistration: number[] | undefined
    bg.api.messageDisplayScripts.register.mockImplementation(async () => {
      atRegistration ??= listeners()
      return { unregister: async () => {} }
    })
    // Thunderbird delivers an event that woke the background page only to listeners registered in its first run.
    vi.resetModules()
    await import("../src/background/index")
    expect(atRegistration).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    expect(bg.api.messageDisplayScripts.register).toHaveBeenCalledWith({ js: [{ file: "/content.js" }], css: [{ file: "/content.css" }] })
  })
})

describe("a message shown again", () => {
  it("is told by its Message-ID what was left open in it, and gets the translation from the cache", async () => {
    const bg = await start({ stored: stored(allowed()) })
    let headerMessageId = "a@example.com"
    Object.assign(bg.api, { messageDisplay: { getDisplayedMessage: async () => ({ id: 42, headerMessageId }) } })
    const first = bg.connect(3)
    first.send({ type: "translate", id: 1, request: request("Hello") })
    await until(() => expect(first.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    first.send({ type: "state", state: { active: true, total: 1, done: 1, provisional: 0, failed: 0 } })
    first.disconnect()
    // Another message, then the first one again.
    headerMessageId = "b@example.com"
    const other = bg.connect(3)
    await until(() => expect(other.posted).toHaveLength(1))
    other.disconnect()
    headerMessageId = "a@example.com"
    const again = bg.connect(3)
    await until(() => expect(again.posted.map((msg) => msg.type)).toEqual(["settings", "restore"]))
    expect(again.posted[1]).toEqual({ type: "restore", translation: true, summary: false })
    const asked = google.mock.calls.length
    again.send({ type: "translate", id: 1, request: { ...request("Hello"), cachedOnly: true } })
    await until(() => expect(again.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    expect(again.posted.at(-2)).toEqual({ type: "tier", id: 1, tier: "machine", result: { ok: true, text: "G(Hello)" } })
    expect([google.mock.calls.length, other.posted.map((msg) => msg.type)]).toEqual([asked, ["settings"]])
    again.disconnect()
  })
})
