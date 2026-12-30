/**
 * End-to-end test probe of the content script, compiled only into the e2e
 * build (src/e2e/hooks/content.ts). It follows the content client as a
 * subscriber (see src/hooks/content.ts): the client applies the settings and
 * decides on automatic translation as in every other build.
 *
 * On the displayed message the probe goes through the scenario of the run,
 * one function for each below, and sends what it saw to the background
 * script, which forwards it to the mock server. The runner makes the
 * assertions (e2e/checks.mjs); docs/development.md describes the runs.
 */

import { ext } from "../shared/ext"
import type { TabState } from "../shared/messages"
import type { Tier } from "../shared/providers"
import { muteKey } from "../content/notice"
import type { ContentProbe, ContentProbeParts } from "../hooks/content"
import type { PublicSettings } from "../shared/settings"
import type { E2eMessage } from "./background"
import { E2E_MARKER } from "./marker"

/** One translation element on screen: its text without the mark, and the elements the Markdown of an AI translation added. */
interface Shown {
  text: string
  mode: "bilingual" | "only"
  mark: "provisional" | "fallback" | null
  tags: string[]
  links: { href: string; rel: string }[]
}

/** One tier result received from the background, with what the page showed right after it. */
interface TierEvent {
  phase: Phase
  id: number
  tier: Tier
  ok: boolean
  text: string
  at: number
  shown: Shown[]
}

type Phase = "translate" | "refine" | "mode" | "restore" | "cached" | "retranslate" | "limit"

/** What the probe saw; each scenario writes fields of its own, which e2e/checks.mjs reads. */
type Report = Record<string, unknown>

const TIMEOUT_MS = 30_000
/** How long the "auto-skip" scenario waits for a translation that must not start. */
const SKIP_WAIT_MS = 2500
/** The cache writes its new entries 5 s after the first of them (background/cache.ts). */
const CACHE_WRITTEN_MS = 7000
/** How long a consent panel, or the mode "off" of the images, stays while nothing may be requested. */
const QUIET_MS = 1500

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The text of a translation element without its mark, the label element after the text. */
function translationText(el: HTMLElement): string {
  return Array.from(el.childNodes, (node) => ((node as Element).classList?.contains("tt-status") ? "" : (node.textContent ?? ""))).join("")
}

/** The elements inside a translation, without its mark. */
const markup = (el: HTMLElement) => Array.from(el.querySelectorAll("*")).filter((child) => !child.closest(".tt-status"))

/** The translations of the paragraphs on screen. */
function snapshot(root: HTMLElement): Shown[] {
  return Array.from(root.querySelectorAll<HTMLElement>(".tt-translation"), (el) => ({
    text: translationText(el),
    mode: el.classList.contains("tt-only") ? ("only" as const) : ("bilingual" as const),
    mark: el.classList.contains("tt-provisional") ? ("provisional" as const) : el.classList.contains("tt-fallback") ? ("fallback" as const) : null,
    tags: markup(el).map((child) => child.tagName.toLowerCase()),
    links: Array.from(el.querySelectorAll("a"), (a) => ({ href: a.getAttribute("href") ?? "", rel: a.rel })),
  }))
}

/** The computed style of the first bold text of an AI translation and of its translation element: the style of the translations reaches the rendered elements. */
function renderedStyle(root: HTMLElement) {
  const strong = root.querySelector<HTMLElement>(".tt-translation strong")
  const block = strong?.closest<HTMLElement>(".tt-translation")
  if (!strong || !block) return null
  const style = (el: Element) => {
    const cs = getComputedStyle(el)
    return { color: cs.color, fontSize: cs.fontSize, fontWeight: cs.fontWeight }
  }
  const parent = block.parentElement ? getComputedStyle(block.parentElement).fontSize : ""
  return { block: style(block), strong: style(strong), parentFontSize: parent, scale: getComputedStyle(block).getPropertyValue("--tt-scale").trim() }
}

const send = (msg: E2eMessage) => ext.runtime.sendMessage(msg)

export function createContentProbe(): ContentProbe {
  const events: TierEvent[] = []
  let phase: Phase = "translate"
  let last: Omit<TabState, "connected"> | null = null
  let settings: PublicSettings | null = null
  let started = 0
  /** The parts of the content script's client; the probe follows no other client. */
  let parts: Omit<ContentProbeParts, "contentScript"> | null = null
  const root = () => parts!.root()

  async function until(what: string, test: () => boolean): Promise<void> {
    const deadline = performance.now() + TIMEOUT_MS
    while (!test()) {
      if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}; state ${JSON.stringify(last)}`)
      await sleep(50)
    }
  }

  /** The last progress report counts every paragraph as done or failed. Reports are throttled: the one of the finished translation comes a moment after it. */
  const finished = () => until("the final progress report", () => last !== null && last.total > 0 && last.done + last.failed === last.total)

  /** Translate the message, until every paragraph has its answers. */
  async function translate(): Promise<void> {
    await parts!.controller.start()
    await finished()
  }

  /** The same once more from the start. */
  async function translateAgain(): Promise<void> {
    parts!.controller.stop()
    last = null
    await translate()
  }

  const noticeShown = () => {
    const el = document.querySelector(".tt-notice")
    return el ? { lines: Array.from(el.querySelectorAll("li"), (li) => li.textContent), first: el === root()?.firstElementChild } : null
  }
  const entries = () => (parts!.notice?.lastRound ?? []).map(muteKey).sort()

  /** The "missing" scenario: the notice, muting, translating again, and Google without the dictionary. */
  async function missing(report: Report): Promise<void> {
    await translate()
    await until("the notice", () => noticeShown() !== null)
    report.first = { state: last, notice: noticeShown(), entries: entries() }

    document.querySelector<HTMLInputElement>(".tt-notice input[type=checkbox]")!.click()
    const deadline = performance.now() + TIMEOUT_MS
    let muted: string[] = []
    while (muted.length < entries().length && performance.now() < deadline) {
      muted = ((await send({ e2e: "settings" })) as string[]) ?? []
      await sleep(100)
    }
    report.muted = muted.sort()
    await until("the muted entries in the settings of the page", () => entries().every((key) => settings?.offlineMutedPairs.includes(key)))
    const buttons = document.querySelectorAll<HTMLButtonElement>(".tt-notice button")
    buttons[buttons.length - 1].click()
    report.closed = noticeShown() === null

    await translateAgain()
    report.again = { state: last, notice: noticeShown(), entries: entries() }

    parts!.controller.stop()
    await send({ e2e: "settings", useGoogle: true })
    await until("Google without the dictionary", () => settings?.tiers.join() === "machine" && settings.offlineMutedPairs.length === 0)
    await translateAgain()
    report.google = { state: last, notice: noticeShown(), entries: entries(), shown: snapshot(root()!) }
  }

  /** The "consent" scenario: nothing goes out before "Allow", everything after it. */
  async function consent(report: Report): Promise<void> {
    const { controller } = parts!
    void controller.start()
    await until("the consent panel", () => parts!.consent?.shown === true)
    await sleep(QUIET_MS)
    const panel = document.querySelector<HTMLElement>(".tt-consent")!
    report.panel = {
      first: panel === root()?.firstElementChild,
      services: Array.from(panel.querySelectorAll("li"), (li) => li.textContent),
      buttons: Array.from(panel.querySelectorAll("button"), (b) => b.textContent),
    }
    report.beforeAllow = { tierResults: events.length, active: controller.active, shown: snapshot(root()!).length }
    report.allowedAt = Date.now()
    // "Allow…" hands the question to the popup, where the user allows.
    panel.querySelector<HTMLButtonElement>("button")!.click()
    await send({ e2e: "consent", kind: "text" })
    await finished()
    await until("the settings with the consent recorded", () => settings?.consent.length === 0)
    report.translated = { state: last, active: controller.active, shown: snapshot(root()!), panelLeft: document.querySelector(".tt-consent") !== null }
  }

  /** The "refine" scenario: the lower tiers alone, then what "Refine with AI" in the popup sends, with the consent panel first, and the translation switched off and on. */
  async function refine(report: Report): Promise<void> {
    const { controller } = parts!
    await translate()
    await sleep(QUIET_MS)
    report.before = { state: last, shown: snapshot(root()!), panel: parts!.consent?.shown === true }
    phase = "refine"
    await send({ e2e: "refine" })
    await until("the consent panel", () => parts!.consent?.shown === true)
    await sleep(QUIET_MS)
    report.services = Array.from(document.querySelectorAll(".tt-consent li"), (li) => li.textContent)
    report.allowedAt = Date.now()
    document.querySelector<HTMLButtonElement>(".tt-consent button")!.click()
    await send({ e2e: "consent", kind: "text" })
    await until("the AI translation of every paragraph", () => last !== null && !last.refinable && last.total > 0 && last.done === last.total)
    report.refined = { state: last, shown: snapshot(root()!) }

    phase = "cached"
    await send({ e2e: "command", command: "toggle-translation" })
    await until("the original", () => !controller.active && last?.active === false)
    report.againAt = Date.now()
    await send({ e2e: "command", command: "toggle-translation" })
    await until("the remembered translation", () => last !== null && last.active && last.total > 0 && last.done === last.total)
    report.again = { state: last, shown: snapshot(root()!) }
  }

  /** A "machine-…" scenario: one translation by the machine translator with a key of its own. */
  async function machine(report: Report): Promise<void> {
    await translate()
    report.translated = { state: last, shown: snapshot(root()!) }
  }

  /** The "limit" scenario: the first translation uses up the monthly limit of the AI service, the retranslation is stopped there. */
  async function limit(report: Report): Promise<void> {
    await translate()
    report.translated = { state: last, shown: snapshot(root()!) }
    // The record is written a second after an answer; the AI service answers last.
    const deadline = performance.now() + TIMEOUT_MS
    do {
      await sleep(100)
      report.usage = (await ext.storage.local.get("usage")).usage
    } while (!JSON.stringify(report.usage ?? {}).includes("custom|") && performance.now() < deadline)
    phase = "limit"
    report.againAt = Date.now()
    const total = last!.total
    await send({ e2e: "command", command: "retranslate" })
    const answers = () => events.filter((e) => e.phase === "limit")
    // The AI tier is refused at once, before the translation of Google arrives.
    await until("the answers of every tier to the retranslation", () => answers().length >= total * settings!.tiers.length && last?.failed === total)
    report.again = { state: last, shown: snapshot(root()!) }
    report.refused = answers().filter((e) => !e.ok).map((e) => e.text)
  }

  /** What the summary panel shows: its place, title, parts with their lines and hover texts, and the copy button. */
  const summaryPanel = () => {
    const el = document.querySelector<HTMLDetailsElement>(".tt-summary")
    if (!el) return null
    return {
      atTop: el === root()?.firstElementChild,
      open: el.open,
      title: el.querySelector("summary strong")?.textContent ?? "",
      parts: Array.from(el.querySelectorAll("h4"), (h4) => ({ heading: h4.textContent, lines: Array.from(h4.nextElementSibling?.children ?? [], (li) => ({ text: li.textContent, title: (li as HTMLElement).title })) })),
      running: el.textContent?.includes("…") === true && el.querySelectorAll("h4").length === 0,
      copyDisabled: el.querySelector<HTMLButtonElement>("summary button")?.disabled ?? null,
      markup: el.querySelectorAll("img, script, a").length,
    }
  }

  /** The "summary" scenario: the consent panel first, then the panel, the cache and "Regenerate". */
  async function summary(report: Report): Promise<void> {
    await send({ e2e: "command", command: "summarize" })
    await until("the consent panel", () => parts!.consent?.shown === true)
    await sleep(QUIET_MS)
    report.beforeAllow = { panel: summaryPanel(), services: Array.from(document.querySelectorAll(".tt-consent li"), (li) => li.textContent) }
    report.allowedAt = Date.now()
    document.querySelector<HTMLButtonElement>(".tt-consent button")!.click()
    await send({ e2e: "consent", kind: "text" })
    await until("the summary", () => (summaryPanel()?.parts.length ?? 0) > 0)
    report.first = summaryPanel()
    // The panel draws its parts anew for the second command: once the first heading left the document, the command arrived.
    const old = document.querySelector(".tt-summary h4")
    await send({ e2e: "command", command: "summarize" })
    await until("the summary from the cache", () => old?.isConnected === false && (summaryPanel()?.parts.length ?? 0) > 0)
    report.regenerateAt = Date.now()
    document.querySelectorAll<HTMLButtonElement>(".tt-summary summary button")[1].click()
    await until("the regenerated summary", () => summaryPanel()?.running === true)
    await until("the regenerated summary", () => (summaryPanel()?.parts.length ?? 0) > 0)
    report.regenerated = summaryPanel()
    await send({ e2e: "screenshot", name: "summary-panel", windowType: "mail:messageWindow" })
  }

  /** The "left-open" scenario: a translation and a summary stay on screen until the cache has written them. */
  async function leftOpen(report: Report): Promise<void> {
    await translate()
    await send({ e2e: "command", command: "summarize" })
    await until("the summary", () => (summaryPanel()?.parts.length ?? 0) > 0)
    report.left = { state: last, shown: snapshot(root()!), summary: summaryPanel() }
    await sleep(CACHE_WRITTEN_MS)
  }

  /** The "again" scenario, after a restart of Thunderbird: the probe only waits for both. */
  async function again(report: Report): Promise<void> {
    await finished()
    await until("the summary", () => (summaryPanel()?.parts.length ?? 0) > 0)
    await sleep(QUIET_MS)
    report.again = { state: last, shown: snapshot(root()!), summary: summaryPanel() }
    await send({ e2e: "screenshot", name: "shown-again", windowType: "mail:messageWindow" })
  }

  /** What is under the images of the message: the part of the image, its button, consent panel, result and note. */
  const imageSlots = () =>
    Array.from(document.querySelectorAll<HTMLElement>(".tt-image"), (slot) => {
      const before = slot.previousElementSibling
      const img = before?.matches("img") ? before : before?.querySelector("img")
      const result = slot.querySelector<HTMLDetailsElement>(".tt-image-result")
      return {
        part: img?.getAttribute("src")?.match(/[?&]part=([\d.]+)/)?.[1] ?? null,
        remote: img?.getAttribute("src")?.match(/\/remote\/[\w.-]+$/)?.[0] ?? null,
        button: slot.querySelector(":scope > button")?.textContent ?? null,
        consent: slot.querySelector(".tt-image-consent")?.textContent ?? null,
        result: result && {
          open: result.open,
          title: result.querySelector("summary")?.textContent ?? "",
          header: Array.from(result.querySelectorAll("th"), (th) => th.textContent),
          cells: Array.from(result.querySelectorAll("td"), (td) => td.textContent),
        },
        note: slot.querySelector(".tt-image-note")?.textContent ?? null,
      }
    })
  const imageResults = () => imageSlots().filter((slot) => slot.result).length
  const imageButtons = () => imageSlots().filter((slot) => slot.button)
  /** The images of the message with their part and natural size. */
  const messageImages = () => Array.from(root()!.querySelectorAll("img"), (img) => ({ src: img.getAttribute("src")?.slice(0, 160), width: img.naturalWidth, height: img.naturalHeight }))

  async function imageOff(report: Report): Promise<void> {
    await sleep(QUIET_MS)
    report.off = { slots: imageSlots(), state: last }
  }

  /** "image-remote": the result under the banner, and the notice that counts the image that did not load. */
  async function imageRemote(report: Report): Promise<void> {
    const notice = () => Array.from(document.querySelectorAll(".tt-image-notice li"), (li) => li.textContent)
    await until("the result under the remote image and the notice", () => imageResults() === 1 && notice().length > 0)
    report.remote = { slots: imageSlots(), notice: notice(), leftOut: parts!.images?.leftOut }
    await send({ e2e: "screenshot", name: "image-remote", windowType: "mail:messageWindow" })
  }

  /** "image-auto": the chart is sent by itself, the notice and the receipt keep their buttons. */
  async function imageAuto(report: Report): Promise<void> {
    await until("the result of the chart and the buttons of the notice and the receipt", () => imageResults() === 1 && imageButtons().length === 2)
    report.auto = imageSlots()
    await send({ e2e: "screenshot", name: "image-auto", windowType: "mail:messageWindow" })
  }

  /** The start of the scenarios in mode "ask". */
  async function threeButtons(report: Report): Promise<void> {
    await until("the buttons under the chart, the notice and the receipt", () => imageButtons().length === 3)
    report.ask = imageSlots()
  }

  /** "image-switch": from "ask" to "auto", "off" and back, while the message stays translated. */
  async function imageSwitch(report: Report): Promise<void> {
    await threeButtons(report)
    const tierResults = events.length
    report.switchAt = Date.now()
    await send({ e2e: "settings", imageMode: "auto" })
    await until("the results of mode auto", () => settings?.image.mode === "auto" && imageResults() === 3)
    report.auto = imageSlots()
    await send({ e2e: "settings", imageMode: "off" })
    await until("nothing under the images", () => settings?.image.mode === "off" && document.querySelectorAll(".tt-image").length === 0)
    report.offAt = Date.now()
    await send({ e2e: "settings", imageMode: "ask" })
    await until("the results again in mode ask", () => settings?.image.mode === "ask" && imageResults() === 3)
    report.back = imageSlots()
    report.tierResults = events.length - tierResults
  }

  /** "image-ask": the consent first, nothing goes out before it; the other two images without a second question; the cache once the message is translated again. */
  async function imageAsk(report: Report, original: string): Promise<void> {
    await threeButtons(report)
    document.querySelector<HTMLButtonElement>(".tt-image > button")!.click()
    await until("the consent panel under the chart", () => document.querySelector(".tt-image-consent") !== null)
    await sleep(QUIET_MS)
    const panel = document.querySelector<HTMLElement>(".tt-image-consent")!
    report.panel = { slots: imageSlots(), title: panel.querySelector("strong")?.textContent, lines: Array.from(panel.querySelectorAll("p, li"), (el) => el.textContent), buttons: Array.from(panel.querySelectorAll("button"), (b) => b.textContent) }
    report.allowedAt = Date.now()
    panel.querySelector("button")!.click()
    await send({ e2e: "consent", kind: "image" })
    await until("the result under the chart", () => imageResults() === 1)
    report.first = imageSlots()
    await send({ e2e: "screenshot", name: "image-result", windowType: "mail:messageWindow" })
    // The notice, then the receipt: no second question.
    document.querySelector<HTMLButtonElement>(".tt-image > button")!.click()
    await until("the result under the notice", () => imageResults() === 2)
    document.querySelector<HTMLButtonElement>(".tt-image > button")!.click()
    await until("the result under the receipt", () => imageResults() === 3)
    report.second = imageSlots()
    // Translated again: the cache answers, without a button and without a request.
    parts!.controller.stop()
    const body = root()!
    report.restored = { identical: body.innerHTML === original, leftovers: body.querySelectorAll(".tt-image, .tt-translation").length }
    report.cachedAt = Date.now()
    await translateAgain()
    await until("the three results from the cache", () => imageResults() === 3)
    report.cached = imageSlots()
    parts!.controller.stop()
  }

  /** A scenario of image translation: `read` runs once the message is translated, with the body as it was before. */
  const onImages = (read: (report: Report, original: string) => Promise<void>) => async (report: Report) => {
    const original = root()!.innerHTML
    await translate()
    report.images = messageImages()
    await read(report, original)
  }

  /** The "auto" scenario: automatic translation translates every paragraph; the probe only waits. */
  async function auto(report: Report): Promise<void> {
    await finished()
    report.translated = { state: last, active: parts!.controller.active, shown: snapshot(root()!) }
  }

  /** The "auto-skip" and "auto-read" scenarios: a message in the target language, or in another one the user reads, which automatic translation leaves alone. */
  async function autoSkip(report: Report): Promise<void> {
    const waited = performance.now()
    await sleep(SKIP_WAIT_MS)
    report.skipped = { state: last, active: parts!.controller.active, shown: snapshot(root()!).length, waitedMs: Math.round(performance.now() - waited) }
  }

  /** The "message" scenario: translated, the display mode switched, the original restored, translated again from what the page remembers, and retranslated past every cache, each after the first with its keyboard command. */
  async function message(report: Report): Promise<void> {
    const { controller } = parts!
    const body = root()!
    const original = body.innerHTML
    report.originalText = body.innerText
    report.originalHtml = original.slice(0, 8000)

    await translate()
    report.translated = { state: last, shown: snapshot(body), style: renderedStyle(body) }
    // The message window with the header and the translated body.
    const fixture = location.href.includes("plain") ? "plain" : "html"
    await send({ e2e: "screenshot", name: `message-${fixture}-bilingual`, windowType: "mail:messageWindow" })

    phase = "mode"
    await send({ e2e: "command", command: "toggle-display-mode" })
    await until("translation-only mode with AI results", () => {
      const shown = snapshot(body)
      return shown.length > 0 && shown.every((s) => s.mode === "only" && !s.mark) && last !== null && last.total > 0 && last.done === last.total
    })
    report.translationOnly = { state: last, shown: snapshot(body) }
    await send({ e2e: "screenshot", name: `message-${fixture}-translation-only`, windowType: "mail:messageWindow" })

    phase = "restore"
    await send({ e2e: "command", command: "toggle-translation" })
    await until("the original", () => !controller.active && last?.active === false)
    report.restored = {
      state: last,
      identical: body.innerHTML === original,
      leftovers: body.querySelectorAll(".tt-translation, .tt-status, .tt-seg, .tt-original").length,
      styleLeft: document.getElementById("tt-style-vars") !== null,
      ...(body.innerHTML === original ? {} : { original: original.slice(0, 4000), after: body.innerHTML.slice(0, 4000) }),
    }

    // Translated again: the page and the cache know every paragraph.
    phase = "cached"
    await send({ e2e: "command", command: "toggle-translation" })
    await until("the remembered translation", () => last !== null && last.active && last.total > 0 && last.done === last.total)
    report.cached = { state: last, shown: snapshot(body) }

    // Retranslated: every tier is asked again although everything is cached.
    phase = "retranslate"
    const total = last!.total
    await send({ e2e: "command", command: "retranslate" })
    await until("the AI results of the retranslation", () => events.filter((e) => e.phase === "retranslate" && e.tier === "ai").length >= total && last?.done === total)
    report.retranslated = { state: last, shown: snapshot(body) }
  }

  const scenarios: Record<string, (report: Report) => Promise<void>> = {
    message,
    auto,
    "auto-skip": autoSkip,
    "auto-read": autoSkip,
    missing,
    consent,
    refine,
    limit,
    summary,
    "left-open": leftOpen,
    again,
    ...Object.fromEntries(["deepl", "baidu", "youdao", "caiyun"].map((service) => [`machine-${service}`, machine])),
    "image-ask": onImages(imageAsk),
    "image-auto": onImages(imageAuto),
    "image-off": onImages(imageOff),
    "image-switch": onImages(imageSwitch),
    "image-remote": onImages(imageRemote),
  }

  async function run(): Promise<void> {
    const report: Report = { hook: E2E_MARKER, url: location.href, events }
    try {
      if (!root()) throw new Error("no message body")
      const scenario = String(await send({ e2e: "scenario" }))
      report.scenario = scenario
      if (!scenarios[scenario]) throw new Error(`no scenario "${scenario}" for a message`)
      await scenarios[scenario](report)
    } catch (error) {
      report.error = error instanceof Error ? `${error.message}\n${error.stack}` : String(error)
    }
    await send({ e2e: "report", report })
  }

  return {
    attach(next) {
      if (!next.contentScript) return
      parts = next
      started = performance.now()
      void send({ e2e: "log", message: `content script on ${location.href}` })
      void next.ready.then(run)
    },
    state(state) {
      last = state
    },
    push(msg) {
      if (!parts) return
      if (msg.type === "settings") settings = msg.settings
      if (msg.type !== "tier") return
      const body = root()
      events.push({
        phase,
        id: msg.id,
        tier: msg.tier as Tier,
        ok: msg.result.ok,
        text: msg.result.ok ? msg.result.text : msg.result.error,
        at: Math.round(performance.now() - started),
        shown: body ? snapshot(body) : [],
      })
    },
  }
}
