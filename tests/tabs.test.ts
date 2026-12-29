/** The content scripts connected to the background script, by tab (background/tabs.ts): ports, tab states, badges, messages. */
import { describe, expect, it, vi } from "vitest"
import { createMailContext } from "../src/shared/mail-context"
import { IDLE_TAB_STATE, type TranslateRequest, type TranslateResponse } from "../src/shared/messages"
import type { Tier } from "../src/shared/providers"
import { createDefaultSettings, toPublicSettings } from "../src/shared/settings"
import type { SummaryResponse } from "../src/shared/summary"
import { stubBrowser } from "./fixtures/browser"
import { localeText } from "./fixtures/locales"
import { connectPort, tabRegistry } from "./fixtures/tabs"
import { nextTask, until } from "./helpers"

const request = (text: string): TranslateRequest => ({ text, sourceLang: "auto", targetLang: "zh-CN", tiers: ["machine"] })
const settings = toPublicSettings(createDefaultSettings())

/** A registry over a fake API; `translate` answers G(<text>) from the machine tier unless replaced. */
function registry({
  ready = Promise.resolve(),
  translate,
}: { ready?: Promise<void>; translate?: (req: TranslateRequest, onTier: (tier: Tier, result: TranslateResponse) => void) => Promise<void> } = {}) {
  const { api } = stubBrowser()
  const setContext = vi.fn()
  const translateFn = vi.fn(translate ?? (async (req: TranslateRequest, onTier: (tier: Tier, result: TranslateResponse) => void) => onTier("machine", { ok: true, text: `G(${req.text})` })))
  const summarize = vi.fn(async (text: string, tabId: number, fresh: boolean): Promise<SummaryResponse> => ({ ok: true, service: "AI", summary: null, raw: `${text}|${tabId}|${fresh}` }))
  const tabs = tabRegistry({ ready: () => ready, publicSettings: () => settings, setContext, translate: translateFn, summarize })
  /** A content script of `tabId` connects; with `url`, a page of that address. */
  const connect = (tabId: number | undefined, name?: string, url?: string) => connectPort(tabs, tabId, name, url)
  return { tabs, connect, setContext, translate: translateFn, summarize, badge: api.messageDisplayAction }
}

describe("content script ports", () => {
  it("sends the settings to a new content script and clears its badge", async () => {
    const { tabs, connect, badge } = registry()
    const port = connect(4)
    await until(() => expect(port.posted).toEqual([{ type: "settings", settings }]))
    expect(badge.setBadgeText).toHaveBeenCalledWith({ tabId: 4, text: "" })
    expect(tabs.stateOf(4)).toEqual({ ...IDLE_TAB_STATE, connected: true })
  })

  it("tells a content script after the settings what the user left open in its message, and notes what changes", async () => {
    const { api } = stubBrowser()
    let parts = { translation: true, summary: false }
    const note = vi.fn()
    const leftOpen = vi.fn((_tabId: number) => ({ read: async () => parts, note }))
    const summarize = vi.fn(async (): Promise<SummaryResponse> => ({ ok: false, error: "" }))
    const tabs = tabRegistry({ leftOpen, summarize })
    const port = connectPort(tabs, 4)
    await until(() => expect(port.posted).toEqual([{ type: "settings", settings }, { type: "restore", translation: true, summary: false }]))
    expect(leftOpen.mock.calls).toEqual([[4]])
    const state = { active: true, total: 2, done: 0, provisional: 0, failed: 0 }
    // Each change once, not every progress report.
    for (const done of [0, 1, 2]) port.send({ type: "state", state: { ...state, done } })
    port.send({ type: "summaryOpen", open: true })
    port.send({ type: "state", state: { ...state, active: false } })
    port.send({ type: "summaryOpen", open: false })
    expect(note.mock.calls).toEqual([["translation", true], ["summary", true], ["translation", false], ["summary", false]])
    port.send({ type: "summary", id: 1, text: "Body", cachedOnly: true })
    port.send({ type: "summary", id: 2, text: "Body" })
    await until(() => expect(summarize.mock.calls.map((args: unknown[]) => args[4])).toEqual([true, false]))
    // Nothing left open: nothing to tell. A page of the extension shows no message.
    parts = { translation: false, summary: false }
    const other = connectPort(tabs, 5)
    const page = connectPort(tabs, 6, undefined, "moz-extension://test/welcome.html")
    page.send({ type: "state", state })
    page.send({ type: "summaryOpen", open: true })
    await until(() => expect(api.messageDisplayAction.setBadgeText).toHaveBeenCalledWith(expect.objectContaining({ tabId: 6 })))
    await nextTask()
    expect([other.posted.length, page.posted.length, leftOpen.mock.calls.length, note.mock.calls.length]).toEqual([1, 1, 2, 4])
  })

  it("does without the notes when they cannot be read", async () => {
    stubBrowser()
    const port = connectPort(tabRegistry({ leftOpen: () => ({ read: async () => Promise.reject(new Error("database gone")), note: () => {} }) }), 4)
    await until(() => expect(port.posted).toHaveLength(1))
    await nextTask()
    expect(port.posted).toEqual([{ type: "settings", settings }])
  })

  it("sends the settings and translates only once they are read", async () => {
    let settle!: () => void
    const { connect, translate } = registry({ ready: new Promise<void>((resolve) => (settle = resolve)) })
    const port = connect(4)
    port.send({ type: "translate", id: 1, request: request("Hello") })
    await nextTask()
    expect([port.posted, translate.mock.calls]).toEqual([[], []])
    settle()
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    expect(port.posted[0]).toEqual({ type: "settings", settings })
  })

  it("ends a translation that fails or whose settings cannot be read with done, and leaves no rejection unhandled", async () => {
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      const failing = registry({ translate: () => Promise.reject(new Error("service crashed")) })
      const port = failing.connect(4)
      port.send({ type: "translate", id: 1, request: request("Hello") })
      await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 1 }))
      const unread = registry({ ready: Promise.reject(new Error("storage unavailable")) })
      const other = unread.connect(5)
      other.send({ type: "translate", id: 2, request: request("Hello") })
      await until(() => expect(other.posted).toEqual([{ type: "done", id: 2 }]))
      expect(unread.translate).not.toHaveBeenCalled()
      await nextTask()
      await nextTask()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off("unhandledRejection", unhandled)
    }
  })

  it("ignores other ports and ports without a tab", async () => {
    const { tabs, connect } = registry()
    const other = connect(4, "something-else")
    const noTab = connect(undefined)
    await nextTask()
    expect([other.posted, noTab.posted]).toEqual([[], []])
    expect(other.onMessage.listeners).toHaveLength(0)
    expect(tabs.stateOf(4)).toEqual(IDLE_TAB_STATE)
  })

  it("ignores port messages that are not reports of a content script", async () => {
    const { tabs, connect } = registry()
    const port = connect(4)
    await until(() => expect(port.posted).toHaveLength(1))
    for (const message of [undefined, null, "state", {}, { type: "toggle" }, { type: 3 }]) expect(() => port.send(message as never)).not.toThrow()
    await nextTask()
    expect(port.posted).toHaveLength(1)
    expect(tabs.stateOf(4)).toEqual({ ...IDLE_TAB_STATE, connected: true })
  })

  it("keeps the state reported by the tab and shows ON on its badge while active", async () => {
    const { tabs, connect, badge } = registry()
    const port = connect(4)
    const state = { active: true, total: 3, done: 1, provisional: 1, failed: 0 }
    port.send({ type: "state", state })
    expect(tabs.stateOf(4)).toEqual({ connected: true, ...state })
    await until(() => expect(badge.setBadgeText).toHaveBeenLastCalledWith({ tabId: 4, text: localeText("en", "badgeOn") }))
    // One colour for every tab, before the first text: a text that comes first shows in the default red of Thunderbird.
    expect(badge.setBadgeBackgroundColor.mock.calls).toEqual([[{ color: "#4c8bf5" }]])
    expect(badge.setBadgeBackgroundColor.mock.invocationCallOrder[0]).toBeLessThan(badge.setBadgeText.mock.invocationCallOrder[0])
  })

  it("redraws the badge only when the tab is switched on or off, not for every progress report", async () => {
    const { connect, badge } = registry()
    const port = connect(4)
    await until(() => expect(badge.setBadgeText).toHaveBeenCalledTimes(1))
    for (let done = 0; done <= 5; done++) port.send({ type: "state", state: { active: true, total: 5, done, provisional: 0, failed: 0 } })
    port.send({ type: "state", state: { active: false, total: 0, done: 0, provisional: 0, failed: 0 } })
    await until(() => expect(badge.setBadgeText).toHaveBeenCalledTimes(3))
    expect(badge.setBadgeText.mock.calls.map(([d]) => d.text)).toEqual(["", localeText("en", "badgeOn"), ""])
  })

  it("survives a badge of a tab that is already closed", async () => {
    const { connect, badge } = registry()
    badge.setBadgeText.mockRejectedValue(new Error("Invalid tab ID"))
    const port = connect(4)
    port.send({ type: "state", state: { active: true, total: 1, done: 0, provisional: 0, failed: 0 } })
    await until(() => expect(badge.setBadgeText).toHaveBeenCalledTimes(2))
  })

  it("draws the badges of every connected tab again", async () => {
    const { tabs, connect, badge } = registry()
    connect(1)
    connect(2).send({ type: "state", state: { active: true, total: 1, done: 1, provisional: 0, failed: 0 } })
    await until(() => expect(badge.setBadgeText).toHaveBeenCalledTimes(3))
    badge.setBadgeText.mockClear()
    tabs.redrawBadges()
    await until(() => expect(badge.setBadgeText.mock.calls.map(([d]) => [d.tabId, d.text])).toEqual([[1, ""], [2, localeText("en", "badgeOn")]]))
  })

  it("translates a paragraph: one report per tier, then done", async () => {
    const { connect } = registry()
    const port = connect(4)
    port.send({ type: "translate", id: 7, request: request("Hello") })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 7 }))
    expect(port.posted.slice(1)).toEqual([
      { type: "tier", id: 7, tier: "machine", result: { ok: true, text: "G(Hello)" } },
      { type: "done", id: 7 },
    ])
  })

  it("reports done after a failed translation, and survives a port that went away", async () => {
    const { connect, translate } = registry({
      translate: async (req, onTier) => {
        if (req.text === "Hello") onTier("machine", { ok: false, error: "Google Translate: HTTP 400" })
        else onTier("machine", { ok: true, text: "G(World)" })
      },
    })
    const port = connect(4)
    port.send({ type: "translate", id: 1, request: request("Hello") })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "done", id: 1 }))
    expect(port.posted[1]).toMatchObject({ type: "tier", tier: "machine", result: { ok: false, error: expect.stringContaining("HTTP 400") } })
    port.postMessage = () => {
      throw new Error("Attempt to postMessage on disconnected port")
    }
    port.send({ type: "translate", id: 2, request: request("World") })
    await until(() => expect(translate).toHaveBeenCalledTimes(2))
    await nextTask()
  })

  it("registers the message for precise mode with its tab, for a retranslation with a new analysis; the sample of a page without a tab", () => {
    const { connect, setContext } = registry()
    const context = createMailContext(["Hello", "World"], [0, 1])
    connect(4).send({ type: "context", context })
    expect(setContext).toHaveBeenCalledWith(context, false, 4)
    connect(4).send({ type: "context", context, bypassCache: true })
    expect(setContext).toHaveBeenLastCalledWith(context, true, 4)
    connect(6, undefined, "moz-extension://test/welcome.html").send({ type: "context", context })
    expect(setContext).toHaveBeenLastCalledWith(context, false, undefined)
  })

  it("forgets a tab when its last content script disconnects", async () => {
    const { tabs, connect, badge } = registry()
    const [a, b] = [connect(4), connect(4)]
    b.send({ type: "state", state: { active: true, total: 1, done: 1, provisional: 0, failed: 0 } })
    a.disconnect()
    expect(tabs.stateOf(4)).toMatchObject({ connected: true, active: true })
    badge.setBadgeText.mockClear()
    b.disconnect()
    expect(tabs.stateOf(4)).toEqual(IDLE_TAB_STATE)
    expect(badge.setBadgeText).toHaveBeenCalledWith({ tabId: 4, text: "" })
  })
})

describe("messages to the content scripts", () => {
  it("sends a message to the content scripts of one tab, and to every content script", async () => {
    const { tabs, connect } = registry()
    const [a, b, other] = [connect(4), connect(4), connect(5)]
    await until(() => expect(other.posted).toHaveLength(1))
    tabs.postToTab(4, { type: "toggle" })
    // A tab without a content script: nothing to do.
    tabs.postToTab(9, { type: "toggle" })
    for (const port of [a, b]) expect(port.posted.at(-1)).toEqual({ type: "toggle" })
    expect(other.posted.some((m) => m.type === "toggle")).toBe(false)
    tabs.broadcast({ type: "offlineDataChanged" })
    for (const port of [a, b, other]) expect(port.posted.at(-1)).toEqual({ type: "offlineDataChanged" })
  })
})

describe("a content script that goes away", () => {
  it("aborts the signal of the translations it asked for", async () => {
    const { connect, translate } = registry({ translate: () => new Promise(() => {}) })
    const port = connect(4)
    port.send({ type: "translate", id: 1, request: request("Hello") })
    await until(() => expect(translate).toHaveBeenCalledTimes(1))
    const { signal } = (translate.mock.calls[0] as unknown[])[2] as { signal: AbortSignal }
    expect(signal.aborted).toBe(false)
    port.disconnect()
    expect(signal.aborted).toBe(true)
  })
})

describe("other Ports", () => {
  it("are refused: only a content script or a page with its sample message connects", async () => {
    const { tabs, connect, translate } = registry()
    // A Port under another name, from a page of the extension.
    const port = connect(4, "tt-other", "moz-extension://test/other.html")
    port.send({ type: "translate", id: 1, request: request("Budget") })
    await nextTask()
    expect([port.posted, translate.mock.calls, port.onMessage.listeners.length]).toEqual([[], [], 0])
    expect(tabs.stateOf(4)).toEqual(IDLE_TAB_STATE)
  })
})
