/**
 * Translation state of one displayed message.
 *
 * start(): find paragraphs, drop those already in the target language, ask
 * the background for each translation (the background merges them into
 * batches) and render results as they arrive. Every paragraph is requested
 * from all enabled tiers at once (dictionary, machine translation, AI); each
 * tier answers on its own. The highest tier that has answered is shown: a
 * lower tier as a provisional translation, the highest enabled tier as the
 * final one. When the highest tier fails, the best lower result stays with
 * the reason; only when every tier fails is the paragraph marked as failed.
 * In precise mode the message text is registered with the background as
 * context first.
 * stop(): remove every inserted node and restore the original DOM.
 * Settings changes while active: a new language or precise switch starts
 * again (the background cache answers what it already knows); a tier whose
 * service or prompt changed, for example the AI tier after a new display
 * mode, is requested again while the other tiers keep their results.
 * Results are kept for the message on screen, so showing it again asks
 * nothing; they are forgotten when dictionary packs or offline models change.
 * retranslate(): forget those results and translate the message again from
 * the start in the same display mode, with every request marked to pass the
 * background's cache (and, in precise mode, its analysis of the message).
 * restore(): show the translation again that the user left on screen, when
 * the cache has the result of the highest tier for every paragraph; nothing
 * is sent, and otherwise the message stays as it is.
 * A paragraph that an offline tier could not translate for lack of a
 * dictionary pack or offline model is reported to the notice (notice.ts).
 * Before the text of the message first goes to an online service the user
 * has not allowed yet, start() asks through the consent panel (consent.ts)
 * and translates nothing until the user allows it; this holds for automatic
 * translation and retranslation as well.
 * A final translation of the AI tier shows its Markdown rendered while the
 * Markdown switch is on (shared/markdown.ts). Every other result, the
 * provisional ones included, is shown as text. The results keep the text as
 * the service returned it, so a change of the switch only renders again.
 * While the AI tier waits for the user (PublicSettings.aiOnDemand), a message
 * is translated with the lower tiers alone until refine() adds the AI tier.
 * The images of the message (images.ts) start with the translation and stop
 * with it. A new display mode or Markdown switch leaves them alone, a change
 * of their own settings draws them again: a result the new settings still
 * give comes from memory or the cache, any other is asked for. A
 * retranslation asks for all of them again.
 */

import type { ConsentNeed, TextUse } from "../shared/consent"
import type { MissingData } from "../shared/errors"
import { t } from "../shared/i18n"
import { isInTargetLanguage, type LanguageDetector } from "../shared/lang-detect"
import { createMailContext, type MailContext } from "../shared/mail-context"
import type { TabState, TranslateRequest, TranslateResponse } from "../shared/messages"
import { getPreset, type Tier, TIER_NAME_KEYS, tierOf, TIERS } from "../shared/providers"
import type { PublicSettings } from "../shared/settings"
import { MessageConsent } from "./consent"
import type { ImageTranslator } from "./images"
import { type Collected, collectParagraphs, extractText, STYLE_ID, type Unit } from "./paragraphs"
import { Renderer, styleVars, type TranslationMark } from "./render"
import { hasTranslatableText } from "../shared/text"

export interface ControllerDeps {
  root: () => HTMLElement | null
  /** Ask the given tiers; each result comes through onTier, the promise settles when the request is complete. */
  translate: (request: TranslateRequest, onTier: (tier: Tier, result: TranslateResponse) => void) => Promise<void>
  /** Precise mode: register the message with the background before its paragraphs are requested; bypassCache for a retranslation. */
  setContext?: (context: MailContext, bypassCache: boolean) => void
  detect?: LanguageDetector
  report?: (state: Omit<TabState, "connected">) => void
  /** Told when a translation starts and when every paragraph has its answers, of each paragraph without a dictionary pack or offline model, and when the translation stops. */
  notice?: { begin(): void; add(missing: MissingData): void; end(): void; clear(again?: boolean): void }
  /**
   * Asks the user before message text first goes to the online services `needs`; resolves true once they are allowed
   * (and recorded by the background script). `focus`: the user asked for the translation, the panel takes the focus.
   * Without it nothing is asked: the extension pages translate their own sample.
   */
  consent?: { ask(needs: ConsentNeed[], use: TextUse, focus: boolean): Promise<boolean>; clear(): void }
  /** The services allowed in the consent panel of this message; the summary of the message shares it. */
  allowed?: MessageConsent
  /** The text of the images of the message; the content script only. */
  images?: Pick<ImageTranslator, "start" | "update" | "stop">
}

/** What one tier has for one paragraph. */
type TierState = { status: "pending" } | { status: "ok"; text: string } | { status: "error"; error: string }

/** What a paragraph shows. */
type View =
  | { kind: "loading" }
  | { kind: "done"; text: string; tier: Tier }
  /** A lower tier while the highest one runs. */
  | { kind: "provisional"; text: string; tier: Tier }
  /** A lower tier after the highest one failed. */
  | { kind: "fallback"; text: string; error: string }
  | { kind: "error"; error: string }

/** Progress goes to the background at most this often; the last state always follows. */
const REPORT_INTERVAL_MS = 100
/** A tier whose service, model or prompt changed is asked again once the settings stayed the same this long. */
export const SETTLE_MS = 1500

/** Why a request got no answer: the message of what was thrown, else "Unknown error". The background script describes the errors of the services itself. */
const failure = (error?: unknown): string => (error instanceof Error && error.message.trim()) || t("errUnknown")

/** The focus on `el`, a paragraph of the message, until it leaves: focusable for that time only. */
function holdFocus(el: HTMLElement): void {
  if (!el.hasAttribute("tabindex")) {
    el.setAttribute("tabindex", "-1")
    el.addEventListener("blur", () => el.removeAttribute("tabindex"), { once: true })
  }
  el.focus({ preventScroll: true })
}

/** Where a translation comes from when it is not the first of the message: a retranslation, whose requests pass every cache, or the cache alone (restore()). */
type Origin = "again" | "restored"

/** A translation on screen, from its start to its stop. */
interface Run {
  origin?: Origin
  collected: Collected
  /** The position of each collected unit in the message, for the context of precise mode. */
  positions: Map<Unit, number>
  /** The paragraphs to translate, once the languages are detected. */
  units: Unit[]
  context: MailContext | null
  results: Map<Unit, Partial<Record<Tier, TierState>>>
  renderer: Renderer
  lastError: string
  /** The settings the results on screen were asked with. */
  asked: PublicSettings
}

export class TranslationController {
  private run: Run | null = null
  /** Counts the starts and stops. */
  private session = 0
  private settings: PublicSettings | null = null
  /** The AI tier was asked for this message, by refine() or because it did not wait; it stays so while the message is displayed. */
  private refined = false
  /** The language the user reads that kept the message from being translated automatically. */
  private readable = ""
  /** Results already received, keyed by tier signature + languages + text. */
  private memo = new Map<string, string>()
  /** Online services allowed in the consent panel of this message, before the settings that record them arrive. */
  private readonly allowed: MessageConsent
  private reportTimer: ReturnType<typeof setTimeout> | null = null
  private reportPending = false
  /** The request of new results while the settings change. */
  private settleTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: ControllerDeps) {
    this.allowed = deps.allowed ?? new MessageConsent()
  }

  get active(): boolean {
    return this.run !== null
  }

  /** The translation on screen came back by itself (restore()): its images and the automatic summary ask no service. */
  get restored(): boolean {
    return this.run?.origin === "restored"
  }

  /** The tiers that translate the message, lowest first. */
  private tiers(): Tier[] {
    const s = this.settings
    return s?.aiOnDemand && !this.refined ? s.tiers.filter((tier) => tier !== "ai") : (s?.tiers ?? [])
  }

  /** Send the state now, or once the interval since the last report has passed. */
  private report(): void {
    if (this.reportTimer) {
      this.reportPending = true
      return
    }
    this.sendReport()
    this.reportTimer = setTimeout(() => {
      this.reportTimer = null
      if (this.reportPending) {
        this.reportPending = false
        this.report()
      }
    }, REPORT_INTERVAL_MS)
  }

  private sendReport(): void {
    const count = { done: 0, provisional: 0, failed: 0 }
    const { run } = this
    for (const unit of run?.results.keys() ?? []) {
      const view = this.view(unit)
      if (view.kind === "done") count.done++
      else if (view.kind === "provisional") count.provisional++
      else if (view.kind !== "loading") count.failed++
    }
    this.deps.report?.({
      active: run !== null,
      total: run?.units.length ?? 0,
      ...count,
      ...(count.failed > 0 && run?.lastError ? { lastError: run.lastError } : {}),
      ...(run?.units.length && this.settings?.aiOnDemand && !this.refined ? { refinable: true } : {}),
      ...(!run && this.readable ? { readable: this.readable } : {}),
    })
  }

  /** Apply new settings. Returns a promise that settles when re-rendering is scheduled. */
  async updateSettings(next: PublicSettings): Promise<void> {
    const prev = this.settings
    this.settings = next
    // A service asked for anew (its host changed, or the user took the consent back) is asked for again in this message.
    this.allowed.follow(prev?.consent ?? [], next.consent)
    this.applyStyleVars()
    const { run } = this
    if (!run || !prev) return
    if (prev.targetLang !== next.targetLang || prev.sourceLang !== next.sourceLang || prev.precise !== next.precise) return this.restart()
    // The AI tier waits no longer.
    if (prev.aiOnDemand && !next.aiOnDemand && !this.refined) return this.restart()
    const changed = TIERS.filter((tier) => prev.signatures[tier] !== next.signatures[tier])
    // A tier now uses an online service the user has not allowed yet: translate again from the start, which asks first.
    if (changed.length > 0 && this.consentNeeds(next).length > 0) return this.restart()
    this.deps.images?.update(next.image)
    if (prev.mode !== next.mode || prev.style.preset !== next.style.preset || prev.renderMarkdown !== next.renderMarkdown) this.rerender()
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = null
    // A new display mode asks at once; a prompt, model, endpoint or key edited on the settings page once it stays.
    if (prev.mode !== next.mode) return this.askChanged()
    if (TIERS.some((tier) => run.asked.signatures[tier] !== next.signatures[tier]) || run.asked.credentials !== next.credentials) {
      this.settleTimer = setTimeout(() => void this.askChanged(), SETTLE_MS)
    }
  }

  /** Ask the tiers whose service or prompt changed since their results were asked for; after a new key, the tiers that failed. */
  private async askChanged(): Promise<void> {
    this.settleTimer = null
    const s = this.settings!
    const run = this.run!
    const changed = TIERS.filter((tier) => run.asked.signatures[tier] !== s.signatures[tier])
    const retry = run.asked.credentials !== s.credentials
    run.asked = s
    for (const state of run.results.values()) for (const tier of changed) delete state[tier]
    if (retry) for (const state of run.results.values()) for (const tier of TIERS) if (state[tier]?.status === "error") delete state[tier]
    if (changed.length === 0 && !retry) return
    if (changed.length > 0) this.rerender()
    this.report()
    await Promise.all(run.units.map((unit) => this.translateUnit(unit, run)))
  }

  /**
   * The text of the message as precise translation registers it
   * (MailContext.text), for its summary: of the paragraphs found when the
   * translation started, else of those found now, whose DOM is put back at once.
   */
  messageText(): string {
    const root = this.deps.root()
    if (!root) return ""
    const collected = this.run?.collected ?? collectParagraphs(root)
    const text = createMailContext(collected.units.map((unit) => unit.text), []).text
    if (collected !== this.run?.collected) collected.restore()
    return text
  }

  /** Dictionary packs or offline models changed: the results kept from before are not shown again. */
  forgetResults(): void {
    this.memo.clear()
  }

  /** Decide on auto-translation for a freshly displayed message. */
  async maybeAutoStart(): Promise<boolean> {
    const s = this.settings
    const root = this.deps.root()
    if (!s?.autoTranslate || this.active || !root) return false
    const sample = extractText(root).slice(0, 4000)
    if (!hasTranslatableText(sample)) return false
    if (await isInTargetLanguage(sample, s.targetLang, this.deps.detect, s.sourceLang)) return false
    for (const lang of s.readLanguages) {
      // Without the source language of the settings: a text the detector cannot place is translated.
      if (!(await isInTargetLanguage(sample, lang, this.deps.detect))) continue
      this.readable = lang
      this.report()
      return false
    }
    await this.start()
    return true
  }

  /** Translate the message on screen again, past every cache; nothing happens while it is not translated. */
  async retranslate(): Promise<void> {
    if (!this.active) return
    this.memo.clear()
    await this.restart(true)
  }

  /** Ask the AI tier for the message as well, which waited for it (PublicSettings.aiOnDemand). */
  async refine(): Promise<void> {
    const { run, settings: s } = this
    if (!run || !s?.aiOnDemand || this.refined) return
    const needs = this.consentNeeds(s, true)
    if (needs.length > 0 && !(await this.consented(s, needs, true, true))) return
    // Stopped or refined while the panel was open.
    if (run !== this.run || this.refined) return
    this.refined = true
    await Promise.all(run.units.map((unit) => this.translateUnit(unit, run)))
  }

  /** Translate again from the start; `again`: a retranslation. The badge and the popup hear of the stop in between only when a consent panel asks first. */
  private async restart(again = false): Promise<void> {
    this.clear(again)
    const started = this.start(again ? { origin: "again", byUser: true } : {})
    if (!this.active) this.report()
    await started
  }

  async toggle(): Promise<void> {
    if (this.active) this.stop()
    else await this.start({ byUser: true })
  }

  /** The online services of `s` that still need the user's consent; the one of the AI tier once the tier translates (`refined`). */
  private consentNeeds(s: PublicSettings, refined = this.refined): ConsentNeed[] {
    const waits = (need: ConsentNeed) => s.aiOnDemand && !refined && tierOf(getPreset(need.id)!) === "ai"
    return this.deps.consent ? s.consent.filter((need) => !this.allowed.allows(need) && !waits(need)) : []
  }

  /** The settings to translate with once the user allowed the online services `needs`; null when the user declined or the settings changed meanwhile. */
  private async consented(s: PublicSettings, needs: ConsentNeed[], byUser: boolean, refined = this.refined): Promise<PublicSettings | null> {
    if (!(await this.deps.consent!.ask(needs, s.precise && (refined || !s.aiOnDemand) ? "message" : "paragraphs", byUser))) return null
    for (const need of needs) this.allowed.allow(need)
    // The settings may have changed while the panel was open.
    const now = this.settings!
    return this.consentNeeds(now, refined).length > 0 ? null : now
  }

  /** `byUser`: a command of the user, not automatic translation or new settings; a consent panel then takes the focus. */
  async start({ byUser = false, origin }: { byUser?: boolean; origin?: Origin } = {}): Promise<void> {
    if (this.active || !this.settings || !this.deps.root()) return
    const needs = this.consentNeeds(this.settings)
    // Without a question the translation starts at once.
    const s = needs.length === 0 ? this.settings : await this.consented(this.settings, needs, byUser)
    // Two starts that waited for the same panel resume one after the other: the second finds the message started.
    if (!s || this.active) return
    const root = this.deps.root()
    if (!root) return
    this.session++
    this.readable = ""
    if (s.tiers.includes("ai") && !s.aiOnDemand) this.refined = true
    const collected = collectParagraphs(root)
    const all = collected.units
    const run: Run = {
      origin,
      collected,
      positions: new Map(all.map((unit, i) => [unit, i])),
      units: [],
      context: null,
      results: new Map(),
      renderer: new Renderer(root.ownerDocument),
      lastError: "",
      asked: s,
    }
    this.run = run
    run.renderer.stylePreset = s.style.preset
    this.applyStyleVars()

    const targets = await this.toTranslate(all, s)
    // Stopped or restarted while the language was detected.
    if (run !== this.run) return
    run.units = targets.map((i) => all[i])
    this.deps.notice?.begin()
    const fresh = origin === "again"
    if (s.precise && targets.length > 0) run.context = this.register(all, targets, fresh)
    // The settings of the images may have changed while the language was detected; a change of the others started again.
    this.deps.images?.start({ settings: this.settings!.image, targetLang: s.targetLang, units: all, ...(run.context ? { context: run.context.id } : {}), ...(fresh ? { fresh } : {}), ...(this.restored ? { restored: true } : {}) })
    this.report()
    await Promise.all(run.units.map((unit) => this.translateUnit(unit, run)))
    if (run === this.run) this.deps.notice?.end()
  }

  /** The positions of the paragraphs that are not in the target language already. */
  private async toTranslate(units: Unit[], s: PublicSettings): Promise<number[]> {
    const inTarget = await Promise.all(units.map((unit) => isInTargetLanguage(unit.text, s.targetLang, this.deps.detect, s.sourceLang)))
    return units.flatMap((_, i) => (inTarget[i] ? [] : [i]))
  }

  /** Precise mode: the message as context, known to the background before its paragraphs are requested. */
  private register(units: Unit[], targets: number[], bypassCache: boolean): MailContext {
    const context = createMailContext(units.map((u) => u.text), targets)
    this.deps.setContext?.(context, bypassCache)
    return context
  }

  /** Show the translation again from the cache, all of it or nothing. */
  async restore(): Promise<void> {
    const s = this.settings
    const root = this.deps.root()
    if (this.active || !s || !root || this.consentNeeds(s).length > 0) return
    const session = this.session
    const collected = collectParagraphs(root)
    collected.restore()
    const { units } = collected
    const targets = await this.toTranslate(units, s)
    if (targets.length === 0) return
    const context = s.precise ? this.register(units, targets, false) : null
    // An AI tier that waits for the user has its results when the message was refined; else the lower tiers have theirs.
    for (const top of new Set([s.tiers.at(-1)!, this.tiers().at(-1)!])) {
      const found = new Map<string, string>()
      await Promise.all(
        targets.map((index) => {
          const { text } = units[index]
          const request = { text, sourceLang: s.sourceLang, targetLang: s.targetLang, tiers: [top], ...(context ? { context: { id: context.id, index } } : {}), cachedOnly: true }
          return this.deps.translate(request, (_, result) => void (result.ok && found.set(text, result.text)))
        }),
      )
      // The user or new settings came first.
      if (session !== this.session || s !== this.settings) return
      if (targets.some((i) => !found.has(units[i].text))) continue
      for (const [text, translation] of found) this.memo.set(this.memoKey(top, text), translation)
      if (top === "ai") this.refined = true
      return this.start({ origin: "restored" })
    }
  }

  stop(): void {
    this.clear()
    this.report()
  }

  /** Put the message back as it was; `again`: a retranslation follows. */
  private clear(again = false): void {
    this.reportPending = false
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = null
    this.deps.consent?.clear()
    this.deps.images?.stop()
    this.session++
    this.run?.renderer.clearAll()
    this.run?.collected.restore()
    this.run = null
    this.deps.notice?.clear(again)
    this.deps.root()?.ownerDocument.getElementById(STYLE_ID)?.remove()
  }

  private memoKey(tier: Tier, text: string): string {
    const s = this.settings!
    return `${s.signatures[tier]}|${s.sourceLang}>${s.targetLang}|${text}`
  }

  private request({ positions, context, origin }: Run, unit: Unit, tiers: Tier[]): TranslateRequest {
    const s = this.settings!
    const index = positions.get(unit) ?? -1
    return {
      text: unit.text,
      sourceLang: s.sourceLang,
      targetLang: s.targetLang,
      tiers,
      ...(context && index >= 0 ? { context: { id: context.id, index } } : {}),
      ...(origin === "again" ? { bypassCache: true } : {}),
    }
  }

  /** Request the enabled tiers that have no result yet; none when the highest tier has its translation. */
  private async translateUnit(unit: Unit, run: Run): Promise<void> {
    const s = this.settings!
    let state = run.results.get(unit)
    if (!state) run.results.set(unit, (state = {}))
    const tiers = this.tiers()
    const missing = tiers.filter((tier) => !state[tier])
    for (const tier of missing) {
      const known = this.memo.get(this.memoKey(tier, unit.text))
      if (known !== undefined) state[tier] = { status: "ok", text: known }
    }
    const wanted = state[tiers.at(-1)!]?.status === "ok" ? [] : missing.filter((tier) => !state[tier])
    for (const tier of wanted) state[tier] = { status: "pending" }
    this.renderResult(unit)
    this.report()
    if (wanted.length === 0) return

    const signatures = Object.fromEntries(wanted.map((tier) => [tier, s.signatures[tier]]))
    /** Whether a result for `tier` still belongs to what is on screen. */
    const current = (tier: Tier) => run === this.run && this.settings?.signatures[tier] === signatures[tier] && run.results.get(unit) === state
    const receive = (tier: Tier, res: TranslateResponse) => {
      if (!current(tier)) return
      // Never show an empty reason, whatever the background sent.
      if (!res || (!res.ok && !res.error?.trim())) res = { ok: false, error: failure() }
      if (res.ok) {
        state[tier] = { status: "ok", text: res.text }
        this.memo.set(this.memoKey(tier, unit.text), res.text)
      } else {
        state[tier] = { status: "error", error: res.error }
        if (tier === this.tiers().at(-1)) run.lastError = res.error
        if (res.missing) this.deps.notice?.add(res.missing)
      }
      this.renderResult(unit)
      this.report()
    }
    try {
      await this.deps.translate(this.request(run, unit, wanted), receive)
    } catch (error) {
      for (const tier of wanted) if (state[tier]?.status === "pending") receive(tier, { ok: false, error: failure(error) })
    }
    // Tiers without an answer were not asked, because the highest tier came from the cache.
    for (const tier of wanted) if (current(tier) && state[tier]?.status === "pending") delete state[tier]
    // No tier answered at all (the background could not read its settings, or newer ones left the tier out): the paragraph fails and can be retried.
    const top = wanted.at(-1)!
    if (current(top) && !this.tiers().some((tier) => state[tier])) {
      state[top] = { status: "error", error: failure() }
      if (top === this.tiers().at(-1)) run.lastError = state[top].error
    }
    if (run === this.run) {
      this.renderResult(unit)
      this.report()
    }
  }

  /** The highest tier with a translation wins; the highest enabled tier makes it final. */
  private view(unit: Unit): View {
    const tiers = this.tiers()
    const state = this.run?.results.get(unit) ?? {}
    const top = state[tiers.at(-1)!]
    const best = [...tiers].reverse().find((tier) => state[tier]?.status === "ok")
    if (best) {
      const text = (state[best] as { text: string }).text
      if (best === tiers.at(-1)) return { kind: "done", text, tier: best }
      return top?.status === "error" ? { kind: "fallback", text, error: top.error } : { kind: "provisional", text, tier: best }
    }
    if (tiers.some((tier) => state[tier]?.status === "pending")) return { kind: "loading" }
    const failed = [...tiers].reverse().find((tier) => state[tier]?.status === "error")
    return failed ? { kind: "error", error: (state[failed] as { error: string }).error } : { kind: "loading" }
  }

  /** Retry the tiers that failed; the others keep their results. The paragraph keeps the focus of its retry button, which goes. */
  private retry(unit: Unit): void {
    const run = this.run
    const state = run?.results.get(unit)
    if (!run || !state) return
    const focused = unit.el.contains(unit.el.ownerDocument.activeElement)
    for (const tier of TIERS) if (state[tier]?.status === "error") delete state[tier]
    void this.translateUnit(unit, run)
    if (focused) holdFocus(unit.el)
  }

  private renderResult(unit: Unit): void {
    const s = this.settings
    const renderer = this.run?.renderer
    if (!renderer || !s) return
    const view = this.view(unit)
    const retry = () => this.retry(unit)
    const topName = t(TIER_NAME_KEYS[this.tiers().at(-1)!])
    let mark: TranslationMark | undefined
    switch (view.kind) {
      case "loading":
        renderer.showLoading(unit, t("statusTranslating"))
        return
      case "error":
        renderer.showError(unit, view.error, t("statusFailed"), retry)
        return
      case "provisional":
        mark = { kind: "provisional", label: t(TIER_NAME_KEYS[view.tier]), title: t("statusProvisionalHint", [topName]) }
        break
      case "fallback":
        mark = { kind: "fallback", label: t("statusTierFailed", [topName]), title: view.error, onRetry: retry, retryHint: t("tipRetryTier") }
        break
    }
    // Identical output adds nothing in bilingual mode.
    if (view.text.trim() === unit.text.trim() || !view.text.trim()) {
      if (view.kind === "fallback") renderer.showError(unit, view.error, t("statusFailed"), retry)
      else if (view.kind === "provisional") renderer.showLoading(unit, t("statusTranslating"))
      else renderer.clear(unit)
      return
    }
    // Markdown only for a final AI translation with the switch on.
    const markdown = view.kind === "done" && view.tier === "ai" && s.renderMarkdown
    renderer.showTranslation(unit, view.text, s.mode, s.targetLang, mark, markdown ? "markdown" : "text")
  }

  private rerender(): void {
    if (!this.run || !this.settings) return
    this.run.renderer.stylePreset = this.settings.style.preset
    for (const unit of this.run.units) this.renderResult(unit)
  }

  private applyStyleVars(): void {
    const root = this.deps.root()
    const s = this.settings
    if (!root || !s || !this.active) return
    const doc = root.ownerDocument
    let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null
    if (!style) {
      style = doc.createElement("style")
      style.id = STYLE_ID
      ;(doc.head ?? doc.documentElement).appendChild(style)
    }
    style.textContent = `:root{${Object.entries(styleVars(s.style)).map(([name, value]) => `${name}:${value};`).join("")}}`
  }
}
