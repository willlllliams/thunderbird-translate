/** What the user left open in a message (background/left-open.ts): the notes in the cache, found by the Message-ID. */
import { IDBFactory } from "fake-indexeddb"
import { describe, expect, it, vi } from "vitest"
import { idbCacheStore, PersistentCache } from "../src/background/cache"
import { leftOpen } from "../src/background/left-open"
import { memoryStorage, nextTask, until } from "./helpers"

const shown = (headerMessageId: string, id = 1) => vi.fn(async (_tabId: number) => ({ id, headerMessageId }))
const NOTHING = { translation: false, summary: false }

/** A cache over `idb`, as after a start of Thunderbird. */
const openCache = (idb = new IDBFactory()) => new PersistentCache(memoryStorage(), 100, 10, idbCacheStore(() => idb))

describe("what is left open in a message", () => {
  it("is noted part by part and forgotten once closed", async () => {
    const cache = openCache()
    const notes = leftOpen(4, { cache, displayed: shown("a@example.com") })
    expect(await notes.read()).toEqual(NOTHING)
    notes.note("translation", true)
    await until(async () => expect(await notes.read()).toEqual({ translation: true, summary: false }))
    notes.note("summary", true)
    await until(async () => expect(await notes.read()).toEqual({ translation: true, summary: true }))
    notes.note("translation", false)
    await until(async () => expect(await notes.read()).toEqual({ translation: false, summary: true }))
  })

  it("belongs to the message, in any tab and after a restart, when it has another id; its Message-ID is not stored", async () => {
    const idb = new IDBFactory()
    const cache = openCache(idb)
    const set = vi.spyOn(cache, "set")
    leftOpen(4, { cache, displayed: shown("a@example.com") }).note("translation", true)
    await until(() => expect(set).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(set.mock.calls)).not.toContain("a@example.com")
    // Writes the entries.
    await cache.size()
    const again = openCache(idb)
    expect(await leftOpen(9, { cache: again, displayed: shown("a@example.com", 77) }).read()).toEqual({ translation: true, summary: false })
    expect(await leftOpen(4, { cache: again, displayed: shown("b@example.com") }).read()).toEqual(NOTHING)
  })

  it("asks for the message once", async () => {
    const displayed = shown("a@example.com")
    const notes = leftOpen(4, { cache: openCache(), displayed })
    notes.note("translation", true)
    notes.note("summary", true)
    await notes.read()
    expect(displayed.mock.calls).toEqual([[4]])
  })

  it("is not noted for a message without a Message-ID, or when no message is displayed", async () => {
    const cache = openCache()
    const set = vi.spyOn(cache, "set")
    for (const displayed of [shown(""), async () => null, async () => Promise.reject(new Error("Invalid tab ID"))]) {
      const notes = leftOpen(4, { cache, displayed })
      notes.note("translation", true)
      expect(await notes.read()).toEqual(NOTHING)
    }
    expect(set).not.toHaveBeenCalled()
  })

  it("goes with the cache: cleared with it, and not noted while it is off", async () => {
    const cache = openCache()
    const notes = leftOpen(4, { cache, displayed: shown("a@example.com") })
    notes.note("translation", true)
    await until(async () => expect((await notes.read()).translation).toBe(true))
    await cache.clear()
    expect(await notes.read()).toEqual(NOTHING)
    cache.configure(false, 100)
    notes.note("translation", true)
    await nextTask()
    cache.configure(true, 100)
    expect(await notes.read()).toEqual(NOTHING)
  })
})
