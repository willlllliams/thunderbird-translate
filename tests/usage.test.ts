/**
 * The usage of the online services: the counts by day, month, service and model and the monthly limits
 * (shared/usage.ts), the record of the background script (background/usage.ts), and the way out of every request, which
 * counts its answer and stops a service at its limit (background/outbound.ts), as the translation service uses it.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { BatchParseError } from "../src/background/translators/common"
import { UsageRecord } from "../src/background/usage"
import { HttpError } from "../src/shared/http"
import { ENGLISH, I18n } from "../src/shared/i18n"
import { createMailContext } from "../src/shared/mail-context"
import { createDefaultSettings, type ProviderConfig, resolveProvider, type Settings } from "../src/shared/settings"
import { addUsage, costOf, dayOf, foldDays, isCharged, monthlyLimit, monthOf, nearLimit, readUsage, USAGE_KEY, usageByModel, type UsageLog, usageModel, usedThisMonth } from "../src/shared/usage"
import { asFetch, chatCompletion, createService, googleAnswer, jsonResponse, memoryStorage, testOutbound, translateOne, useFakeTimers } from "./helpers"

afterEach(() => vi.useRealTimers())

const NOW = new Date(2026, 11, 29, 13, 5)

/** Three months: December with its last day still on its own. */
const LOG: UsageLog = {
  "2026-10": { "openai|gpt-6-luna": [2, 200, 20] },
  "2026-12": { "openai|gpt-6-luna": [10, 1000, 100], "openai|gpt-6-sol": [1, 50, 5], "deepl|": [4, 4000, 0] },
  "2026-12-29": { "openai|gpt-6-luna": [3, 300, 30], "google-free|": [1, 12, 0] },
}

const cfg = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({ enabled: true, apiKey: "k", baseURL: "", model: "", ...over })

function settingsWith(providers: Record<string, Partial<ProviderConfig>>, change: (s: Settings) => void = () => {}): Settings {
  const s = createDefaultSettings("en")
  for (const [id, over] of Object.entries(providers)) s.providers[id] = cfg(over)
  change(s)
  return s
}

describe("the counts", () => {
  it("belong to the day and the month of this computer", () => {
    expect([dayOf(NOW), monthOf(NOW)]).toEqual(["2026-12-29", "2026-12"])
    expect([dayOf(new Date(2027, 0, 5)), monthOf(new Date(2027, 0, 5))]).toEqual(["2027-01-05", "2027-01"])
  })

  it("are read from storage without what is no count", () => {
    expect(readUsage(structuredClone(LOG))).toEqual(LOG)
    for (const stored of [undefined, null, "2026-12", 5, []]) expect(readUsage(stored)).toEqual({})
    const counts = { good: [1, 2, 3], short: [1, 2], negative: [1, -2, 3], text: [1, "2", 3], empty: null, endless: [1, Infinity, 3] }
    expect(readUsage({ "2026-12": counts, "2026-11": "none", total: { good: [1, 2, 3] } })).toEqual({ "2026-12": { good: [1, 2, 3] } })
  })

  it("of a day go to its month once another day begins", () => {
    const log = structuredClone(LOG)
    foldDays(log, "2026-12-29")
    expect(log).toEqual(LOG)
    foldDays(log, "2026-12-30")
    expect(log).toEqual({
      "2026-10": LOG["2026-10"],
      "2026-12": { "openai|gpt-6-luna": [13, 1300, 130], "openai|gpt-6-sol": [1, 50, 5], "deepl|": [4, 4000, 0], "google-free|": [1, 12, 0] },
    })
  })

  it("add up by model for a day, a month and all time, for one service", () => {
    expect(usageByModel(LOG, "openai", "2026-12-29")).toEqual({ "gpt-6-luna": [3, 300, 30] })
    expect(usageByModel(LOG, "openai", "2026-12")).toEqual({ "gpt-6-luna": [13, 1300, 130], "gpt-6-sol": [1, 50, 5] })
    expect(usageByModel(LOG, "openai", "")).toEqual({ "gpt-6-luna": [15, 1500, 150], "gpt-6-sol": [1, 50, 5] })
    expect(usageByModel(LOG, "google-free", "2026-12")).toEqual({ "": [1, 12, 0] })
    expect(usageByModel(LOG, "gemini", "")).toEqual({})
    // Nothing of the record was added to on the way.
    expect(LOG["2026-12"]["openai|gpt-6-luna"]).toEqual([10, 1000, 100])
  })
})

describe("the monthly limits", () => {
  it("apply to the services that charge: with a key, not a free route nor a server on this computer", () => {
    const charged = (id: string, over: Partial<ProviderConfig> = {}) => isCharged(id, usageModel(cfg(over)))
    expect(["openai", "custom", "deepl", "baidu"].map((id) => charged(id))).toEqual([true, true, true, true])
    expect(["ollama", "lmstudio", "google-free", "microsoft-free", "deeplx", "gone"].map((id) => charged(id))).toEqual([false, false, false, false, false, false])
    expect(charged("microsoft-free", { mode: "key" })).toBe(true)
  })

  it("compare the use of the key of Microsoft Translator alone, not that of its free interface", () => {
    const log: UsageLog = { "2026-12": { "microsoft-free|": [300, 1_500_000, 0], "microsoft-free|Azure Translator": [2, 2000, 0] } }
    const key = cfg({ mode: "key", monthlyAmount: 1_000_000, prices: { "Azure Translator": { input: 10, output: 0 } } })
    expect(usedThisMonth(key, log, "microsoft-free", NOW)).toEqual({ amount: 2000, cost: 0.02 })
    expect(monthlyLimit(key, log, "microsoft-free", NOW)).toEqual({ used: 2000, limit: 1_000_000 })
    // The limits of the key do not stop the free interface.
    expect(monthlyLimit({ ...key, mode: undefined, monthlyAmount: 1 }, log, "microsoft-free", NOW)).toBeNull()
  })

  it("compare the tokens or characters and the cost of this month", () => {
    expect(costOf([1, 2_000_000, 500_000], { input: 0.5, output: 4 })).toBe(3)
    expect([costOf([1, 100, 100]), costOf()]).toEqual([0, 0])
    const prices = { "gpt-6-luna": { input: 1000, output: 10_000 } }
    // gpt-6-sol has no price: its tokens count, its cost does not.
    expect(usedThisMonth({ prices }, LOG, "openai", NOW)).toEqual({ amount: 1485, cost: 2.6 })
    expect(usedThisMonth({}, LOG, "openai", NOW)).toEqual({ amount: 1485, cost: 0 })
    expect(usedThisMonth({ prices }, LOG, "openai", new Date(2027, 0, 1))).toEqual({ amount: 0, cost: 0 })
  })

  it("report the one closest to its end, and none where none is set or nothing is charged", () => {
    const prices = { "gpt-6-luna": { input: 1000, output: 10_000 } }
    expect(monthlyLimit(cfg({ monthlyAmount: 2000 }), LOG, "openai", NOW)).toEqual({ used: 1485, limit: 2000 })
    expect(monthlyLimit(cfg({ prices, monthlyAmount: 2000, monthlyCost: 2.7 }), LOG, "openai", NOW)).toEqual({ used: 2.6, limit: 2.7 })
    expect(monthlyLimit(cfg({ prices, monthlyAmount: 1400, monthlyCost: 100 }), LOG, "openai", NOW)).toEqual({ used: 1485, limit: 1400 })
    expect(monthlyLimit(cfg(), LOG, "openai", NOW)).toBeNull()
    expect(monthlyLimit(undefined, LOG, "openai", NOW)).toBeNull()
    expect(monthlyLimit(cfg({ monthlyAmount: 1 }), LOG, "google-free", NOW)).toBeNull()
  })

  it("are pointed out from 80% on, for the services in use only", () => {
    const providers = { openai: { monthlyAmount: 1800 }, deepl: { monthlyAmount: 4000 }, gemini: { monthlyAmount: 1 } }
    const near = (change: (s: Settings) => void) => nearLimit(settingsWith(providers, change), LOG, NOW)
    expect(near(() => {})).toEqual([])
    expect(near((s) => (s.tiers.ai = "openai"))).toEqual([{ id: "openai", share: 1485 / 1800 }])
    expect(near((s) => (s.tiers = { dictionary: null, machine: "deepl", ai: "openai" }))).toEqual([
      { id: "deepl", share: 1 },
      { id: "openai", share: 1485 / 1800 },
    ])
    // The summary and the images have a service of their own, the images while they are translated.
    expect(near((s) => (s.summary.provider = "openai"))).toEqual([{ id: "openai", share: 1485 / 1800 }])
    const images = (mode: "ask" | "off", precise = true) =>
      near((s) => {
        s.tiers.ai = "gemini"
        s.precise.enabled = precise
        Object.assign(s.image, { provider: "openai", mode })
      })
    expect(images("ask")).toEqual([{ id: "openai", share: 1485 / 1800 }])
    expect([images("off"), images("ask", false)]).toEqual([[], []])
    const below = settingsWith({ openai: { monthlyAmount: 1900 } }, (s) => (s.tiers.ai = "openai"))
    expect(nearLimit(below, LOG, NOW)).toEqual([])
  })
})

describe("the record in storage.local", () => {
  const openai = { id: "openai", model: "gpt-6-luna" }

  it("takes the stored counts first, adds to them and is written once, a moment later", async () => {
    useFakeTimers()
    const storage = memoryStorage()
    await storage.set(USAGE_KEY, LOG)
    const set = vi.spyOn(storage, "set")
    const record = new UsageRecord(storage, () => NOW)
    await record.ready()
    expect(record.current).toEqual(LOG)
    record.add(openai, 100, 10)
    record.add(openai, 100, 10)
    expect(record.current["2026-12-29"]["openai|gpt-6-luna"]).toEqual([5, 500, 50])
    expect(set).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(set).toHaveBeenCalledTimes(1)
    expect(storage.data.get(USAGE_KEY)).toEqual(record.current)
    await vi.advanceTimersByTimeAsync(5000)
    expect(set).toHaveBeenCalledTimes(1)
  })

  it("counts what goes through the free interface of Microsoft Translator and with the key of the user apart", () => {
    useFakeTimers()
    const record = new UsageRecord(memoryStorage(), () => NOW)
    const send = (mode?: "key") => record.add(resolveProvider(settingsWith({ "microsoft-free": { mode } }), "microsoft-free"), 50, 0)
    send()
    send("key")
    send("key")
    expect(record.current).toEqual({ "2026-12-29": { "microsoft-free|": [1, 50, 0], "microsoft-free|Azure Translator": [2, 100, 0] } })
  })

  it("adds the day that is over to its month with the first count of the next day", async () => {
    useFakeTimers()
    let now = NOW
    const record = new UsageRecord(memoryStorage(), () => now)
    record.add(openai, 100, 10)
    now = new Date(2027, 0, 1)
    record.add(openai, 1, 1)
    expect(record.current).toEqual({ "2026-12": { "openai|gpt-6-luna": [1, 100, 10] }, "2027-01-01": { "openai|gpt-6-luna": [1, 1, 1] } })
  })

  it("counts on in memory while storage cannot be read, and never writes over what it has not read", async () => {
    useFakeTimers()
    const storage = memoryStorage()
    await storage.set(USAGE_KEY, LOG)
    const get = vi.spyOn(storage, "get").mockRejectedValue(new Error("QuotaExceededError"))
    const record = new UsageRecord(storage, () => NOW)
    await record.ready()
    record.add(openai, 100, 10)
    await vi.advanceTimersByTimeAsync(1000)
    expect(record.current).toEqual({ "2026-12-29": { "openai|gpt-6-luna": [1, 100, 10] } })
    expect(storage.data.get(USAGE_KEY)).toEqual(LOG)
    // Readable again: the counts so far go on top of the stored ones.
    get.mockRestore()
    record.add(openai, 100, 10)
    await vi.advanceTimersByTimeAsync(1000)
    expect(record.current["2026-12-29"]["openai|gpt-6-luna"]).toEqual([5, 500, 50])
    expect(storage.data.get(USAGE_KEY)).toEqual(record.current)
  })

  it("keeps the counts when a write fails, for the next one", async () => {
    useFakeTimers()
    const storage = memoryStorage()
    const set = vi.spyOn(storage, "set").mockRejectedValueOnce(new Error("disk full"))
    const record = new UsageRecord(storage, () => NOW)
    record.add(openai, 100, 10)
    await vi.advanceTimersByTimeAsync(1000)
    expect(storage.data.size).toBe(0)
    record.add(openai, 100, 10)
    await vi.advanceTimersByTimeAsync(1000)
    expect(set).toHaveBeenCalledTimes(2)
    expect(storage.data.get(USAGE_KEY)).toEqual({ "2026-12-29": { "openai|gpt-6-luna": [2, 200, 20] } })
  })

  it("starts again from zero after a reset, also one before the first count, and leaves out the counts that waited for a write", async () => {
    useFakeTimers()
    const storage = memoryStorage()
    await storage.set(USAGE_KEY, LOG)
    const record = new UsageRecord(storage, () => NOW)
    await record.reset()
    expect(storage.data.get(USAGE_KEY)).toEqual({})
    record.add(openai, 100, 10)
    await record.reset()
    await vi.advanceTimersByTimeAsync(1000)
    expect([record.current, storage.data.get(USAGE_KEY)]).toEqual([{}, {}])
    // A record that cannot be read is replaced all the same.
    vi.spyOn(storage, "get").mockRejectedValue(new Error("damaged"))
    storage.data.set(USAGE_KEY, "damaged")
    await new UsageRecord(storage).reset()
    expect(storage.data.get(USAGE_KEY)).toEqual({})
  })
})

describe("the way out", () => {
  /** Outbound over a record of its own; `counted` lists what was added to it. */
  function way(settings: Settings, log: UsageLog = {}) {
    const usage = { current: structuredClone(log), ready: async () => {}, now: () => NOW, add: vi.fn(({ id, model }: { id: string; model: string }, input: number, output: number) => addUsage(usage.current, dayOf(NOW), `${id}|${model}`, [1, input, output])) }
    const outbound = testOutbound(() => settings, { usage })
    const provider = (id: string) => resolveProvider(settings, id)
    return { outbound, usage, provider, counted: () => usage.add.mock.calls.map(([p, input, output]) => [p.id, p.model, input, output]) }
  }
  /** The text of errLimitReached. */
  const reached = (name: string, used: number, limit: number) => ENGLISH.t("errLimitReached", [name, used, limit])

  it("counts the tokens an AI service reports, and the characters of the texts sent to the others", async () => {
    const { outbound, provider, counted } = way(settingsWith({ openai: { model: "gpt-6-luna" }, deepl: {} }))
    expect(await outbound.send("text", provider("openai"), async (onUsage) => (onUsage(120, 30), "Hallo"))).toBe("Hallo")
    // An emoji is one character, as for DeepL.
    await outbound.send("text", provider("deepl"), async () => ["Hallo", "Welt"], { texts: ["Hello 👋", "World"] })
    expect(counted()).toEqual([
      ["openai", "gpt-6-luna", 120, 30],
      ["deepl", "", 12, 0],
    ])
  })

  it("counts an answer whose paragraphs do not line up, no failure, and nothing of the offline services", async () => {
    const { outbound, usage, provider, counted } = way(settingsWith({ deepl: {} }))
    const ready = vi.spyOn(usage, "ready")
    await expect(outbound.send("text", provider("deepl"), async () => Promise.reject(new BatchParseError("2 of 3")), { texts: ["abc"] })).rejects.toThrow("2 of 3")
    await expect(outbound.send("text", provider("deepl"), async () => Promise.reject(new HttpError("no", 403)), { texts: ["abc"] })).rejects.toThrow("no")
    expect(counted()).toEqual([["deepl", "", 3, 0]])
    ready.mockClear()
    await outbound.send("text", provider("bergamot"), async () => ["x"], { texts: ["abc"] })
    expect(counted()).toHaveLength(1)
    expect(ready).not.toHaveBeenCalled()
  })

  it("stops a service at its limit without a request and without a retry, the others go on", async () => {
    const { outbound, provider } = way(settingsWith({ openai: { monthlyAmount: 1485 }, gemini: {} }), LOG)
    const task = vi.fn(async () => "x")
    await expect(outbound.send("text", provider("openai"), task)).rejects.toThrow(reached("OpenAI", 1485, 1485))
    await expect(outbound.send("image", provider("openai"), task)).rejects.toThrow(reached("OpenAI", 1485, 1485))
    expect(task).not.toHaveBeenCalled()
    expect(await outbound.send("text", provider("gemini"), task)).toBe("x")
  })

  it("lets a connection test go out at the limit and counts it", async () => {
    const { outbound, provider, counted } = way(settingsWith({ openai: { model: "gpt-6-luna", monthlyAmount: 1 } }), LOG)
    expect(await outbound.send("text", provider("openai"), async (onUsage) => (onUsage(7, 2), "ok"), { sample: true })).toBe("ok")
    expect(counted()).toEqual([["openai", "gpt-6-luna", 7, 2]])
  })

  it("checks the limit as a request leaves the queue: what the requests before it used counts", async () => {
    const settings = settingsWith({ openai: { monthlyAmount: 100 } }, (s) => (s.batch.concurrency = 1))
    const { outbound, provider } = way(settings)
    const send = () => outbound.send("text", provider("openai"), async (onUsage) => (onUsage(90, 10), "ok"))
    const results = await Promise.allSettled([send(), send(), send()])
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "rejected"])
    // A higher limit lets the next one out.
    settings.providers.openai.monthlyAmount = 101
    expect(await send()).toBe("ok")
  })

  it("asks the caller before the limit, so that a request no page waits for is dropped as such", async () => {
    const { outbound, provider } = way(settingsWith({ openai: { monthlyAmount: 1 } }), LOG)
    const check = () => {
      throw new Error("gone")
    }
    await expect(outbound.send("text", provider("openai"), async () => "x", { check })).rejects.toThrow("gone")
  })

  it("names the service in the interface language", async () => {
    const settings = settingsWith({ custom: { baseURL: "https://llm.example/v1", model: "m", monthlyAmount: 1 } })
    const { usage, provider } = way(settings, { "2026-12": { "custom|m": [1, 5, 5] } })
    const outbound = testOutbound(() => settings, { usage, i18n: () => new I18n("de", { providerCustom: "Eigener Dienst" }) })
    await expect(outbound.send("text", provider("custom"), async () => "x")).rejects.toThrow(reached("Eigener Dienst", 10, 1))
  })
})

describe("the translation service", () => {
  /** The service over a record that starts empty; `used` reads it by "service|model". */
  function service(settings: Settings, fetchFn: unknown) {
    const usage = new UsageRecord(memoryStorage(), () => NOW)
    return { ...createService(settings, { fetchFn: asFetch(fetchFn), i18n: () => ENGLISH }, { usage }), used: () => usage.current["2026-12-29"] ?? {} }
  }

  it("counts the paragraphs of a machine translator once, not those from the cache", async () => {
    const { service: s, used } = service(createDefaultSettings("en"), vi.fn(async (_url: string, init: RequestInit) => googleAnswer(init, (q) => `ZH(${q})`)))
    for (let i = 0; i < 2; i++) await translateOne(s, { text: "Hello", providerId: "google-free" })
    expect(used()).toEqual({ "google-free|": [1, 5, 0] })
  })

  it("counts every request of precise translation: the analysis and the paragraphs", async () => {
    const settings = settingsWith({ openai: { model: "gpt-6-luna" } }, (s) => {
      s.precise.enabled = true
      // Two paragraphs do not fit into one request, so the message is analyzed first.
      s.batch.maxItemsPerBatch = 1
    })
    const { service: s, used } = service(settings, vi.fn(async () => chatCompletion("你好")))
    const context = createMailContext(["Hello", "This is the rest of the message."], [0, 1])
    s.setContext(context)
    await translateOne(s, { text: "Hello", providerId: "openai", context: { id: context.id, index: 0 } })
    expect(used()).toEqual({ "openai|gpt-6-luna": [2, 2, 2] })
  })

  it("shows why nothing was translated once the limit is reached; what is cached still shows", async () => {
    const settings = settingsWith({ openai: { model: "gpt-6-luna", monthlyAmount: 2 } })
    const { service: s } = service(settings, vi.fn(async () => chatCompletion("你好")))
    expect(await translateOne(s, { text: "Hello", providerId: "openai" })).toBe("你好")
    await expect(translateOne(s, { text: "Bye", providerId: "openai" })).rejects.toThrow(ENGLISH.t("errLimitReached", ["OpenAI", 2, 2]))
    expect(await translateOne(s, { text: "Hello", providerId: "openai" })).toBe("你好")
  })

  it("counts connection tests, but not the requests that cost nothing: the list of models and the usage of DeepL", async () => {
    const settings = settingsWith({ openai: { monthlyAmount: 1 }, deepl: { monthlyAmount: 1 } })
    const fetchFn = vi.fn(async (url: string) =>
      String(url).endsWith("/models") ? jsonResponse({ data: [{ id: "gpt-6-luna" }] }) : String(url).endsWith("/usage") ? jsonResponse({ character_count: 1, character_limit: 9 }) : chatCompletion("你好"),
    )
    const { service: s, used } = service(settings, fetchFn)
    expect(await s.listModels("openai", cfg())).toEqual([{ id: "gpt-6-luna", vision: "yes" }])
    expect(await s.testProvider("deepl", cfg(), "de")).toBe(ENGLISH.t("testDeeplUsage", [1, 9]))
    expect(used()).toEqual({})
    expect(await s.testProvider("openai", cfg({ model: "gpt-6-sol" }), "zh-CN")).toBe("你好")
    expect(used()).toEqual({ "openai|gpt-6-sol": [1, 1, 1] })
  })
})
