/**
 * The requests of the content scripts, the popup and the extension pages
 * (BackgroundApi in shared/messages.ts): one handler per request type, and
 * the dispatch of runtime.onMessage, which answers once the settings are
 * read.
 */

import { describeError } from "../shared/errors"
import { ext, isExtensionPage } from "../shared/ext"
import { openOptionsAt } from "../shared/options-tab"
import { getI18n } from "../shared/i18n"
import { type BackgroundHandlers, type LocaleMessages, type OfflineItem, type OfflineStatus, type PageNotice, type RequestType } from "../shared/messages"
import type { TierSettings } from "../shared/settings"
import { updateSettings } from "../shared/settings-store"
import type { OfflineManager } from "../offline/manager"
import type { OfflineService } from "../shared/offline-needs"
import type { PersistentCache } from "./cache"
import type { ImageService } from "./images"
import { offlineHandlers } from "./offline-admin"
import type { TranslationService } from "./service"
import type { TabRegistry } from "./tabs"
import type { UsageRecord } from "./usage"

export interface RouterDeps {
  tabs: Pick<TabRegistry, "postToTab" | "stateOf" | "broadcast" | "answerConsent">
  service: Pick<TranslationService, "testProvider" | "listModels" | "clearMemory">
  /** The test image of the settings page. */
  images: Pick<ImageService, "test">
  /** The interface messages of a language for a content script. */
  localeMessages: (setting: unknown) => Promise<LocaleMessages>
  /** The manager of an offline service. */
  offlineManager: (service: OfflineService) => OfflineManager<OfflineItem>
  /** What the offline services among `tiers` lack for the languages. */
  offlineStatus: (sourceLang: string, targetLang: string, tiers: TierSettings) => Promise<OfflineStatus>
  cache: Pick<PersistentCache, "clear" | "size">
  usage: Pick<UsageRecord, "reset">
}

/** The answer to a button of the settings page that asks a service: what `ask` resolves with, or why it failed. */
async function answer<T extends object>(ask: () => Promise<T>): Promise<({ ok: true } & T) | { ok: false; error: string }> {
  try {
    return { ok: true, ...(await ask()) }
  } catch (error) {
    return { ok: false, error: describeError(error, getI18n()) }
  }
}

export function createHandlers({ tabs, service, images, localeMessages, offlineManager, offlineStatus, cache, usage }: RouterDeps): BackgroundHandlers {
  /** A notice to the extension pages; without an open page it goes nowhere. */
  const toPages = (notice: PageNotice) => void ext.runtime.sendMessage(notice).catch(() => {})
  return {
    toggleTab: (req) => tabs.postToTab(req.tabId, { type: "toggle" }),
    retranslateTab: (req) => tabs.postToTab(req.tabId, { type: "retranslate" }),
    refineTab: (req) => tabs.postToTab(req.tabId, { type: "refine" }),
    summarizeTab: (req) => tabs.postToTab(req.tabId, { type: "summarize" }),
    getTabState: (req) => tabs.stateOf(req.tabId),
    testProvider: (req) => answer(async () => ({ text: await service.testProvider(req.providerId, req.config, req.targetLang) })),
    testVision: (req) => answer(async () => ({ text: await images.test(req.providerId, req.config, req.model) })),
    listModels: (req) => answer(async () => ({ models: await service.listModels(req.providerId, req.config) })),
    getLocaleMessages: (req) => localeMessages(req.uiLanguage),
    offlineStatus: (req) => offlineStatus(req.sourceLang, req.targetLang, req.tiers),
    openOptions: (req) => openOptionsAt(req.place),
    // Nothing goes back: the settings hold API keys, and the request comes from a content script.
    muteOfflinePairs: async (req) =>
      void (await updateSettings((s) => {
        const muted = new Set(s.offlineMutedPairs)
        for (const pair of req.pairs) {
          if (req.muted) muted.add(pair)
          else muted.delete(pair)
        }
        s.offlineMutedPairs = [...muted]
      })),
    // The popup answers a consent panel of the message: only a page of the extension, which the message cannot style or cover. It names the question it shows.
    answerConsent: async (req) => void (await tabs.answerConsent(req.tabId, req.kind === "image" ? "image" : "text", req.id, req.allowed === true)),
    // Dictionary packs or offline models changed: content scripts forget their results, pages show the new state.
    ...offlineHandlers({ manager: offlineManager, contentScripts: () => tabs.broadcast({ type: "offlineDataChanged" }), pages: toPages }),
    // The summaries and analyses the service keeps in memory go with the stored ones.
    clearCache: async () => {
      service.clearMemory()
      await cache.clear()
    },
    cacheStats: async () => ({ size: await cache.size() }),
    resetUsage: () => usage.reset(),
  }
}

/**
 * The requests the content script sends (src/content/). A content script
 * runs inside a displayed message, next to its content, so it gets nothing
 * else: no settings, keys, cache or offline data.
 */
export const CONTENT_REQUESTS: ReadonlySet<RequestType> = new Set<RequestType>(["getLocaleMessages", "openOptions", "muteOfflinePairs"])

/**
 * For runtime.onMessage: the answer of the handler of a request, once
 * `ready` settles; undefined (no answer) for anything else, and for a
 * request outside CONTENT_REQUESTS from a sender that is not a page of the
 * extension.
 */
export function createDispatch(handlers: BackgroundHandlers, ready: () => Promise<void>): (message: unknown, sender?: browser.runtime.MessageSender) => Promise<unknown> | undefined {
  return (message, sender) => {
    const type = (message as { type?: unknown } | null | undefined)?.type
    // Only own properties: a request named after a property of Object.prototype ("toString") is unknown too.
    if (typeof type !== "string" || !Object.hasOwn(handlers, type)) return undefined
    if (!CONTENT_REQUESTS.has(type as RequestType) && !isExtensionPage(sender)) return undefined
    const handler = handlers[type as keyof BackgroundHandlers] as (req: unknown) => unknown
    return ready().then(() => handler(message))
  }
}
