/**
 * "Usage and limits": how much each online service was used in a period, by model, what that costs at the prices the
 * user enters, and the monthly limits. The counts are those of the background script (shared/usage.ts) and follow
 * them. While a field of the list has the focus, its numbers change, not its rows.
 */

import { h, setTitle } from "../shared/dom"
import { getI18n, type MessageKey, t } from "../shared/i18n"
import { send } from "../shared/messages"
import { $, fillSelect } from "../shared/page"
import { PROVIDER_PRESETS, type ProviderPreset, providerDisplayName } from "../shared/providers"
import { isOnlineService, type ModelPrice, type ProviderConfig, resolveProvider } from "../shared/settings"
import { costOf, dayOf, isCharged, LIMIT_WARNING, monthOf, usageByModel, type UsageLog, usageModel, usedThisMonth } from "../shared/usage"
import { followUsage } from "../shared/usage-store"
import { PRICE_PAGES } from "../shared/vision"
import type { SettingsSession } from "./session"

/** The decimal places of a cost: a message costs a fraction of a cent. */
const COST_DIGITS = 4

export class UsageSection {
  private log: UsageLog = {}
  /** The period on screen: "today", a month, or "" for all time. */
  private period = monthOf(new Date())
  /** The language, the periods, the services and the models the section was last built for. */
  private built = ""
  /** Draw the numbers and the fields of the list again. */
  private draws: (() => void)[] = []

  constructor(private readonly session: SettingsSession) {
    const period = $<HTMLSelectElement>("usagePeriod")
    period.addEventListener("change", () => {
      this.period = period.value
      this.refresh()
    })
    const ask = (asking: boolean) => {
      $("usageResetAsk").hidden = !asking
      $(asking ? "usageResetCancel" : "usageReset").focus()
    }
    $("usageReset").addEventListener("click", () => ask(true))
    $("usageResetCancel").addEventListener("click", () => ask(false))
    $("usageResetConfirm").addEventListener("click", () => {
      ask(false)
      void send({ type: "resetUsage" }).catch(() => {})
    })
    session.onRemote(() => this.refresh())
    void followUsage((log) => {
      this.log = log
      this.refresh()
    })
  }

  /** How much the service was used in the period on screen, by model. */
  private used(id: string) {
    return usageByModel(this.log, id, this.period === "today" ? dayOf(new Date()) : this.period)
  }

  /** The model the service uses now. */
  private current(id: string): string {
    return usageModel(resolveProvider(this.session.settings, id))
  }

  /** The services used in the period and the added ones that charge, with the models used and, of an added one, the model it uses now. */
  private services(): [ProviderPreset, string[]][] {
    const services = PROVIDER_PRESETS.filter((p) => isOnlineService(p.id)).map((p): [ProviderPreset, string[]] => {
      const current = this.current(p.id)
      const added = this.session.provider(p.id).enabled && isCharged(p.id, current) ? [current] : []
      return [p, [...new Set([...added, ...Object.keys(this.used(p.id))])]]
    })
    return services.filter(([, models]) => models.length > 0)
  }

  /** Draws the section again; its rows only when they changed and none of their fields has the focus. */
  refresh(): void {
    const { lang } = getI18n()
    const month = monthOf(new Date())
    const months = [...new Set([month, ...Object.keys(this.log).map((period) => period.slice(0, 7))])].sort().reverse()
    // The month on screen is gone after a reset.
    if (!["today", "", ...months].includes(this.period)) this.period = month
    const services = this.services()
    const build = JSON.stringify([lang, months, this.period, services.map(([{ id }, models]) => [id, models])])
    if (build !== this.built && !$("usageList").contains(document.activeElement)) {
      this.built = build
      this.draws = []
      const name = (month: string) => new Date(`${month}-01T00:00`).toLocaleDateString(lang, { year: "numeric", month: "long" })
      fillSelect($<HTMLSelectElement>("usagePeriod"), [new Option(t("usageToday"), "today"), ...months.map((month) => new Option(name(month), month)), new Option(t("usageAllTime"), "")], this.period)
      $("usageList").replaceChildren(...(services.length > 0 ? services.map(([p, models]) => this.service(p, models)) : [h("li", { className: "hint", text: t("usageNone") })]))
    }
    for (const draw of this.draws) draw()
  }

  /** A cell whose text follows the record and the settings. */
  private cell(text: () => string): HTMLElement {
    const el = h("span")
    this.draws.push(() => (el.textContent = text()))
    return el
  }

  /** A number field; empty stands for undefined. What is no number, or one below 0, changes nothing: the field shows its value again once it is left. */
  private field(get: () => number | undefined, set: (value: number | undefined) => void): HTMLInputElement {
    const input = h("input", { type: "number", min: "0", step: "any" })
    const show = () => void (input.value = String(get() ?? ""))
    this.draws.push(() => {
      if (document.activeElement !== input) show()
    })
    input.addEventListener("change", () => {
      if (!input.validity.valid) return
      set(input.value === "" ? undefined : Number(input.value))
      this.session.save()
      this.refresh()
    })
    input.addEventListener("blur", show)
    return input
  }

  /** The price of a model for its input or its output; a price of 0 is one, two empty fields are none. */
  private price(cfg: ProviderConfig, model: string, side: keyof ModelPrice, title: string): HTMLInputElement {
    const input = this.field(
      () => cfg.prices?.[model]?.[side],
      (value) => {
        const prices = (cfg.prices ??= {})
        const price = { ...(prices[model] ?? { input: 0, output: 0 }), [side]: value ?? 0 }
        if (value === undefined && price.input + price.output === 0) delete prices[model]
        else prices[model] = price
      },
    )
    input.title = t("tipUsagePrice")
    input.setAttribute("aria-label", model ? `${title}: ${model}` : title)
    return input
  }

  /** A monthly limit with what is used of it. */
  private limit(cfg: ProviderConfig, key: "monthlyAmount" | "monthlyCost", label: MessageKey, used: () => number, digits?: number): HTMLElement {
    const input = this.field(
      () => cfg[key],
      (value) => {
        if (value) cfg[key] = value
        else delete cfg[key]
      },
    )
    const state = h("span")
    this.draws.push(() => {
      const [now, limit] = [used(), cfg[key] ?? Infinity]
      state.textContent = t("usageThisMonth", [getI18n().number(now, digits)])
      state.className = now >= limit ? "hint reached" : now >= limit * LIMIT_WARNING ? "hint near" : "hint"
    })
    const el = h("label", {}, h("span", { text: t(label) }), input, state)
    setTitle(el, t("tipUsageLimit"))
    return el
  }

  /** The table of a service, a row for each of `models`; for a service that charges also the prices, the cost and the limits. */
  private service(p: ProviderPreset, models: string[]): HTMLElement {
    const { id } = p
    const cfg = this.session.provider(id)
    const ai = p.kind === "llm"
    const charged = models.some((model) => isCharged(id, model))
    /** Microsoft Translator used with the key of the user: a row for each of its two interfaces. */
    const interfaces = !ai && models.some(Boolean)
    type Cell = (model: string, title: string) => HTMLElement
    const count = (i: number): Cell => (model) => this.cell(() => getI18n().number(this.used(id)[model]?.[i] ?? 0))
    const price = (side: keyof ModelPrice): Cell => (model, title) => (isCharged(id, model) ? this.price(cfg, model, side, title) : h("span", { text: "–" }))
    const cost: Cell = (model) => this.cell(() => (cfg.prices?.[model] ? getI18n().number(costOf(this.used(id)[model], cfg.prices[model]), COST_DIGITS) : "–"))
    const columns = (
      [
        [ai, "labelModel", (model) => h("span", { text: model })],
        [interfaces, "microsoftModeLabel", (model) => h("span", { text: model || t("microsoftModeFree") })],
        [true, "usageRequests", count(0)],
        [true, ai ? "usageInput" : "usageCharacters", count(1)],
        [ai, "usageOutput", count(2)],
        [charged, ai ? "usagePriceInput" : "usagePriceCharacters", price("input")],
        [charged && ai, "usagePriceOutput", price("output")],
        [charged, "usageCost", cost],
      ] as [boolean, MessageKey, Cell][]
    ).flatMap(([shown, title, cell]) => (shown ? [[t(title), cell] as const] : []))
    const table = h(
      "table",
      {},
      h("thead", {}, h("tr", {}, ...columns.map(([title]) => h("th", { scope: "col", text: title })))),
      h("tbody", {}, ...models.map((model) => h("tr", {}, ...columns.map(([title, cell]) => h("td", {}, cell(model, title)))))),
    )
    const page = PRICE_PAGES[id]
    const title = h("div", { className: "row" }, h("h3", { text: interfaces ? p.name : providerDisplayName(p) }), page ? h("a", { href: page, target: "_blank", rel: "noopener", text: t("linkPrices"), title: t("tipPrices") }) : null)
    if (!charged) return h("li", {}, title, table)

    const used = () => usedThisMonth(cfg, this.log, id, new Date())
    const unpriced = h("div", { className: "field-warning" })
    this.draws.push(() => {
      const inUse = new Set([this.current(id), ...Object.keys(usageByModel(this.log, id, monthOf(new Date())))])
      const without = [...inUse].filter((model) => isCharged(id, model) && !cfg.prices?.[model])
      unpriced.hidden = !cfg.monthlyCost || without.length === 0
      unpriced.textContent = t("usageUnpriced", [getI18n().list(without.map((model) => model || providerDisplayName(p)))])
    })
    const limits = h(
      "div",
      { className: "grid" },
      this.limit(cfg, "monthlyAmount", ai ? "labelLimitTokens" : "labelLimitCharacters", () => used().amount),
      this.limit(cfg, "monthlyCost", "labelLimitCost", () => used().cost, COST_DIGITS),
    )
    return h("li", {}, title, table, limits, unpriced)
  }
}
