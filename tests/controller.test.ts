// @vitest-environment jsdom
/** TranslationController: tier combinations, result handling, settings changes, lifecycle and a whole message from start to stop. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { type ControllerDeps, SETTLE_MS, TranslationController } from "../src/content/controller"
import { ENGLISH } from "../src/shared/i18n"
import type { MailContext } from "../src/shared/mail-context"
import type { TabState, TranslateRequest, TranslateResponse } from "../src/shared/messages"
import type { Tier } from "../src/shared/providers"
import type { PublicSettings } from "../src/shared/settings"
import { answering, HTML_MAIL, manualTranslate, type OnTier, publicSettings, tieredSettings } from "./fixtures/content"
import { shownText, until, useFakeTimers } from "./helpers"

type Reports = Omit<TabState, "connected">[]

/** Body with `html`, a controller on it and the reports it sends. */
async function mount(html: string, settings: PublicSettings | null, deps: Partial<ControllerDeps> & Pick<ControllerDeps, "translate">) {
  document.body.innerHTML = html
  const original = document.body.innerHTML
  const reports: Reports = []
  const c = new TranslationController({ root: () => document.body, report: (s) => reports.push(s), ...deps })
  if (settings) await c.updateSettings(settings)
  return { c, reports, original }
}

/** translate() that answers the tiers in `results` and stays open while another tier has no answer. */
const scripted = (results: Partial<Record<Tier, TranslateResponse>>) =>
  vi.fn((req: TranslateRequest, onTier: OnTier) => {
    for (const tier of req.tiers) if (results[tier]) onTier(tier, results[tier])
    return req.tiers.every((tier) => results[tier]) ? Promise.resolve() : new Promise<void>(() => {})
  })

/** What the first paragraph shows. */
function shown() {
  const block = document.querySelector<HTMLElement>(".tt-translation")
  if (block) {
    const kind = block.classList.contains("tt-provisional") ? "provisional" : block.classList.contains("tt-fallback") ? "fallback" : "done"
    const mark = block.querySelector<HTMLElement>(".tt-status")
    return { kind, text: block.firstChild?.textContent, ...(mark ? { label: mark.textContent, title: mark.title } : {}) }
  }
  const error = document.querySelector<HTMLElement>(".tt-error")
  if (error) return { kind: "error", label: error.textContent, title: error.title }
  return { kind: document.querySelector(".tt-loading") ? "loading" : "nothing" }
}

const ok = (text: string): TranslateResponse => ({ ok: true, text })
const fail = (error: string): TranslateResponse => ({ ok: false, error })
const AI_FAILED = ENGLISH.t("statusTierFailed", [ENGLISH.t("tierAi")])
const MT_FAILED = ENGLISH.t("statusTierFailed", [ENGLISH.t("tierMachine")])
/** Hover text of a fallback label: the reason, then how to retry. */
const retryable = (reason: string) => `${reason}\n${ENGLISH.t("tipRetryTier")}`

beforeEach(() => {
  document.head.innerHTML = ""
  document.body.innerHTML = ""
})

describe("tier combinations", () => {
  it.each<[string, Tier[], Partial<Record<Tier, TranslateResponse>>, ReturnType<typeof shown>, Partial<Reports[number]>]>([
    ["machine alone", ["machine"], { machine: ok("MT") }, { kind: "done", text: "MT" }, { done: 1 }],
    ["machine alone fails", ["machine"], { machine: fail("HTTP 500") }, { kind: "error", label: ENGLISH.t("statusFailed"), title: "HTTP 500" }, { failed: 1, lastError: "HTTP 500" }],
    ["AI alone", ["ai"], { ai: ok("AI") }, { kind: "done", text: "AI" }, { done: 1 }],
    [
      "dictionary + machine, machine fails",
      ["dictionary", "machine"],
      { dictionary: ok("D"), machine: fail("MT down") },
      { kind: "fallback", text: "D", label: MT_FAILED, title: retryable("MT down") },
      { failed: 1, lastError: "MT down" },
    ],
    ["machine + AI, machine fails", ["machine", "ai"], { machine: fail("MT down"), ai: ok("AI") }, { kind: "done", text: "AI" }, { done: 1, failed: 0 }],
    [
      "dictionary + AI, AI still running",
      ["dictionary", "ai"],
      { dictionary: ok("D") },
      { kind: "provisional", text: "D", label: ENGLISH.t("tierDictionary"), title: ENGLISH.t("statusProvisionalHint", [ENGLISH.t("tierAi")]) },
      { provisional: 1 },
    ],
    [
      "three tiers, dictionary and AI fail",
      ["dictionary", "machine", "ai"],
      { dictionary: fail("no pack"), machine: ok("MT"), ai: fail("AI down") },
      { kind: "fallback", text: "MT", label: AI_FAILED, title: retryable("AI down") },
      { failed: 1, lastError: "AI down" },
    ],
    ["three tiers, all still running", ["dictionary", "machine", "ai"], {}, { kind: "loading" }, { done: 0, provisional: 0, failed: 0 }],
  ])("%s", async (_name, tiers, results, expected, counts) => {
    const translate = scripted(results)
    const { c, reports } = await mount("<p>Good morning</p>", tieredSettings(tiers), { translate })
    void c.start()
    await until(() => expect(translate).toHaveBeenCalledTimes(1))
    expect(translate.mock.calls[0][0].tiers).toEqual(tiers)
    expect(shown()).toEqual(expected)
    await until(() => expect(reports.at(-1)).toMatchObject({ active: true, total: 1, ...counts }))
  })

  it("does not report a lower tier's failure as the last error", async () => {
    const { c, reports } = await mount("<p>Good morning</p>", tieredSettings(["machine", "ai"]), { translate: scripted({ machine: fail("MT down") }) })
    void c.start()
    await until(() => expect(shown().kind).toBe("loading"))
    await until(() => expect(reports.at(-1)).not.toHaveProperty("lastError"))
  })

  it("the retry button asks again only the tiers that failed", async () => {
    let results: Partial<Record<Tier, TranslateResponse>> = { dictionary: ok("D"), machine: fail("MT down"), ai: fail("AI down") }
    const translate = vi.fn(async (req: TranslateRequest, onTier: OnTier) => {
      for (const tier of req.tiers) onTier(tier, results[tier]!)
    })
    const { c } = await mount("<p>Good morning</p>", tieredSettings(["dictionary", "machine", "ai"]), { translate })
    await c.start()
    expect(shown()).toMatchObject({ kind: "fallback", text: "D" })
    results = { machine: ok("MT"), ai: ok("AI") }
    const retry = document.querySelector<HTMLElement>(".tt-fallback .tt-error")!
    retry.focus()
    retry.click()
    await until(() => expect(shown()).toEqual({ kind: "done", text: "AI" }))
    expect(translate.mock.calls[1][0].tiers).toEqual(["machine", "ai"])
    // The paragraph keeps the focus of the button that went, and is focusable only while it has it.
    const p = document.querySelector("p")!
    expect(document.activeElement).toBe(p)
    p.blur()
    expect(p.hasAttribute("tabindex")).toBe(false)
  })

  it("a restart asks only the tiers without a remembered result", async () => {
    const translate = scripted({ dictionary: ok("D"), machine: ok("MT"), ai: fail("AI down") })
    const { c } = await mount("<p>Good morning</p>", tieredSettings(["dictionary", "machine", "ai"]), { translate })
    await c.start()
    c.stop()
    await c.start()
    expect(translate.mock.calls.map(([req]) => req.tiers)).toEqual([["dictionary", "machine", "ai"], ["ai"]])
    expect(shown()).toMatchObject({ kind: "fallback", text: "MT" })
  })
})

describe("results", () => {
  it("asks the failed tiers again after a key changed, and keeps the results of the others", async () => {
    let keyFixed = false
    const translate = vi.fn(async (req: TranslateRequest, onTier: OnTier) => {
      for (const tier of req.tiers) onTier(tier, tier === "machine" && !keyFixed ? fail("key rejected") : ok(`${tier}:${req.text}`))
    })
    const { c } = await mount("<p>Good morning</p>", tieredSettings(["dictionary", "machine"]), { translate })
    await c.start()
    expect(document.querySelector("p .tt-error")).not.toBeNull()
    keyFixed = true
    await c.updateSettings(tieredSettings(["dictionary", "machine"], { credentials: 1 }))
    await until(() => expect(translate.mock.calls.map(([req]) => req.tiers)).toEqual([["dictionary", "machine"], ["machine"]]))
    expect(document.querySelector(".tt-translation")!.textContent).toBe("machine:Good morning")
  })

  it("fails a paragraph no tier answered, with a retry that asks again", async () => {
    const translate = vi.fn(async () => {})
    const { c, reports } = await mount("<p>Good morning</p>", tieredSettings(["machine", "ai"]), { translate })
    await c.start()
    const error = document.querySelector<HTMLButtonElement>("p .tt-error")!
    expect(error.textContent).toBe(ENGLISH.t("statusFailed"))
    await until(() => expect(reports.at(-1)).toMatchObject({ total: 1, done: 0, failed: 1 }))
    error.click()
    expect(translate).toHaveBeenCalledTimes(2)
  })

  it.each<[string, Tier[], Partial<Record<Tier, TranslateResponse>>, ReturnType<typeof shown>]>([
    ["an empty final result shows nothing", ["machine"], { machine: ok("  ") }, { kind: "nothing" }],
    ["a final result equal to the original shows nothing", ["machine"], { machine: ok(" Good morning ") }, { kind: "nothing" }],
    ["a provisional result equal to the original keeps the spinner", ["machine", "ai"], { machine: ok("Good morning") }, { kind: "loading" }],
    [
      "an empty fallback shows the failure of the highest tier",
      ["machine", "ai"],
      { machine: ok(""), ai: fail("AI down") },
      { kind: "error", label: ENGLISH.t("statusFailed"), title: "AI down" },
    ],
  ])("%s", async (_name, tiers, results, expected) => {
    const translate = scripted(results)
    const { c } = await mount("<p>Good morning</p>", tieredSettings(tiers), { translate })
    void c.start()
    await until(() => expect(translate).toHaveBeenCalled())
    expect(shown()).toEqual(expected)
  })

  it.each<[string, TranslateResponse | undefined]>([
    ["no answer object", undefined],
    ["a blank reason", fail("   ")],
  ])("gives %s a non-empty reason", async (_name, result) => {
    const translate = vi.fn(async (_req: TranslateRequest, onTier: OnTier) => onTier("machine", result as TranslateResponse))
    const { c } = await mount("<p>Good morning</p>", publicSettings(), { translate })
    await c.start()
    expect(shown()).toMatchObject({ kind: "error", title: expect.stringMatching(/\S/) })
  })

  it("a rejected request fails every tier still waiting, and keeps the answers already received", async () => {
    const translate = vi.fn(async (_req: TranslateRequest, onTier: OnTier) => {
      onTier("machine", ok("MT"))
      throw new Error("Port closed")
    })
    const { c, reports } = await mount("<p>Good morning</p>", tieredSettings(["machine", "ai"]), { translate })
    await c.start()
    expect(shown()).toMatchObject({ kind: "fallback", text: "MT", label: AI_FAILED, title: expect.stringContaining("Port closed") })
    await until(() => expect(reports.at(-1)).toMatchObject({ failed: 1, lastError: expect.stringContaining("Port closed") }))
  })

  it("forgets tiers the background did not answer, and asks them with the next request", async () => {
    // The background answered the highest tier from its cache and did not ask the others.
    const translate = vi.fn(async (_req: TranslateRequest, onTier: OnTier) => onTier("ai", ok("AI")))
    const { c, reports } = await mount("<p>Good morning</p>", tieredSettings(["machine", "ai"]), { translate })
    await c.start()
    await until(() => expect(reports.at(-1)).toMatchObject({ done: 1, provisional: 0, failed: 0 }))
    await c.updateSettings(tieredSettings(["machine", "ai"], { mode: "translation-only" }))
    expect(translate.mock.calls.map(([req]) => req.tiers)).toEqual([
      ["machine", "ai"],
      ["machine", "ai"],
    ])
  })
})

describe("settings changes while active", () => {
  it("re-renders on a style preset change without new requests", async () => {
    const translate = answering((text) => ok(`ZH:${text}`))
    const { c } = await mount("<p>Good morning</p>", publicSettings(), { translate })
    await c.start()
    expect(document.querySelector(".tt-translation")!.classList.contains("tt-style-border")).toBe(true)
    await c.updateSettings(publicSettings({ style: { ...publicSettings().style, preset: "highlight" } }))
    const block = document.querySelector(".tt-translation")!
    expect(block.classList.contains("tt-style-highlight")).toBe(true)
    expect(block.classList.contains("tt-style-border")).toBe(false)
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it("writes the colours, opacity and size into a style element while active and removes it on stop", async () => {
    const { c } = await mount("<p>Good morning</p>", publicSettings(), { translate: answering((text) => ok(`ZH:${text}`)) })
    expect(document.getElementById("tt-style-vars")).toBeNull()
    await c.start()
    expect(document.head.querySelector("#tt-style-vars")!.textContent).toBe(":root{--tt-color:#4c8bf5;--tt-opacity:0.85;--tt-scale:1;}")
    await c.updateSettings(publicSettings({ style: { preset: "border", color: "#ff0000", textColor: "#202124", opacity: 1, fontScale: 1.2 } }))
    expect(document.querySelectorAll("#tt-style-vars")).toHaveLength(1)
    expect(document.getElementById("tt-style-vars")!.textContent).toBe(":root{--tt-color:#ff0000;--tt-text-color:#202124;--tt-opacity:1;--tt-scale:1.2;}")
    c.stop()
    expect(document.getElementById("tt-style-vars")).toBeNull()
  })

  it("restarts on a precise switch: registers the message, asks the AI tier again and takes the others from memory", async () => {
    const translate = answering((text, tier) => ok(`${tier}:${text}`))
    const contexts: MailContext[] = []
    const { c } = await mount("<p>Good morning</p><p>See you later</p>", tieredSettings(["machine", "ai"]), { translate, setContext: (ctx) => contexts.push(ctx) })
    await c.start()
    expect(contexts).toHaveLength(0)
    await c.updateSettings(tieredSettings(["machine", "ai"], { precise: true, signatures: { machine: "google-free", ai: "openai|precise" } }))
    expect(contexts).toHaveLength(1)
    expect(translate.mock.calls.slice(2).map(([req]) => [req.tiers, req.context])).toEqual([
      [["ai"], { id: contexts[0].id, index: 0 }],
      [["ai"], { id: contexts[0].id, index: 1 }],
    ])
    expect(document.querySelectorAll(".tt-translation")).toHaveLength(2)
  })

  it("restores the original DOM before translating again into a new target language", async () => {
    const translate = answering((text) => ok(`T:${text}`))
    const { c, original } = await mount("<div>Loose text<p>Block text</p></div>", publicSettings(), { translate })
    await c.start()
    await c.updateSettings(publicSettings({ targetLang: "ja" }))
    expect(document.querySelectorAll(".tt-translation")).toHaveLength(2)
    expect(document.querySelectorAll(".tt-seg")).toHaveLength(1)
    c.stop()
    expect(document.body.innerHTML).toBe(original)
  })

  it("asks a tier whose prompt or model changed once the settings rest, with the last of them; a new display mode at once", async () => {
    useFakeTimers()
    try {
      const translate = answering((text, tier) => ok(`${tier}:${text}`))
      const { c } = await mount("<p>Good morning</p><p>Good night</p>", tieredSettings(["machine", "ai"]), { translate })
      await c.start()
      expect(translate).toHaveBeenCalledTimes(2)
      for (const prompt of ["a", "ab", "abc"]) {
        await c.updateSettings(tieredSettings(["machine", "ai"], { signatures: { machine: "google-free", ai: `openai|${prompt}` } }))
        await vi.advanceTimersByTimeAsync(300)
      }
      await vi.advanceTimersByTimeAsync(SETTLE_MS - 400)
      expect(translate).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(100)
      expect(translate.mock.calls.slice(2).map(([req]) => [req.text, req.tiers])).toEqual([["Good morning", ["ai"]], ["Good night", ["ai"]]])
      // The display mode switched: the AI tier is asked at once.
      await c.updateSettings(tieredSettings(["machine", "ai"], { mode: "translation-only", signatures: { machine: "google-free", ai: "openai|only" } }))
      expect(translate).toHaveBeenCalledTimes(6)
      // Stopped while the settings change: nothing is asked.
      await c.updateSettings(tieredSettings(["machine", "ai"], { mode: "translation-only", signatures: { machine: "google-free", ai: "openai|other" } }))
      c.stop()
      await vi.advanceTimersByTimeAsync(SETTLE_MS)
      expect(translate).toHaveBeenCalledTimes(6)
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the highest tier's result when only a lower tier's service changed", async () => {
    const translate = answering((text, tier) => ok(`${tier}:${text}`))
    const { c } = await mount("<p>Good morning</p>", tieredSettings(["machine", "ai"]), { translate })
    await c.start()
    await c.updateSettings(tieredSettings(["machine", "ai"], { signatures: { machine: "microsoft-free", ai: "openai|bilingual" } }))
    expect(translate).toHaveBeenCalledTimes(1)
    expect(shown()).toEqual({ kind: "done", text: "ai:Good morning" })
  })

  it("drops a result of the previous service that arrives after the change", async () => {
    const r = manualTranslate()
    const { c } = await mount("<p>Good morning</p>", publicSettings(), { translate: r.translate })
    void c.start()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(1))
    const stale = r.translate.mock.calls[0][1]
    void c.updateSettings(publicSettings({ signatures: { machine: "microsoft-free" } }))
    await until(() => expect(r.translate).toHaveBeenCalledTimes(2))
    stale("machine", ok("OLD"))
    expect(shown().kind).toBe("loading")
    r.answer("Good morning", "machine", ok("NEW"))
    expect(shown()).toEqual({ kind: "done", text: "NEW" })
  })

  it("ignores settings while inactive and applies them on the next start", async () => {
    const translate = answering((text) => ok(`T:${text}`))
    const { c } = await mount("<p>Good morning</p>", publicSettings(), { translate })
    await c.updateSettings(publicSettings({ mode: "translation-only" }))
    expect(translate).not.toHaveBeenCalled()
    await c.start()
    expect(document.querySelector(".tt-translation.tt-only")!.textContent).toBe("T:Good morning")
  })
})

describe("retranslation", () => {
  const TIERS: Tier[] = ["dictionary", "machine", "ai"]

  it("forgets the results, asks every tier again past the cache in the same display mode, with provisional results on the way", async () => {
    const first = answering((text, tier) => ok(`${tier}:${text}`))
    const r = manualTranslate()
    let translate: ControllerDeps["translate"] = first
    const { c, reports } = await mount("<p>Good morning</p><p>See you later</p>", tieredSettings(TIERS, { mode: "translation-only" }), {
      translate: (req, onTier) => translate(req, onTier),
    })
    await c.start()
    expect(first.mock.calls.every(([req]) => req.bypassCache === undefined)).toBe(true)
    translate = r.translate
    const again = c.retranslate()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(2))
    expect(r.translate.mock.calls.map(([req]) => [req.text, req.tiers, req.bypassCache])).toEqual([
      ["Good morning", TIERS, true],
      ["See you later", TIERS, true],
    ])
    expect(shown().kind).toBe("loading")
    expect(c.active).toBe(true)
    r.answer("Good morning", "dictionary", ok("D2"))
    expect(shown()).toMatchObject({ kind: "provisional", text: "D2" })
    r.answer("Good morning", "ai", ok("AI2"))
    expect(shown()).toEqual({ kind: "done", text: "AI2" })
    expect(document.querySelector(".tt-translation.tt-only")).not.toBeNull()
    for (const text of ["Good morning", "See you later"]) {
      for (const tier of TIERS) r.answer(text, tier, ok(`${tier}2:${text}`))
      r.done(text)
    }
    await again
    await until(() => expect(reports.at(-1)).toMatchObject({ active: true, total: 2, done: 2 }))

    // The new results are what the page remembers; a plain restart asks nothing and passes no cache.
    c.stop()
    await c.start()
    expect(r.translate).toHaveBeenCalledTimes(2)
    expect(shown()).toEqual({ kind: "done", text: "ai2:Good morning" })
  })

  it("does nothing while the message is not translated", async () => {
    const translate = answering((text) => ok(`T:${text}`))
    const { c, original } = await mount("<p>Good morning</p>", publicSettings(), { translate })
    await c.retranslate()
    expect(c.active).toBe(false)
    expect(translate).not.toHaveBeenCalled()
    expect(document.body.innerHTML).toBe(original)
  })

  it("registers the message again in precise mode for a new analysis, and a later restart is a plain one", async () => {
    const translate = answering((text, tier) => ok(`${tier}:${text}`))
    const contexts: [MailContext, boolean][] = []
    const settings = tieredSettings(["machine", "ai"], { precise: true })
    const { c } = await mount("<p>Good morning</p>", settings, { translate, setContext: (ctx, bypass) => contexts.push([ctx, bypass]) })
    await c.start()
    await c.retranslate()
    expect(contexts.map(([, bypass]) => bypass)).toEqual([false, true])
    expect(translate.mock.calls[1][0]).toMatchObject({ context: { id: contexts[1][0].id, index: 0 }, bypassCache: true })
    // A new target language restarts without passing the cache.
    await c.updateSettings({ ...settings, targetLang: "ja" })
    expect(contexts.at(-1)![1]).toBe(false)
    expect(translate.mock.calls.at(-1)![0].bypassCache).toBeUndefined()
  })

  it("keeps the notice of the message closed: it opens one round and clears the old one", async () => {
    const notice = { begin: vi.fn(), add: vi.fn(), end: vi.fn(), clear: vi.fn() }
    const { c } = await mount("<p>Good morning</p>", publicSettings(), { translate: answering((text) => ok(`T:${text}`)), notice })
    await c.start()
    await c.retranslate()
    expect(notice.clear).toHaveBeenCalledTimes(1)
    expect(notice.begin).toHaveBeenCalledTimes(2)
    expect(notice.end).toHaveBeenCalledTimes(2)
  })
})

describe("paragraphs already in the target language", () => {
  it("translates Simplified Chinese for a Traditional Chinese target and skips Traditional Chinese", async () => {
    const translate = answering((text) => ok(`T:${text}`))
    const { c } = await mount("<p>我们这个月的报告已经发给你了。</p><p>我們這個月的報告已經發給你了。</p>", publicSettings({ targetLang: "zh-TW" }), { translate })
    await c.start()
    expect(translate.mock.calls.map(([req]) => req.text)).toEqual(["我们这个月的报告已经发给你了。"])
  })
})

describe("progress reports", () => {
  it("go out at most every 100 ms while results arrive, and the last state always follows", async () => {
    useFakeTimers()
    const paragraphs = Array.from({ length: 40 }, (_, i) => `<p>Paragraph number ${i}</p>`).join("")
    const { c, reports } = await mount(paragraphs, tieredSettings(["machine", "ai"]), { translate: answering((text, tier) => ok(`${tier}:${text}`)) })
    const before = reports.length
    await c.start()
    // Every paragraph got two results, each a change of state, and no time passed: one report went out, the rest wait.
    const last = { active: true, total: 40, done: 40, provisional: 0, failed: 0 }
    expect(reports.length).toBe(before + 1)
    expect(reports.at(-1)).not.toEqual(last)
    // After the interval the last state follows, once.
    await vi.advanceTimersByTimeAsync(100)
    expect(reports.length).toBe(before + 2)
    expect(reports.at(-1)).toEqual(last)
    await vi.advanceTimersByTimeAsync(1000)
    expect(reports.length).toBe(before + 2)
    vi.useRealTimers()
  })

  it("leave out the stop of a restart, unless the consent panel asks before the new start", async () => {
    useFakeTimers()
    const consent = { ask: () => new Promise<boolean>(() => {}), clear: () => {} }
    // The languages of a long message take longer than the interval of the reports.
    const detect = () => new Promise<string>((resolve) => setTimeout(() => resolve("en"), 300))
    const { c, reports } = await mount("<p>Good morning</p>", publicSettings({ targetLang: "fr" }), { translate: answering((text) => ok(`T:${text}`)), consent, detect })
    void c.start()
    await vi.advanceTimersByTimeAsync(1000)
    for (const restart of [() => c.retranslate(), () => c.updateSettings(publicSettings({ targetLang: "de" })), () => c.updateSettings(publicSettings({ targetLang: "de", precise: true }))]) {
      reports.length = 0
      void restart()
      await vi.advanceTimersByTimeAsync(1000)
      expect(reports.at(-1)).toMatchObject({ active: true, total: 1, done: 1 })
      expect(reports.every((state) => state.active && state.total === 1)).toBe(true)
    }
    // Also while a report still waits.
    reports.length = 0
    void c.retranslate()
    await vi.advanceTimersByTimeAsync(301)
    void c.retranslate()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reports.every((state) => state.active && state.total === 1)).toBe(true)
    void c.updateSettings(publicSettings({ targetLang: "de", precise: true, signatures: { machine: "deepl" }, consent: [{ id: "deepl", host: "api.deepl.com" }] }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(reports.at(-1)).toMatchObject({ active: false, total: 0 })
    vi.useRealTimers()
  })
})

describe("lifecycle", () => {
  it("does nothing without settings or without a root", async () => {
    const translate = answering((text) => ok(text))
    const noSettings = (await mount("<p>Good morning</p>", null, { translate })).c
    await noSettings.start()
    expect(noSettings.active).toBe(false)
    const noRoot = new TranslationController({ root: () => null, translate })
    await noRoot.updateSettings(publicSettings({ autoTranslate: true }))
    await noRoot.start()
    expect(await noRoot.maybeAutoStart()).toBe(false)
    noRoot.stop()
    expect(noRoot.active).toBe(false)
    expect(translate).not.toHaveBeenCalled()
  })

  it("toggles on and off, and a second start while active asks nothing", async () => {
    const translate = answering((text) => ok(`T:${text}`))
    const { c, reports, original } = await mount("<p>Good morning</p>", publicSettings(), { translate })
    await c.toggle()
    await c.start()
    expect(c.active).toBe(true)
    expect(translate).toHaveBeenCalledTimes(1)
    await c.toggle()
    expect(c.active).toBe(false)
    expect(document.body.innerHTML).toBe(original)
    await until(() => expect(reports.at(-1)).toEqual({ active: false, total: 0, done: 0, provisional: 0, failed: 0 }))
  })

  it.each<[string, string, Partial<PublicSettings>]>([
    ["auto-translation is off", "<p>This message is written in English.</p>", { autoTranslate: false }],
    ["the message has nothing to translate", "<p>12,345.00 https://example.com</p>", { autoTranslate: true }],
    ["the message is in the chosen source language and that is the target", "<p>Ceci est un message.</p>", { autoTranslate: true, sourceLang: "fr", targetLang: "fr" }],
  ])("does not auto-start when %s", async (_name, html, over) => {
    const translate = answering((text) => ok(text))
    const { c } = await mount(html, publicSettings(over), { translate, detect: async () => null })
    expect(await c.maybeAutoStart()).toBe(false)
    expect(c.active).toBe(false)
  })

  it("does not auto-start again while active", async () => {
    const translate = answering((text) => ok(`T:${text}`))
    const { c } = await mount("<p>This message is written in English.</p>", publicSettings({ autoTranslate: true }), { translate })
    expect(await c.maybeAutoStart()).toBe(true)
    expect(await c.maybeAutoStart()).toBe(false)
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it("a retry button kept from a stopped translation does nothing", async () => {
    const translate = answering(() => fail("HTTP 500"))
    const { c, original } = await mount("<p>Good morning</p>", publicSettings(), { translate })
    await c.start()
    const marker = document.querySelector<HTMLElement>(".tt-error")!
    c.stop()
    marker.click()
    await Promise.resolve()
    expect(translate).toHaveBeenCalledTimes(1)
    expect(document.body.innerHTML).toBe(original)
  })

  it("drops answers that arrive after stop", async () => {
    const r = manualTranslate()
    const { c, original, reports } = await mount("<p>Good morning</p>", tieredSettings(["machine", "ai"]), { translate: r.translate })
    void c.start()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(1))
    c.stop()
    const count = reports.length
    r.answer("Good morning", "machine", ok("MT"))
    r.answer("Good morning", "ai", fail("AI down"))
    r.done("Good morning")
    await Promise.resolve()
    expect(document.body.innerHTML).toBe(original)
    expect(reports).toHaveLength(count)
  })
})

describe("a whole message", () => {
  /** Dictionary, machine translation and AI in use; the AI signature follows the display mode. */
  const threeTiers = (over: Partial<PublicSettings> = {}) => tieredSettings(["dictionary", "machine", "ai"], over)
  const zh = (text: string) => ok(`ZH:${text}`)

  it("translates, switches mode without new requests, and restores on stop", async () => {
    const translate = answering(zh)
    const { c, original } = await mount(HTML_MAIL, publicSettings(), { translate })
    await c.start()

    // The Chinese paragraph is skipped, 12 others are requested.
    expect(translate).toHaveBeenCalledTimes(12)
    expect(translate.mock.calls[0][0]).toMatchObject({ sourceLang: "auto", targetLang: "zh-CN", tiers: ["machine"] })
    expect(document.querySelectorAll(".tt-translation.tt-bilingual").length).toBe(12)
    expect(document.body.textContent).toContain("Quarterly update")
    expect(document.body.textContent).toContain("ZH:Quarterly update")

    await c.updateSettings(publicSettings({ mode: "translation-only" }))
    expect(translate).toHaveBeenCalledTimes(12)
    expect(document.querySelectorAll(".tt-translation.tt-only").length).toBe(12)
    expect(shownText(document.body)).not.toMatch(/(?<!ZH:)Hello team, the report is attached./)

    await c.updateSettings(publicSettings({ mode: "bilingual" }))
    expect(document.querySelectorAll(".tt-translation.tt-bilingual").length).toBe(12)

    c.stop()
    expect(document.body.innerHTML).toBe(original)
    expect(c.active).toBe(false)
  })

  it("re-translates when the target or the source language changes, using its own memo on re-toggle", async () => {
    const translate = vi.fn(async (req: TranslateRequest, onTier: (tier: Tier, result: TranslateResponse) => void) =>
      onTier("machine", { ok: true, text: `${req.sourceLang}>${req.targetLang}:${req.text}` }),
    )
    const { c } = await mount("<p>Good morning</p><p>See you later</p>", publicSettings(), { translate })
    await c.start()
    expect(translate).toHaveBeenCalledTimes(2)
    await c.updateSettings(publicSettings({ targetLang: "ja" }))
    expect(translate).toHaveBeenCalledTimes(4)
    expect(document.body.textContent).toContain("auto>ja:Good morning")
    await c.updateSettings(publicSettings({ targetLang: "ja", sourceLang: "en" }))
    expect(translate).toHaveBeenCalledTimes(6)
    expect(document.body.textContent).toContain("en>ja:Good morning")
    c.stop()
    await c.start()
    expect(translate).toHaveBeenCalledTimes(6) // served from memo
  })

  it("shows an error marker and retries on click", async () => {
    let fail = true
    const translate = answering((text) => (fail ? { ok: false, error: "HTTP 500" } : zh(text)))
    const { c } = await mount("<p>Good morning</p>", publicSettings(), { translate })
    await c.start()
    const err = document.querySelector(".tt-error") as HTMLElement
    expect(err).not.toBeNull()
    expect(err.title).toBe("HTTP 500")
    fail = false
    err.click()
    await until(() => expect(document.querySelector(".tt-translation")?.textContent).toBe("ZH:Good morning"))
  })

  it("never shows an empty failure reason and reports the last one", async () => {
    const translate = vi.fn(async ({ text }: TranslateRequest, onTier: (tier: Tier, result: TranslateResponse) => void) => {
      if (text.startsWith("Good")) return onTier("machine", { ok: false, error: "" })
      throw new Error("")
    })
    const { c, reports } = await mount("<p>Good morning</p><p>See you later</p>", publicSettings(), { translate })
    await c.start()
    const markers = Array.from(document.querySelectorAll<HTMLElement>(".tt-error"))
    expect(markers).toHaveLength(2)
    for (const m of markers) expect(m.title.trim()).not.toBe("")
    await until(() => expect(reports.at(-1)).toMatchObject({ failed: 2, lastError: expect.stringMatching(/\S/) }))
    c.stop()
    await until(() => expect(reports.at(-1)!.lastError).toBeUndefined())
  })

  it("auto-starts only for messages not in the target language", async () => {
    const translate = answering((text) => ({ ok: true, text }))
    const { c } = await mount("<p>这封邮件已经是中文了。</p>", publicSettings({ autoTranslate: true }), { translate })
    expect(await c.maybeAutoStart()).toBe(false)

    const { c: c2 } = await mount("<p>This message is written in English.</p>", publicSettings({ autoTranslate: true }), { translate })
    expect(await c2.maybeAutoStart()).toBe(true)
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it("treats paragraphs the detectors cannot place as the chosen source language", async () => {
    const translate = answering(zh)
    // Without a source language the English stop words decide: only the French paragraph is translated.
    const { c } = await mount("<p>Bonjour à tous</p><p>Thank you for the report</p>", publicSettings({ targetLang: "en" }), { translate, detect: async () => null })
    await c.start()
    expect(translate.mock.calls.map(([req]) => req.text)).toEqual(["Bonjour à tous"])
    c.stop()
    // With German as source language, both paragraphs count as German.
    await c.updateSettings(publicSettings({ targetLang: "en", sourceLang: "de" }))
    translate.mockClear()
    await c.start()
    expect(translate.mock.calls.map(([req]) => req.text)).toEqual(["Bonjour à tous", "Thank you for the report"])
  })

  it("does nothing more when stopped while the language of the last paragraphs is detected", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const detect = vi.fn(async (text: string) => (text.startsWith("Good") ? gate.then(() => "en") : "fr"))
    const translate = answering((text) => ({ ok: true, text }))
    const { c, reports } = await mount("<p>Bonjour à toute l'équipe</p><p>Good morning everyone</p>", publicSettings({ targetLang: "en" }), { translate, detect })
    const started = c.start()
    await until(() => expect(detect).toHaveBeenCalledTimes(2))
    c.stop()
    release()
    await started
    expect(translate).not.toHaveBeenCalled()
    await until(() => expect(reports.at(-1)).toMatchObject({ active: false, total: 0 }))
    expect(document.querySelector(".tt-status")).toBeNull()
  })

  /* ---------- tiers ---------- */

  const texts = () => Array.from(document.querySelectorAll(".tt-translation")).map((el) => el.firstChild?.textContent)

  it("shows a lower tier as provisional, labelled with its tier, until the highest tier replaces it", async () => {
    const r = manualTranslate()
    const { c, reports, original } = await mount("<p>Good morning</p><p>See you later</p>", threeTiers(), { translate: r.translate })
    const started = c.start()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(2))
    expect(r.translate.mock.calls[0][0].tiers).toEqual(["dictionary", "machine", "ai"])

    r.answer("Good morning", "dictionary", { ok: true, text: "DICT" })
    let block = document.querySelector<HTMLElement>(".tt-translation.tt-provisional")!
    expect(block.querySelector(".tt-tag")!.textContent).toBe(ENGLISH.t("tierDictionary"))
    expect(block.querySelector<HTMLElement>(".tt-tag")!.title).toBe(ENGLISH.t("statusProvisionalHint", [ENGLISH.t("tierAi")]))

    r.answer("Good morning", "machine", { ok: true, text: "MT" })
    block = document.querySelector<HTMLElement>(".tt-translation.tt-provisional")!
    expect(block.firstChild!.textContent).toBe("MT")
    expect(block.querySelector(".tt-tag")!.textContent).toBe(ENGLISH.t("tierMachine"))
    await until(() => expect(reports.at(-1)).toMatchObject({ total: 2, done: 0, provisional: 1, failed: 0 }))

    r.answer("Good morning", "ai", { ok: true, text: "AI" })
    r.answer("See you later", "ai", { ok: true, text: "AI2" })
    expect(document.querySelector(".tt-provisional")).toBeNull()
    expect(texts()).toEqual(["AI", "AI2"])
    await until(() => expect(reports.at(-1)).toMatchObject({ total: 2, done: 2, provisional: 0, failed: 0 }))
    r.done("Good morning")
    r.done("See you later")
    await started
    c.stop()
    expect(document.body.innerHTML).toBe(original)
  })

  it("ignores a lower tier that arrives after the highest tier", async () => {
    const r = manualTranslate()
    const { c } = await mount("<p>Good morning</p>", threeTiers(), { translate: r.translate })
    void c.start()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(1))
    r.answer("Good morning", "ai", { ok: true, text: "AI" })
    r.answer("Good morning", "machine", { ok: true, text: "MT" })
    r.answer("Good morning", "dictionary", { ok: true, text: "DICT" })
    expect(texts()).toEqual(["AI"])
    expect(document.querySelector(".tt-provisional")).toBeNull()
  })

  it("keeps the best lower result when the highest tier fails, and the click retries only the failed tier", async () => {
    const r = manualTranslate()
    const { c, reports, original } = await mount("<p>Good morning</p>", threeTiers(), { translate: r.translate })
    void c.start()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(1))
    r.answer("Good morning", "dictionary", { ok: true, text: "DICT" })
    r.answer("Good morning", "ai", { ok: false, error: "OpenAI request failed: HTTP 401" })
    // The machine tier is still running: the dictionary result stays, marked with the AI failure.
    let block = document.querySelector<HTMLElement>(".tt-translation.tt-fallback")!
    expect(block.firstChild!.textContent).toBe("DICT")
    r.answer("Good morning", "machine", { ok: true, text: "MT" })
    r.done("Good morning")
    await until(() => expect(r.translate).toHaveBeenCalledTimes(1))

    block = document.querySelector<HTMLElement>(".tt-translation.tt-fallback")!
    expect(block.firstChild!.textContent).toBe("MT")
    const marker = block.querySelector<HTMLElement>(".tt-error")!
    expect(marker.textContent).toBe(ENGLISH.t("statusTierFailed", [ENGLISH.t("tierAi")]))
    expect(marker.title).toBe(`OpenAI request failed: HTTP 401\n${ENGLISH.t("tipRetryTier")}`)
    await until(() => expect(reports.at(-1)).toMatchObject({ done: 0, provisional: 0, failed: 1, lastError: "OpenAI request failed: HTTP 401" }))

    marker.click()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(2))
    expect(r.translate.mock.calls[1][0].tiers).toEqual(["ai"])
    // While the AI tier runs again, the machine translation is provisional.
    expect(document.querySelector(".tt-translation.tt-provisional")!.firstChild!.textContent).toBe("MT")
    r.answer("Good morning", "ai", { ok: true, text: "AI" })
    expect(texts()).toEqual(["AI"])
    expect(document.querySelector(".tt-fallback")).toBeNull()

    c.stop()
    expect(document.body.innerHTML).toBe(original)
  })

  it("marks the paragraph as failed only when every tier failed", async () => {
    const r = manualTranslate()
    const { c } = await mount("<p>Good morning</p>", threeTiers(), { translate: r.translate })
    void c.start()
    await until(() => expect(r.translate).toHaveBeenCalledTimes(1))
    r.answer("Good morning", "ai", { ok: false, error: "AI down" })
    r.answer("Good morning", "machine", { ok: false, error: "MT down" })
    expect(document.querySelector(".tt-loading")).not.toBeNull()
    r.answer("Good morning", "dictionary", { ok: false, error: "Dictionary not installed" })
    const marker = document.querySelector<HTMLElement>(".tt-error")!
    expect(marker.textContent).toBe(ENGLISH.t("statusFailed"))
    expect(marker.title).toBe("AI down")
    expect(document.querySelector(".tt-translation")).toBeNull()
  })

  it("on a display mode switch asks the AI tier again and only re-renders the lower tiers", async () => {
    const translate = answering((text, tier) => ({ ok: true, text: `${tier}:${text}` }))
    const { c } = await mount("<p>Good morning</p>", threeTiers(), { translate })
    await c.start()
    expect(translate).toHaveBeenCalledTimes(1)
    await c.updateSettings(threeTiers({ mode: "translation-only" }))
    expect(translate).toHaveBeenCalledTimes(2)
    expect(translate.mock.calls[1][0].tiers).toEqual(["ai"])
    expect(document.querySelector(".tt-translation.tt-only")!.textContent).toBe("ai:Good morning")
    // Back to bilingual: the AI result for that prompt is remembered.
    await c.updateSettings(threeTiers())
    expect(translate).toHaveBeenCalledTimes(2)
    expect(document.querySelector(".tt-translation.tt-bilingual")!.textContent).toBe("ai:Good morning")
  })

  it("without an AI tier only re-renders on a display mode switch", async () => {
    const translate = answering(zh)
    const twoTiers = (mode: "bilingual" | "translation-only") =>
      publicSettings({ mode, tiers: ["dictionary", "machine"], signatures: { dictionary: "dictionary", machine: "google-free" } })
    const { c } = await mount("<p>Good morning</p>", twoTiers("bilingual"), { translate })
    await c.start()
    await c.updateSettings(twoTiers("translation-only"))
    expect(translate).toHaveBeenCalledTimes(1)
    expect(document.querySelector(".tt-translation.tt-only")!.textContent).toBe("ZH:Good morning")
  })

  it("shows the highest tier at once when the background answers only that tier from its cache", async () => {
    const translate = vi.fn(async (_req: TranslateRequest, onTier: (tier: Tier, result: TranslateResponse) => void) => onTier("ai", { ok: true, text: "AI" }))
    const { c, reports } = await mount("<p>Good morning</p>", threeTiers(), { translate })
    await c.start()
    expect(texts()).toEqual(["AI"])
    await until(() => expect(reports.at(-1)).toMatchObject({ total: 1, done: 1, provisional: 0, failed: 0 }))
  })

  /* ---------- precise mode ---------- */

  it("precise: registers the message once and refers to it from every request", async () => {
    const contexts: MailContext[] = []
    const translate = answering(zh)
    const { c } = await mount("<p>Hello Anna</p><p>这段已经是中文。</p><p>See you on Friday</p>", threeTiers({ precise: true }), { translate, setContext: (ctx) => contexts.push(ctx) })
    await c.start()
    expect(contexts).toHaveLength(1)
    expect(contexts[0].paragraphs).toEqual(["Hello Anna", "这段已经是中文。", "See you on Friday"])
    expect(contexts[0].targets).toEqual([0, 2])
    expect(translate.mock.calls.map(([req]) => req.context)).toEqual([
      { id: contexts[0].id, index: 0 },
      { id: contexts[0].id, index: 2 },
    ])
  })
})

describe("a translation shown again by itself", () => {
  const HTML = "<p>Good morning</p><p>See you on Friday</p><p>这段已经是中文。</p>"
  /** translate() of a cache that has the AI translations `known`. */
  const cachedOnly = (known: Record<string, string>) =>
    vi.fn(async (req: TranslateRequest, onTier: OnTier) => {
      if (known[req.text]) onTier(req.tiers.at(-1)!, ok(known[req.text]))
    })
  const KNOWN = { "Good morning": "AI 1", "See you on Friday": "AI 2" }

  it("shows the results of the highest tier when the cache has all of them, and asks the lower tiers nothing", async () => {
    const translate = cachedOnly(KNOWN)
    const images = { start: vi.fn(), update: vi.fn(), stop: vi.fn() }
    const { c, reports } = await mount(HTML, tieredSettings(["dictionary", "machine", "ai"]), { translate, images })
    await c.restore()
    expect(translate.mock.calls.map(([req]) => req)).toEqual(Object.keys(KNOWN).map((text) => ({ text, sourceLang: "auto", targetLang: "zh-CN", tiers: ["ai"], cachedOnly: true })))
    expect(Array.from(document.querySelectorAll(".tt-translation"), (el) => el.textContent)).toEqual(["AI 1", "AI 2"])
    expect([c.active, c.restored]).toEqual([true, true])
    expect(images.start).toHaveBeenCalledWith(expect.objectContaining({ restored: true }))
    await until(() => expect(reports.at(-1)).toEqual({ active: true, total: 2, done: 2, provisional: 0, failed: 0 }))
    // Switched off and on by the user, it is an ordinary translation.
    c.stop()
    await c.toggle()
    expect(c.restored).toBe(false)
    expect(images.start.mock.lastCall![0]).not.toHaveProperty("restored")
  })

  it("leaves the message as it is when one paragraph is not cached", async () => {
    const translate = cachedOnly({ "Good morning": "AI 1" })
    const { c, reports, original } = await mount(HTML, tieredSettings(["machine", "ai"]), { translate })
    await c.restore()
    expect([c.active, c.restored, document.body.innerHTML === original, reports]).toEqual([false, false, true, []])
    // The user translates: every paragraph is asked for, with all tiers.
    await c.toggle()
    expect(translate.mock.calls.slice(2).map(([req]) => [req.text, req.tiers, req.cachedOnly])).toEqual(Object.keys(KNOWN).map((text) => [text, ["machine", "ai"], undefined]))
  })

  it("asks nothing without consent, without settings, for a message in the target language and while translated", async () => {
    const translate = cachedOnly(KNOWN)
    const consent = { ask: vi.fn(async () => true), clear: vi.fn() }
    const need = { id: "google-free", host: "translate.googleapis.com" }
    const { c } = await mount(HTML, publicSettings({ consent: [need] }), { translate, consent })
    await c.restore()
    const { c: unset } = await mount(HTML, null, { translate })
    await unset.restore()
    const { c: chinese } = await mount("<p>这段已经是中文。</p>", publicSettings(), { translate })
    await chinese.restore()
    expect([translate.mock.calls, consent.ask.mock.calls]).toEqual([[], []])
    const { c: active } = await mount(HTML, publicSettings(), { translate })
    await active.start()
    const asked = translate.mock.calls.length
    await active.restore()
    expect(translate).toHaveBeenCalledTimes(asked)
  })

  it.each<[string, (c: TranslationController) => unknown]>([
    ["the user translated and went back to the original", async (c) => (await c.toggle(), c.stop())],
    ["the settings changed", (c) => c.updateSettings(publicSettings({ targetLang: "ja" }))],
  ])("shows nothing when %s meanwhile", async (_name, meanwhile) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const translate = vi.fn(async (req: TranslateRequest, onTier: OnTier) => {
      if (req.cachedOnly) await gate
      onTier("machine", ok("MT"))
    })
    const { c } = await mount(HTML, publicSettings(), { translate })
    const restored = c.restore()
    await until(() => expect(translate).toHaveBeenCalledTimes(2))
    await meanwhile(c)
    release()
    await restored
    expect([c.active, c.restored, document.querySelector(".tt-translation")]).toEqual([false, false, null])
  })

  it("precise: registers the message before it looks up its paragraphs", async () => {
    const order: unknown[] = []
    const translate = vi.fn(async (req: TranslateRequest, onTier: OnTier) => {
      order.push(req.context)
      onTier("ai", ok(`AI(${req.text})`))
    })
    const { c } = await mount(HTML, tieredSettings(["ai"], { precise: true }), { translate, setContext: (context, bypassCache) => order.push([context.id, context.targets, bypassCache]) })
    await c.restore()
    const [[id]] = order as [[string]]
    // Registered once more by the translation itself, under the same id.
    expect(order).toEqual([[id, [0, 1], false], { id, index: 0 }, { id, index: 1 }, [id, [0, 1], false]])
    expect(document.querySelectorAll(".tt-translation")).toHaveLength(2)
  })
})

describe("languages the user reads", () => {
  const detect = async (text: string) => (/[äöü]|der/.test(text) ? "de" : "en")
  const auto = (over: Partial<PublicSettings> = {}) => publicSettings({ autoTranslate: true, readLanguages: ["ja", "en"], ...over })

  it("leaves a message in one of them alone and names the language, until the user translates it", async () => {
    const translate = answering(() => ok("MT"))
    const { c, reports } = await mount("<p>Good morning, see you on Friday</p>", auto(), { translate, detect })
    expect(await c.maybeAutoStart()).toBe(false)
    expect([translate.mock.calls, reports]).toEqual([[], [{ active: false, total: 0, done: 0, provisional: 0, failed: 0, readable: "en" }]])
    await c.toggle()
    expect(shown()).toEqual({ kind: "done", text: "MT" })
    await until(() => expect(reports.at(-1)).toEqual({ active: true, total: 1, done: 1, provisional: 0, failed: 0 }))
  })

  it("translates a message in another language, with its paragraphs in them, and one whose language nothing tells", async () => {
    const translate = answering(() => ok("MT"))
    const { c } = await mount("<p>Schöne Grüße aus der Schweiz</p><p>Good morning</p>", auto(), { translate, detect })
    expect(await c.maybeAutoStart()).toBe(true)
    expect(translate).toHaveBeenCalledTimes(2)
    const { c: unknown } = await mount("<p>Lorem ipsum dolor</p>", auto({ sourceLang: "en" }), { translate })
    expect(await unknown.maybeAutoStart()).toBe(true)
  })
})

describe("the AI tier on request", () => {
  const waiting = (over: Partial<PublicSettings> = {}) => tieredSettings(["machine", "ai"], { aiOnDemand: true, ...over })
  const asked = (translate: { mock: { calls: [TranslateRequest, OnTier][] } }) => translate.mock.calls.map(([req]) => req.tiers)
  const HTML = "<p>Good morning</p>"

  it("translates with the lower tiers, asks the AI tier alone on refine(), and keeps it for the message", async () => {
    const pending = manualTranslate()
    const { c, reports } = await mount(HTML, waiting(), { translate: pending.translate })
    void c.start()
    await until(() => expect(pending.translate).toHaveBeenCalledTimes(1))
    pending.answer("Good morning", "machine", ok("MT"))
    expect(shown()).toEqual({ kind: "done", text: "MT" })
    await until(() => expect(reports.at(-1)).toEqual({ active: true, total: 1, done: 1, provisional: 0, failed: 0, refinable: true }))
    void c.refine()
    expect(shown()).toMatchObject({ kind: "provisional", text: "MT" })
    pending.answer("Good morning", "ai", ok("AI"))
    expect(shown()).toEqual({ kind: "done", text: "AI" })
    await until(() => expect(reports.at(-1)).toEqual({ active: true, total: 1, done: 1, provisional: 0, failed: 0 }))
    await c.refine()
    expect(asked(pending.translate)).toEqual([["machine"], ["ai"]])
    // The original and back: the AI translation again, from memory.
    c.stop()
    await c.toggle()
    expect(shown()).toEqual({ kind: "done", text: "AI" })
    expect(pending.translate).toHaveBeenCalledTimes(2)
    void c.retranslate()
    await until(() => expect(asked(pending.translate).at(-1)).toEqual(["machine", "ai"]))
  })

  it("does nothing on refine() while the message is not translated or the tier does not wait", async () => {
    const translate = answering((_text, tier) => ok(tier))
    const { c } = await mount(HTML, waiting(), { translate })
    await c.refine()
    expect(translate).not.toHaveBeenCalled()
    const { c: always } = await mount(HTML, tieredSettings(["machine", "ai"]), { translate })
    await always.start()
    await always.refine()
    // Switched on meanwhile, the message keeps the AI translation it has.
    await always.updateSettings(waiting())
    expect([asked(translate), shown()]).toEqual([[["machine", "ai"]], { kind: "done", text: "ai" }])
  })

  it("asks the AI tier once it waits no longer", async () => {
    const translate = answering((_text, tier) => ok(tier))
    const { c } = await mount(HTML, waiting(), { translate })
    await c.start()
    await c.updateSettings(tieredSettings(["machine", "ai"]))
    expect([asked(translate), shown()]).toEqual([[["machine"], ["ai"]], { kind: "done", text: "ai" }])
  })

  it("asks for the consent of the AI service only on refine(), and asks nothing without it", async () => {
    const translate = answering((_text, tier) => ok(tier))
    const need = { id: "openai", host: "api.openai.com" }
    const consent = { ask: vi.fn(async () => false), clear: vi.fn() }
    const { c } = await mount(HTML, waiting({ consent: [need], precise: true }), { translate, consent })
    await c.start()
    expect(consent.ask).not.toHaveBeenCalled()
    await c.refine()
    expect(consent.ask.mock.calls).toEqual([[[need], "message", true]])
    expect(asked(translate)).toEqual([["machine"]])
    consent.ask.mockResolvedValue(true)
    await c.refine()
    expect([asked(translate), shown()]).toEqual([[["machine"], ["ai"]], { kind: "done", text: "ai" }])
  })

  it("names the paragraphs, not the whole message, while the AI tier waits", async () => {
    const need = { id: "google-free", host: "translate.googleapis.com" }
    const consent = { ask: vi.fn(async () => false), clear: vi.fn() }
    const { c } = await mount(HTML, waiting({ consent: [need], precise: true }), { translate: answering(() => ok("MT")), consent })
    await c.start()
    expect(consent.ask.mock.calls).toEqual([[[need], "paragraphs", false]])
  })

  it.each<[string, Tier[], Tier[][], boolean]>([
    ["the AI translation when the message was refined", ["machine", "ai"], [["ai"]], false],
    ["else the one of the lower tier", ["machine"], [["ai"], ["machine"]], true],
  ])("shown again by itself: %s", async (_name, cached, requests, refinable) => {
    const translate = vi.fn(async (req: TranslateRequest, onTier: OnTier) => {
      for (const tier of req.tiers) if (cached.includes(tier)) onTier(tier, ok(tier))
    })
    const { c, reports } = await mount(HTML, waiting(), { translate })
    await c.restore()
    expect([asked(translate), shown(), c.restored]).toEqual([requests, { kind: "done", text: cached.at(-1) }, true])
    await until(() => expect(reports.at(-1)!.refinable === true).toBe(refinable))
  })
})
