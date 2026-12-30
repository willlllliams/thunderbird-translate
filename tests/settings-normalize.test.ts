/** The settings as they are read from storage: those of 3.1.1 as they are, every damaged or missing field with its default. */
import { describe, expect, it } from "vitest"
import { LocalizedError } from "../src/shared/errors"
import { DEFAULT_PROMPTS } from "../src/shared/prompts"
import { getPreset, PROVIDER_PRESETS } from "../src/shared/providers"
import {
  createDefaultSettings,
  DEFAULT_DEEPL,
  emptyProviderConfig,
  enabledTiers,
  normalizeSettings,
  type ProviderConfig,
  resolveProvider,
  resolveProviderConfig,
  type Settings,
} from "../src/shared/settings"

const cfg = (over: Partial<ProviderConfig> = {}) => ({ apiKey: "", baseURL: "", model: "", ...over })

/** Settings as 3.1.1 stored them, the first version on the add-on site, with a value of its own in every field. */
const STORED_3_1_1 = {
  uiLanguage: "zh_TW",
  sourceLang: "en",
  targetLang: "zh-TW",
  mode: "translation-only",
  autoTranslate: true,
  renderMarkdown: false,
  tiers: { dictionary: "dictionary", machine: "bergamot", ai: "deepseek" },
  providers: {
    "google-free": { ...cfg(), enabled: false },
    "microsoft-free": { ...cfg({ apiKey: "azure", baseURL: "https://tt.cognitiveservices.azure.com/translate" }), enabled: true, mode: "key", region: "westeurope" },
    dictionary: { ...cfg(), enabled: true },
    bergamot: { ...cfg(), enabled: true },
    baidu: { ...cfg({ apiKey: "k" }), enabled: true, appId: "20260101", edition: "premium" },
    deepl: { ...cfg({ apiKey: "k:fx" }), enabled: true, deepl: { formality: "less", english: "EN-GB", portuguese: "PT-PT" } },
    deepseek: { ...cfg({ apiKey: "sk-ds", temperature: 1 }), enabled: true },
    anthropic: { ...cfg({ apiKey: "sk-ant", model: "claude-sonnet-5", temperature: null }), enabled: true, thinking: true },
  },
  prompts: { bilingual: "B {{to}}", translationOnly: "T {{to}}", precise: "P {{to}}", summary: "S {{to}}", image: "I {{to}}" },
  precise: { enabled: true },
  dictionary: { releaseTag: "dicts-test" },
  offlineMutedPairs: ["dictionary:ja>zh-Hans"],
  onlineConsent: ["deepseek@api.deepseek.com", "custom@"],
  summary: { provider: "anthropic", model: "claude-haiku-4-5", inlineButton: true, auto: "translated", parts: ["summary", "actions"], maxOutputTokens: 900, display: "collapsed" },
  image: {
    mode: "auto",
    provider: "anthropic",
    model: "claude-haiku-4-5",
    sources: { inline: false, attachments: true },
    maxPerMessage: 3,
    minSide: 120,
    minArea: 50000,
    maxAspect: 6,
    skipSignature: false,
    minKB: 8,
    animated: "firstFrame",
    maxLongEdge: 1024,
    format: "webp",
    quality: 0.7,
    maxImageKB: 900,
    maxMessageMB: 4,
    detail: "high",
    output: "both",
    noText: "describe",
    showSource: false,
    useContext: false,
    maxOutputTokens: 2000,
    timeoutSeconds: 120,
    concurrency: 1,
    display: "collapsed",
    showUsage: false,
    confirmEachMessage: true,
  },
  imageConsent: ["anthropic@api.anthropic.com"],
  batch: { batchDelayMs: 80, maxCharsPerBatch: 4000, maxItemsPerBatch: 20, concurrency: 2, maxRetries: 1, timeoutSeconds: 90, llmBatchEnabled: false },
  cache: { enabled: false, maxEntries: 800 },
  style: { preset: "highlight", color: "#ff8800", textColor: "#202124", opacity: 0.6, fontScale: 1.1 },
}

describe("stored settings", () => {
  it("of 3.1.1 are taken over as they are, every field of them", () => {
    const defaults = createDefaultSettings("en")
    for (const [name, value] of Object.entries(STORED_3_1_1)) expect([name, value]).not.toEqual([name, defaults[name as keyof Settings]])
    const s = normalizeSettings(structuredClone(STORED_3_1_1), "en")
    expect(s).toMatchObject(STORED_3_1_1)
    expect(normalizeSettings(structuredClone(s), "en")).toEqual(s)
  })

  it("lose the fields the extension does not have", () => {
    const s = normalizeSettings({ ...STORED_3_1_1, translateSubject: true, systemPrompt: "x" })
    expect(Object.keys(s).sort()).toEqual(Object.keys(createDefaultSettings()).sort())
  })

  it.each([
    ["tiers that are not an object", "openai", { dictionary: null, machine: "google-free", ai: null }],
    ["tiers with unknown services only", { dictionary: "x", machine: "y", ai: "z" }, { dictionary: null, machine: "google-free", ai: null }],
    ["one unknown service", { dictionary: "x", machine: "deeplx", ai: null }, { dictionary: null, machine: "deeplx", ai: null }],
  ])("tiers from %s", (_name, tiers, expected) => {
    expect(normalizeSettings({ tiers }).tiers).toEqual(expected)
  })
})

describe("normalization of each field", () => {
  const field = (stored: object, path: string) => path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], normalizeSettings(stored))
  const at = (path: string, value: unknown) => path.split(".").reduceRight<unknown>((inner, k) => ({ [k]: inner }), value) as object

  it.each([
    ["readLanguages", ["en", "xx", 3, "zh-CN", "en"], ["zh-CN", "en"]],
    ["readLanguages", "en", []],
    ["aiOnDemand", "yes", false],
    ["batch.batchDelayMs", -5, 0],
    ["batch.batchDelayMs", 99999, 2000],
    ["batch.batchDelayMs", "120", 120],
    ["batch.batchDelayMs", "soon", 50],
    ["batch.batchDelayMs", Number.POSITIVE_INFINITY, 50],
    ["batch.maxCharsPerBatch", 10, 200],
    ["batch.maxCharsPerBatch", 1e6, 50000],
    ["batch.maxItemsPerBatch", 0, 1],
    ["batch.maxItemsPerBatch", 500, 200],
    ["batch.concurrency", 0, 1],
    ["batch.concurrency", 100, 20],
    ["batch.maxRetries", -1, 0],
    ["batch.maxRetries", 11, 10],
    ["batch.llmBatchEnabled", false, false],
    ["batch.llmBatchEnabled", "no", true],
    ["cache.enabled", false, false],
    ["cache.enabled", 0, true],
    ["cache.maxEntries", -1, 0],
    ["cache.maxEntries", 2e5, 100000],
    ["cache.maxEntries", null, 0],
    ["style.preset", "dashed", "dashed"],
    ["style.preset", "neon", "border"],
    ["style.color", "#ABC", "#ABC"],
    ["style.color", "#11223344", "#11223344"],
    ["style.color", "#12", "#4c8bf5"],
    ["style.color", "red", "#4c8bf5"],
    ["style.textColor", "#202124", "#202124"],
    ["style.textColor", "", ""],
    ["style.textColor", null, ""],
    ["style.textColor", "black", ""],
    ["style.opacity", 0, 0.3],
    ["style.opacity", 2, 1],
    ["style.fontScale", 0.1, 0.7],
    ["style.fontScale", 3, 1.5],
    ["mode", "translation-only", "translation-only"],
    ["mode", "side-by-side", "bilingual"],
    ["autoTranslate", "true", false],
    // On for anything but false.
    ["renderMarkdown", undefined, true],
    ["renderMarkdown", 0, true],
    ["renderMarkdown", false, false],
    ["precise.enabled", 1, false],
    ["dictionary.releaseTag", "  dicts-v2 ", "dicts-v2"],
    ["dictionary.releaseTag", "  ", "dicts-v1"],
    ["dictionary.releaseTag", 5, "dicts-v1"],
    ["targetLang", "", "en"],
    ["targetLang", 5, "en"],
    ["targetLang", "xx", "en"],
    ["targetLang", "zh-TW", "zh-TW"],
    ["batch.timeoutSeconds", 1, 5],
    ["batch.timeoutSeconds", 9999, 600],
    ["batch.timeoutSeconds", "x", 60],
    ["sourceLang", "auto", "auto"],
    ["sourceLang", "zh-TW", "zh-TW"],
    ["uiLanguage", "pt-BR", "auto"],
  ])("%s: %j → %j", (path, value, expected) => {
    expect(field(at(path, value), path)).toEqual(expected)
  })

  it("replaces an unknown target language with the default of the interface language, not with Chinese", () => {
    expect(normalizeSettings({ targetLang: "klingon" }, "ja").targetLang).toBe("ja")
    expect(normalizeSettings({ targetLang: "de-CH" }, "fr").targetLang).toBe("fr")
    expect(normalizeSettings({ targetLang: "pt-BR" }, "eo").targetLang).toBe("en")
  })

  it.each([null, undefined, "settings", 42, true])("stored settings %j give the defaults", (stored) => {
    expect(normalizeSettings(stored, "ja")).toEqual(createDefaultSettings("ja"))
  })

  it("keeps the defaults of groups stored as something else than an object", () => {
    const s = normalizeSettings({ batch: "fast", cache: 3, style: null, precise: "on", dictionary: [], prompts: "short" })
    const d = createDefaultSettings()
    expect([s.batch, s.cache, s.style, s.precise, s.dictionary, s.prompts]).toEqual([d.batch, d.cache, d.style, d.precise, d.dictionary, d.prompts])
  })

  it("takes the prompts that are strings and keeps the defaults for the others", () => {
    const s = normalizeSettings({ prompts: { bilingual: "", translationOnly: 5, precise: "P" } })
    expect(s.prompts).toEqual({ bilingual: "", translationOnly: "", precise: "P", summary: "", image: "" })
  })

  it("stores no copy of a built-in prompt, so a new release brings its prompts; prompts of the user stay", () => {
    const stored = { bilingual: `  ${DEFAULT_PROMPTS.bilingual}\n`, translationOnly: DEFAULT_PROMPTS.precise, precise: `${DEFAULT_PROMPTS.precise} Be brief.` }
    // The precise prompt chosen for translation-only display is the user's choice.
    expect(normalizeSettings({ prompts: stored }).prompts).toEqual({ bilingual: "", translationOnly: DEFAULT_PROMPTS.precise, precise: stored.precise, summary: "", image: "" })
    expect(normalizeSettings({ prompts: { ...stored, summary: ` ${DEFAULT_PROMPTS.summary}` } }).prompts.summary).toBe("")
    expect(normalizeSettings({ prompts: { ...stored, summary: "Summarize in {{to}}." } }).prompts.summary).toBe("Summarize in {{to}}.")
  })

  it("cleans each provider configuration", () => {
    const s = normalizeSettings({
      providers: {
        openai: { enabled: "yes", apiKey: 5, baseURL: null, model: ["m"], temperature: "0.5", thinking: "true", mode: "key", region: "" },
        gemini: { enabled: true, apiKey: "k", baseURL: "u", model: "m", temperature: 0, thinking: true, mode: "free", region: "eu" },
        deeplx: null,
        mistral: "sk",
        "removed-service": cfg({ apiKey: "k" }),
        "removed-enabled": { ...cfg(), enabled: true },
      },
    })
    // Anything but true counts as not added; "mode" is kept only as "key" (Microsoft uses it alone).
    expect(s.providers.openai).toEqual({ enabled: false, apiKey: "", baseURL: "", model: "", mode: "key" })
    expect(s.providers.gemini).toEqual({ enabled: true, apiKey: "k", baseURL: "u", model: "m", temperature: 0, thinking: true, region: "eu" })
    expect(s.providers.deeplx).toEqual(emptyProviderConfig())
    expect(s.providers.mistral).toEqual(emptyProviderConfig())
    // Services that no longer exist stay in storage but are never added.
    expect(s.providers["removed-service"].enabled).toBe(false)
    expect(s.providers["removed-enabled"].enabled).toBe(true)
    expect(PROVIDER_PRESETS.some((p) => p.id.startsWith("removed"))).toBe(false)
  })

  it("keeps the prices and the monthly limits of a service that are numbers above 0; a price may be 0", () => {
    const provider = (stored: object) => normalizeSettings({ providers: { openai: { ...cfg(), ...stored } } }).providers.openai
    const kept = { prices: { "gpt-6-luna": { input: 0.4, output: 2 }, free: { input: 0, output: 0 } }, monthlyAmount: 5e6, monthlyCost: 2.5 }
    expect(provider(kept)).toEqual({ ...emptyProviderConfig(), ...kept })
    expect(provider({ prices: { a: null, b: { input: "2", output: -1 }, c: { input: Infinity, output: 3 } }, monthlyAmount: 0, monthlyCost: "5" })).toEqual({
      ...emptyProviderConfig(),
      prices: { a: { input: 0, output: 0 }, b: { input: 0, output: 0 }, c: { input: 0, output: 3 } },
    })
    expect(provider({ prices: "2", monthlyAmount: null, monthlyCost: -1 })).toEqual(emptyProviderConfig())
  })

  it("adds the services of the tiers even when their configuration is missing", () => {
    const s = normalizeSettings({ tiers: { dictionary: null, machine: "deeplx", ai: "custom" }, providers: { custom: null } })
    expect(s.providers.deeplx.enabled).toBe(true)
    expect(s.providers.custom).toEqual({ ...emptyProviderConfig(), enabled: true })
    expect(enabledTiers(s.tiers)).toEqual(["machine", "ai"])
  })
})

describe("resolved provider configuration", () => {
  it("trims the fields, drops trailing slashes and falls back to the preset", () => {
    expect(resolveProviderConfig("openai", { apiKey: " sk ", baseURL: " https://proxy.example.com/v1// ", model: " " })).toEqual({
      id: "openai",
      apiKey: "sk",
      baseURL: "https://proxy.example.com/v1",
      model: "gpt-6-luna",
      temperature: 0.3,
      thinking: false,
      mode: "free",
      region: "",
      appId: "",
      edition: "standard",
      deepl: DEFAULT_DEEPL,
    })
  })

  it("sends no temperature for null, the preset temperature for a missing one, and keeps 0", () => {
    const base = cfg()
    expect(resolveProviderConfig("deepseek", base).temperature).toBe(1.3)
    expect(resolveProviderConfig("deepseek", { ...base, temperature: null }).temperature).toBeNull()
    expect(resolveProviderConfig("deepseek", { ...base, temperature: 0 }).temperature).toBe(0)
  })

  it("uses key mode for Microsoft Translator only", () => {
    expect(resolveProviderConfig("microsoft-free", { ...cfg(), mode: "key", region: " eastus " })).toMatchObject({ mode: "key", region: "eastus" })
    expect(resolveProviderConfig("openai", { ...cfg(), mode: "key" }).mode).toBe("free")
  })

  it("uses the preset for a service without configuration and refuses an unknown service", () => {
    const s = createDefaultSettings()
    delete s.providers.gemini
    expect(resolveProvider(s, "gemini")).toMatchObject({ apiKey: "", model: getPreset("gemini")!.defaultModel })
    expect(() => resolveProvider(s, "nope")).toThrow(LocalizedError)
    expect(() => resolveProvider(s, "nope")).toThrow("nope")
  })
})
