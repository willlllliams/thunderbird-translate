/**
 * The way out of the background script: every request to a service goes through send(), which runs it in the queue of
 * its service, one for text and one for images, with the concurrency and the retries of the settings. As an attempt
 * leaves the queue, the caller checks once more whether it may go (the consent, a page that waits for the answer), and
 * the monthly limits of the service are checked: both may have changed while it waited. What an answered request used
 * is counted (usage.ts). A request on its way when a limit is reached still ends, and is counted.
 */

import { LocalizedError } from "../shared/errors"
import { ENGLISH, type I18n } from "../shared/i18n"
import { getPreset, providerDisplayName } from "../shared/providers"
import { isOnlineService, type ResolvedProvider, resolveProvider, type Settings } from "../shared/settings"
import { monthlyLimit } from "../shared/usage"
import { RequestQueue } from "./queue/request-queue"
import { BAIDU_LIMITS } from "./translators/baidu"
import { BatchParseError } from "./translators/common"
import type { UsageRecord } from "./usage"

/** Told what an answer used: the input and output tokens of an AI service. */
export type OnUsage = (input: number, output: number) => void

export interface OutboundDeps {
  getSettings: () => Settings
  usage: Pick<UsageRecord, "ready" | "current" | "add" | "now">
  /** Language of the service names in error messages; English when absent. */
  i18n?: () => I18n
  sleep?: (ms: number) => Promise<void>
}

export interface SendOptions {
  /** Throws when the request may not go out, or not any more. */
  check?: () => void
  /** A connection test or the built-in sample of an extension page: counted, and not stopped by a monthly limit. */
  sample?: boolean
  /** Machine translation: the texts of the request, whose characters are counted with its answer. An AI service reports its tokens itself. */
  texts?: readonly string[]
}

export class Outbound {
  private readonly queues = new Map<string, RequestQueue>()

  constructor(private readonly deps: OutboundDeps) {}

  private queue(channel: "text" | "image", id: string): RequestQueue {
    const key = `${channel}:${id}`
    let queue = this.queues.get(key)
    if (!queue) {
      const settings = this.deps.getSettings
      const kind = getPreset(id)?.kind
      queue = new RequestQueue({
        concurrency: () => (channel === "image" ? settings().image : settings().batch).concurrency,
        maxRetries: () => settings().batch.maxRetries,
        // A model that was too slow once is too slow again, and every attempt is charged.
        timeoutRetries: kind === "llm" ? 0 : 1,
        // The requests per second of the edition of a Baidu account.
        minIntervalMs: () => (kind === "baidu" ? BAIDU_LIMITS[resolveProvider(settings(), id).edition].intervalMs : 0),
        sleep: this.deps.sleep,
      })
      this.queues.set(key, queue)
    }
    return queue
  }

  /** Throws errLimitReached once this month has used up a limit of the service. */
  private assertLimit(id: string): void {
    const { usage, getSettings, i18n } = this.deps
    const use = monthlyLimit(getSettings().providers[id], usage.current, id, usage.now())
    if (use && use.used >= use.limit) throw new LocalizedError("errLimitReached", [providerDisplayName(getPreset(id)!, i18n?.() ?? ENGLISH), use.used, use.limit])
  }

  /** Runs `task`, a request to `provider`, in the queue of its service. */
  send<T>(channel: "text" | "image", provider: ResolvedProvider, task: (onUsage: OnUsage) => Promise<T>, { check, sample = false, texts }: SendOptions = {}): Promise<T> {
    const { usage } = this.deps
    const online = isOnlineService(provider.id)
    const answered = () => {
      // Code points: a character beyond the basic plane is one, as DeepL counts it; Azure counts two.
      if (online && texts) usage.add(provider, texts.reduce((n, text) => n + [...text].length, 0), 0)
    }
    return this.queue(channel, provider.id).run(async () => {
      if (online) await usage.ready()
      check?.()
      if (!sample) this.assertLimit(provider.id)
      try {
        const answer = await task((input, output) => usage.add(provider, input, output))
        answered()
        return answer
      } catch (error) {
        // The answer came and is charged; only its paragraphs do not line up.
        if (error instanceof BatchParseError) answered()
        throw error
      }
    })
  }
}
