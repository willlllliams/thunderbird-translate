import { describe, expect, it } from "vitest"
import { consentKey, consentParts } from "../src/shared/consent"
import { DEFAULT_PROMPTS, PROMPT_KINDS, promptText } from "../src/shared/prompts"
import {
  addedProviders,
  consentNeeds,
  createDefaultSettings,
  hasConsent,
  isOnlineService,
  normalizeSettings,
  promptKindFor,
  removalBlocker,
  resultInputs,
  tiersValid,
  toPublicSettings,
  type Settings,
} from "../src/shared/settings"

describe("added services", () => {
  it("are the two free translators in a fresh installation", () => {
    expect(addedProviders(createDefaultSettings()).map((p) => p.id)).toEqual(["google-free", "microsoft-free"])
  })

  it("follow the choice of the user, except for the services in use", () => {
    const config = { apiKey: "k", baseURL: "", model: "", enabled: false }
    const s = normalizeSettings({ tiers: { dictionary: null, machine: "microsoft-free", ai: "openai" }, providers: { "google-free": config, "microsoft-free": config, openai: config, gemini: config } })
    expect(addedProviders(s).map((p) => p.id)).toEqual(["microsoft-free", "openai"])
  })
})

describe("tiers", () => {
  it("accept only services of their own tier", () => {
    const s = normalizeSettings({ tiers: { dictionary: "google-free", machine: "openai", ai: "deepseek" } })
    expect(s.tiers).toEqual({ dictionary: null, machine: null, ai: "deepseek" })
    expect(normalizeSettings({ tiers: { dictionary: "dictionary", machine: "bergamot", ai: null } }).tiers).toEqual({ dictionary: "dictionary", machine: "bergamot", ai: null })
  })

  it("never end up all empty", () => {
    expect(normalizeSettings({ tiers: { dictionary: null, machine: null, ai: null } }).tiers).toEqual({ dictionary: null, machine: "google-free", ai: null })
    expect(tiersValid({ dictionary: null, machine: null, ai: null })).toBe(false)
    expect(tiersValid({ dictionary: "dictionary", machine: null, ai: null })).toBe(true)
  })

  it("block the removal of their services", () => {
    const s = createDefaultSettings()
    s.tiers = { dictionary: "dictionary", machine: "google-free", ai: "openai" }
    expect(removalBlocker(s, "dictionary")).toBe("dictionary")
    expect(removalBlocker(s, "google-free")).toBe("machine")
    expect(removalBlocker(s, "openai")).toBe("ai")
    expect(removalBlocker(s, "microsoft-free")).toBeNull()
  })

  it("are always added", () => {
    const s = normalizeSettings({ tiers: { dictionary: "dictionary", machine: "bergamot", ai: null }, providers: { dictionary: { apiKey: "", baseURL: "", model: "", enabled: false } } })
    expect(addedProviders(s).map((p) => p.id)).toEqual(["dictionary", "bergamot", "google-free", "microsoft-free"])
  })
})

describe("source language", () => {
  it("defaults to automatic detection and accepts only known languages", () => {
    expect(createDefaultSettings().sourceLang).toBe("auto")
    expect(normalizeSettings({ sourceLang: "de" }).sourceLang).toBe("de")
    expect(normalizeSettings({ sourceLang: "xx" }).sourceLang).toBe("auto")
  })
})

describe("prompts", () => {
  it("default to the three built-in prompts, stored as empty texts", () => {
    const s = createDefaultSettings()
    expect(s.prompts).toEqual({ bilingual: "", translationOnly: "", precise: "", summary: "", image: "" })
    expect(PROMPT_KINDS.map((kind) => promptText(s.prompts, kind))).toEqual(PROMPT_KINDS.map((kind) => DEFAULT_PROMPTS[kind]))
  })

  it("fall back to the default when a prompt is emptied", () => {
    expect(promptText({ ...DEFAULT_PROMPTS, precise: "  " }, "precise")).toBe(DEFAULT_PROMPTS.precise)
  })

  it("follow the display mode, and precise mode overrides it", () => {
    const s = createDefaultSettings()
    expect(promptKindFor(s)).toBe("bilingual")
    s.mode = "translation-only"
    expect(promptKindFor(s)).toBe("translationOnly")
    s.precise.enabled = true
    expect(promptKindFor(s)).toBe("precise")
  })
})

describe("public settings", () => {
  it("tell the content script about precise mode only with an AI tier", () => {
    const s = createDefaultSettings()
    s.precise.enabled = true
    expect(toPublicSettings(s).precise).toBe(false)
    s.tiers.ai = "openai"
    expect(toPublicSettings(s).precise).toBe(true)
  })

  it("let the AI tier wait for the user only beside a lower tier", () => {
    const s = { ...createDefaultSettings(), aiOnDemand: true }
    const waits = (tiers: Settings["tiers"]) => toPublicSettings({ ...s, tiers }).aiOnDemand
    expect(waits({ dictionary: null, machine: "google-free", ai: "openai" })).toBe(true)
    expect(waits({ dictionary: null, machine: null, ai: "openai" })).toBe(false)
    expect(waits({ dictionary: "dictionary", machine: "google-free", ai: null })).toBe(false)
  })

  it("change the AI signature with the display mode and the prompt, the other signatures not", () => {
    const s = createDefaultSettings()
    s.tiers = { dictionary: "dictionary", machine: "google-free", ai: "openai" }
    const a = toPublicSettings(s)
    expect(a.tiers).toEqual(["dictionary", "machine", "ai"])
    s.mode = "translation-only"
    const b = toPublicSettings(s)
    expect(b.signatures.ai).not.toBe(a.signatures.ai)
    expect(b.signatures.machine).toBe(a.signatures.machine)
    expect(b.signatures.dictionary).toBe(a.signatures.dictionary)
    s.prompts.translationOnly = "Other {{to}}"
    expect(toPublicSettings(s).signatures.ai).not.toBe(b.signatures.ai)
  })

  it("carry the Markdown switch, which changes no signature and no input of a result", () => {
    const s = createDefaultSettings()
    s.tiers = { dictionary: "dictionary", machine: "google-free", ai: "openai" }
    const on = toPublicSettings(s)
    expect(on.renderMarkdown).toBe(true)
    const parts = resultInputs(s, "openai").parts
    s.renderMarkdown = false
    const off = toPublicSettings(s)
    expect(off.renderMarkdown).toBe(false)
    expect(off.signatures).toEqual(on.signatures)
    expect(resultInputs(s, "openai").parts).toEqual(parts)
  })

  it("hold no key, token or endpoint that may carry one, in any field; only the host of a service awaiting consent", () => {
    const s = createDefaultSettings()
    s.tiers = { dictionary: null, machine: "deeplx", ai: "openai" }
    s.providers.deeplx = { enabled: true, apiKey: "dlx-token-7f3a", baseURL: "https://api.deeplx.org/u7Rk29xQpL4mZ8vT1nW5/translate?token=dlx-query-9c1e", model: "" }
    s.providers.openai = { enabled: true, apiKey: "sk-live-4b8d", baseURL: "https://proxy.example/v1?key=sk-query-2e6f", model: "gpt-x" }
    const secrets = ["dlx-token-7f3a", "u7Rk29xQpL4mZ8vT1nW5", "dlx-query-9c1e", "sk-live-4b8d", "sk-query-2e6f"]
    const hosts = ["api.deeplx.org", "proxy.example"]
    const leaves = (v: unknown): string[] => (v && typeof v === "object" ? Object.values(v).flatMap(leaves) : [String(v)])
    const pub = toPublicSettings(s)
    for (const value of [...leaves(pub), ...Object.keys(pub.signatures)]) for (const secret of secrets) expect(value).not.toContain(secret)
    // The consent panel names the host a service sends to, nothing else of its endpoint.
    expect(pub.consent).toEqual([
      { id: "deeplx", host: "api.deeplx.org" },
      { id: "openai", host: "proxy.example" },
    ])
    // So does the consent the summary of the AI tier still needs.
    expect(pub.summary).toEqual({ available: true, inlineButton: false, auto: "off", collapsed: false, consent: { id: "openai", host: "proxy.example" } })
    // And the consent the images still need: the AI tier reads them.
    expect(pub.image.consent).toEqual({ id: "openai", host: "proxy.example" })
    const { consent, summary, image, ...rest } = pub
    for (const value of [...leaves(rest), ...leaves({ ...summary, consent: null }), ...leaves({ ...image, consent: null }), ...Object.keys(pub.signatures)]) for (const host of hosts) expect(value).not.toContain(host)
    s.onlineConsent = ["deeplx@api.deeplx.org", "openai@proxy.example"]
    expect(toPublicSettings(s).consent).toEqual([])
    expect(toPublicSettings(s).summary.consent).toBeNull()
    // Another endpoint still changes the signature, so the page asks the tier again.
    s.providers.deeplx.baseURL = "https://other.example/translate"
    expect(toPublicSettings(s).signatures.machine).not.toBe(pub.signatures.machine)
    s.providers.openai.temperature = 0.2
    expect(toPublicSettings(s).signatures.ai).not.toBe(pub.signatures.ai)
  })

  it("list only the tiers in use, without keys", () => {
    const s = createDefaultSettings()
    s.providers["google-free"].apiKey = "SECRET"
    const pub = toPublicSettings(s)
    expect(pub.tiers).toEqual(["machine"])
    expect(Object.keys(pub.signatures)).toEqual(["machine"])
    expect(JSON.stringify(pub)).not.toContain("SECRET")
  })
})

describe("muted notices about missing offline data", () => {
  it("keeps service and language pair entries once each, and hands them to content scripts", () => {
    const s = normalizeSettings({ offlineMutedPairs: ["dictionary:ja>zh-Hans", "bergamot:de>en", "dictionary:ja>zh-Hans", "google:de>en", "ja>zh-Hans", 3, null] })
    expect(s.offlineMutedPairs).toEqual(["dictionary:ja>zh-Hans", "bergamot:de>en"])
    expect(normalizeSettings({ offlineMutedPairs: "dictionary:ja>zh-Hans" }).offlineMutedPairs).toEqual([])
    expect(createDefaultSettings().offlineMutedPairs).toEqual([])
    expect(toPublicSettings(s).offlineMutedPairs).toEqual(["dictionary:ja>zh-Hans", "bergamot:de>en"])
  })
})

describe("consent to online services", () => {
  it("keeps online services once each with their hosts, and asks for the online tiers in use only", () => {
    expect(normalizeSettings({ onlineConsent: ["openai", "openai@api.openai.com", "openai@api.openai.com", "dictionary@", "bergamot@", "nope@x", 3] }).onlineConsent).toEqual(["openai@api.openai.com"])
    expect(normalizeSettings({ onlineConsent: "openai" }).onlineConsent).toEqual([])
    expect(createDefaultSettings().onlineConsent).toEqual([])
    const s = createDefaultSettings()
    s.tiers = { dictionary: "dictionary", machine: "bergamot", ai: null }
    expect(consentNeeds(s)).toEqual([])
    s.tiers = { dictionary: "dictionary", machine: "microsoft-free", ai: "ollama" }
    expect(consentNeeds(s)).toEqual([
      { id: "microsoft-free", host: "edge.microsoft.com" },
      { id: "ollama", host: "localhost" },
    ])
    s.onlineConsent = ["microsoft-free@edge.microsoft.com"]
    s.tiers.ai = "custom"
    expect(consentNeeds(s)).toEqual([{ id: "custom", host: "" }])
    expect([isOnlineService("google-free"), isOnlineService("dictionary"), isOnlineService("bergamot"), isOnlineService("nope")]).toEqual([true, false, false, false])
  })

  it("asks again when the endpoint of an allowed service moves to another host", () => {
    const s = normalizeSettings({ tiers: { machine: "google-free", ai: "ollama" }, onlineConsent: ["ollama@localhost"], imageConsent: ["ollama@localhost"] })
    expect(consentNeeds(s)).toEqual([{ id: "google-free", host: "translate.googleapis.com" }])
    expect(hasConsent(s, "onlineConsent", "ollama")).toBe(true)
    s.providers.ollama.baseURL = "https://gateway.example.com/v1"
    expect(consentNeeds(s)).toEqual([
      { id: "google-free", host: "translate.googleapis.com" },
      { id: "ollama", host: "gateway.example.com" },
    ])
    expect([hasConsent(s, "onlineConsent", "ollama"), hasConsent(s, "imageConsent", "ollama")]).toEqual([false, false])
    // Back to the host the user allowed: allowed again.
    s.providers.ollama.baseURL = "http://localhost:11434/v1"
    expect(hasConsent(s, "onlineConsent", "ollama")).toBe(true)
    expect(consentParts("ollama@localhost")).toEqual({ id: "ollama", host: "localhost" })
    // One form of the entry, written and read.
    for (const entry of ["ollama@localhost", "custom@", "openai@api.openai.com"]) expect(consentKey(consentParts(entry))).toBe(entry)
  })
})

describe("numbers", () => {
  it("round the counts and sizes to whole numbers, and keep the fractions of quality, ratio and megabytes", () => {
    const s = normalizeSettings({
      summary: { maxOutputTokens: 850.5 },
      batch: { concurrency: 2.5, maxRetries: "1.4", maxItemsPerBatch: 9.6 },
      cache: { maxEntries: 100.2 },
      image: { maxOutputTokens: 1000.5, concurrency: 1.5, maxPerMessage: 2.5, quality: 0.72, maxAspect: 2.5, maxMessageMB: 1.5 },
    })
    expect([s.summary.maxOutputTokens, s.batch.concurrency, s.batch.maxRetries, s.batch.maxItemsPerBatch, s.cache.maxEntries]).toEqual([851, 3, 1, 10, 100])
    expect([s.image.maxOutputTokens, s.image.concurrency, s.image.maxPerMessage]).toEqual([1001, 2, 3])
    expect([s.image.quality, s.image.maxAspect, s.image.maxMessageMB]).toEqual([0.72, 2.5, 1.5])
  })
})
