/**
 * What the user left open in a message, its translation and its summary, so
 * that both show again by themselves when the message is displayed again
 * (content/client.ts, "restore"). The notes are entries of the cache beside
 * the results they need: they last over a restart, leave with "Clear cache",
 * and none is made while the cache is off. A note is found by the hash of
 * the Message-ID, which stays when Thunderbird restarts or the message
 * moves; a message without one gets none.
 */

import { cacheKey, type PersistentCache } from "./cache"
import type { DisplayedMessage } from "./displayed"

export type MessagePart = "translation" | "summary"

/** The notes of one displayed message. */
export interface LeftOpen {
  read(): Promise<Record<MessagePart, boolean>>
  /** The part is on screen now, or the user closed it. */
  note(part: MessagePart, open: boolean): void
}

/** The notes of the message on screen in `tabId`, read once: a content script stays with the message it started in. */
export function leftOpen(tabId: number, { cache, displayed }: { cache: PersistentCache; displayed: (tabId: number) => Promise<DisplayedMessage | null> }): LeftOpen {
  const messageId = displayed(tabId).then((message) => message?.headerMessageId, () => undefined)
  const key = async (part: MessagePart) => {
    const id = await messageId
    return id ? cacheKey(`open:${part}`, "", "", id) : null
  }
  const read = async (part: MessagePart) => {
    const k = await key(part)
    return k !== null && (await cache.get(k)) !== undefined
  }
  return {
    read: async () => ({ translation: await read("translation"), summary: await read("summary") }),
    note: (part, open) => void key(part).then((k) => (k === null ? undefined : open ? cache.set(k, "1") : cache.delete(k))),
  }
}
