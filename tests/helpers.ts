/** Test doubles shared by the test files. */
import { createHash } from "node:crypto"
import { vi } from "vitest"
import { type CacheEntry, type CacheStore, type KeyValueStorage, PersistentCache } from "../src/background/cache"
import { Outbound, type OutboundDeps } from "../src/background/outbound"
import { type ServiceDeps, TranslationService } from "../src/background/service"
import { UsageRecord } from "../src/background/usage"
import type { TranslateRequest, TranslateResponse } from "../src/shared/messages"
import { getPreset, PROVIDER_PRESETS, tierOf } from "../src/shared/providers"
import { consentEntry, isOnlineService, type Settings } from "../src/shared/settings"

/**
 * Fake setTimeout, setInterval and performance.now() (and Date with `now`).
 * setImmediate stays real: fake-indexeddb runs its requests on it, and
 * nextTask() waits for it.
 */
export function useFakeTimers(now?: Date): void {
  const timers = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] as const
  vi.useFakeTimers(now ? { toFake: [...timers, "Date"], now } : { toFake: [...timers] })
}

/**
 * vi.waitFor() with 10 s instead of 1 s: on a busy machine IndexedDB, gunzip and the modules of a page take longer
 * than a second. A check that passes returns at once, so a passing test waits no longer.
 */
export const until = <T>(check: () => T | Promise<T>, timeout = 10_000) => vi.waitFor(check, { timeout })

/** One turn of the event loop: every promise chain that waits for no timer has run. Works with fake timers too. */
export const nextTask = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Hex SHA-256, as in dict-index.json and the Bergamot model records. */
export const sha256Hex = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")

/** A vi.fn() or any other stand-in used as fetch. */
export const asFetch = (f: unknown) => f as typeof fetch

/** JSON response; a string body is sent as it is. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

/** The texts a request to Google asks to translate: the q parameters of its body. */
export const googleQueries = (init?: RequestInit) => new URLSearchParams(String(init?.body)).getAll("q")

/** The answer of translate.googleapis.com to a request: wrap(text) for every text, each read as `detected`. */
export const googleAnswer = (init: RequestInit | undefined, wrap: (text: string, index: number) => string, detected = "en") =>
  jsonResponse(googleQueries(init).map((q, i) => [wrap(q, i), detected]))

/** Chat Completions answer (OpenAI and compatible APIs). */
export const chatCompletion = (content: string, finishReason = "stop") =>
  jsonResponse({
    id: "c1",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  })

/** Anthropic Messages answer. */
export const anthropicMessage = (text: string) =>
  jsonResponse({ id: "msg_1", type: "message", role: "assistant", model: "m", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } })

/** storage.local stand-in; `data` shows what was written. */
export function memoryStorage(): KeyValueStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return {
    data,
    get: async (k) => data.get(k),
    set: async (k, v) => void data.set(k, structuredClone(v)),
    remove: async (k) => void data.delete(k),
  }
}

/** The entries of a translation cache in memory, readable in `data`. */
export function memoryCacheStore(): CacheStore & { data: Map<string, CacheEntry> } {
  const data = new Map<string, CacheEntry>()
  return {
    data,
    get: async (key) => data.get(key)?.v,
    write: async (put, deleted) => {
      for (const [key, entry] of put) data.set(key, entry)
      for (const key of deleted) data.delete(key)
    },
    addMissing: async (list) => {
      for (const [key, entry] of list) if (!data.has(key)) data.set(key, entry)
    },
    count: async () => data.size,
    trim: async (keep) => {
      const oldest = [...data].sort(([, a], [, b]) => a.used - b.used)
      for (const [key] of oldest.slice(0, Math.max(0, data.size - keep))) data.delete(key)
    },
    clear: async () => data.clear(),
  }
}

/** Dictionary stand-in that answers D(<text>), once `gate` resolves. */
export function fakeDictionary(gate?: Promise<void>) {
  return {
    translate: vi.fn(async (texts: string[], _source: string, _target: string) => {
      await gate
      return texts.map((t): PromiseSettledResult<string> => ({ status: "fulfilled", value: `D(${t})` }))
    }),
    signature: vi.fn(async () => "packs"),
  }
}

const serviceSettings = new WeakMap<TranslationService, Settings>()

/** The entries of onlineConsent or imageConsent that allow `ids` at the hosts they send to under `settings`. */
export function allowed(settings: Settings, ...ids: string[]): string[] {
  return ids.map((id) => consentEntry(settings, id))
}

/** Every online service, allowed to receive message text: what a user has after answering the consent panel once per service. */
export const ALL_CONSENT = PROVIDER_PRESETS.map((p) => p.id).filter(isOnlineService)

/** The way out for the requests under the settings: retries without waiting, a record of the usage in memory. */
export const testOutbound = (getSettings: () => Settings, deps: Partial<OutboundDeps> = {}) => new Outbound({ getSettings, usage: new UsageRecord(memoryStorage()), sleep: async () => {}, ...deps })

/**
 * Translation service over `settings`: 5 ms batch window, in-memory cache, retries without waiting. Every online service
 * is allowed to receive message text unless `consent` is false (the tests of the consent itself). `way` replaces parts
 * of its way out.
 */
export function createService(settings: Settings, deps: Partial<ServiceDeps> = {}, { consent = true, ...way }: { consent?: boolean } & Partial<OutboundDeps> = {}) {
  settings.batch.batchDelayMs = 5
  const cache = deps.cache ?? new PersistentCache(memoryStorage(), 100, 10, memoryCacheStore())
  // The consent follows the endpoints a test sets, until the test sets a list of its own.
  let granted = consent ? allowed(settings, ...ALL_CONSENT) : settings.onlineConsent
  settings.onlineConsent = granted
  const getSettings = () => {
    if (consent && settings.onlineConsent === granted) settings.onlineConsent = granted = allowed(settings, ...ALL_CONSENT)
    return settings
  }
  const outbound = testOutbound(getSettings, { i18n: deps.i18n, ...way })
  const service = new TranslationService({ getSettings, outbound, ...deps, cache })
  serviceSettings.set(service, settings)
  return { settings, service, cache }
}

/** One paragraph for one service: `providerId` becomes the service of its tier. */
export interface OneRequest extends Partial<Omit<TranslateRequest, "tiers">> {
  text: string
  providerId: string
}

/**
 * Translate one paragraph the way the page does (translateForPage), asking
 * only the tier of `providerId`. Resolves with the translation, rejects with
 * the error text the page would show.
 */
export async function translateOne(service: TranslationService, { providerId, ...req }: OneRequest): Promise<string> {
  const settings = serviceSettings.get(service)!
  const tier = tierOf(getPreset(providerId)!)
  settings.tiers[tier] = providerId
  let result: TranslateResponse | undefined
  await service.translateForPage({ sourceLang: "auto", targetLang: "zh-CN", ...req, tiers: [tier] }, (_tier, r) => (result = r))
  if (!result?.ok) throw new Error(result?.error)
  return result.text
}

/** The text of an element as it shows: without the hidden originals of translation-only units (render.ts). */
export const shownText = (el: Node): string => Array.from(el.childNodes, (node) => ((node as Element).classList?.contains("tt-original") ? "" : node.nodeType === 1 ? shownText(node) : (node.textContent ?? ""))).join("")
