// @vitest-environment jsdom
/**
 * The usage and the models read from a service on the extension pages: the section "Usage and limits" of the settings
 * page (counts by period and model, prices, monthly limits, reset), "Read models" at the model fields of a service, of
 * the images and of the summary, and the line of the popup about a limit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ENGLISH } from "../src/shared/i18n"
import { type BackgroundRequest, IDLE_TAB_STATE, type ModelInfo } from "../src/shared/messages"
import { createDefaultSettings, emptyProviderConfig, type Settings } from "../src/shared/settings"
import { USAGE_KEY, type UsageLog } from "../src/shared/usage"
import { WELCOME_KEY } from "../src/welcome/steps"
import { localeText } from "./fixtures/locales"
import { flushSave, openPage } from "./fixtures/pages"
import { until, useFakeTimers } from "./helpers"

beforeEach(() => useFakeTimers(new Date(2026, 11, 29, 13, 5)))
afterEach(() => vi.useRealTimers())

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
/** A value typed into a field, or chosen in a selector, and committed. */
const enter = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  el.value = value
  for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }))
}

const LOG: UsageLog = {
  "2026-11": { "gemini|gemini-3.5-flash-lite": [2, 2000, 400] },
  "2026-12": { "openai|gpt-6-luna": [40, 1_000_000, 200_000], "google-free|": [9, 12_345, 0] },
  "2026-12-29": { "openai|gpt-6-luna": [2, 500_000, 0], "openai|gpt-6.1-terra": [1, 100, 50] },
}

/** OpenAI as the AI tier with gpt-6-luna, changed by `change`. */
function settings(change: (s: Settings) => void = () => {}): Settings {
  const s = createDefaultSettings("en")
  s.tiers.ai = "openai"
  s.providers.openai = { ...emptyProviderConfig(), enabled: true, apiKey: "sk-1" }
  change(s)
  return s
}

describe("Usage and limits on the settings page", () => {
  async function open(s: Settings, log: unknown = LOG, respond?: (req: BackgroundRequest) => unknown) {
    const page = await openPage("options", s, { stored: { [USAGE_KEY]: log }, respond })
    await until(() => expect($("usageList").children.length).toBeGreaterThan(0))
    return page
  }
  const items = () => Array.from($("usageList").querySelectorAll<HTMLElement>("li"))
  const names = () => items().map((li) => li.querySelector("h3")?.textContent)
  const item = (name: string) => items().find((li) => li.querySelector("h3")?.textContent === name)!
  /** The cells of a table; a field gives its value. */
  const rows = (li: HTMLElement) => Array.from(li.querySelectorAll("tbody tr"), (tr) => Array.from(tr.children, (td) => td.querySelector("input")?.value ?? td.textContent))
  const heads = (li: HTMLElement) => Array.from(li.querySelectorAll("th"), (th) => th.textContent)
  /** The field of a price ("input", "output") in row `row`, and the one of a limit with its line. */
  const price = (li: HTMLElement, side: "input" | "output", row = 0) => li.querySelectorAll("tbody tr")[row].querySelectorAll("input")[side === "input" ? 0 : 1]
  const limit = (li: HTMLElement, i: number) => {
    const label = li.querySelectorAll<HTMLElement>(".grid label")[i]
    const state = label.lastElementChild as HTMLElement
    return { input: label.querySelector("input")!, state: () => [state.textContent, state.className] }
  }
  const used = (n: string) => ENGLISH.t("usageThisMonth", [n])
  const period = (value: string) => enter($<HTMLSelectElement>("usagePeriod"), value)

  it("lists the services used this month by model, and the added ones that charge", async () => {
    await open(settings())
    expect(Array.from($<HTMLSelectElement>("usagePeriod").options, (o) => [o.value, o.textContent])).toEqual([
      ["today", ENGLISH.t("usageToday")],
      ["2026-12", "December 2026"],
      ["2026-11", "November 2026"],
      ["", ENGLISH.t("usageAllTime")],
    ])
    expect($<HTMLSelectElement>("usagePeriod").value).toBe("2026-12")
    expect(names()).toEqual(["Google Translate (free)", "OpenAI"])
    const [google, openai] = items()
    // A free route has neither prices nor limits.
    expect(heads(google)).toEqual(["usageRequests", "usageCharacters"].map((k) => ENGLISH.t(k as "usageRequests")))
    expect(rows(google)).toEqual([["9", "12,345"]])
    expect(google.querySelector("input")).toBeNull()
    expect(heads(openai)).toEqual((["labelModel", "usageRequests", "usageInput", "usageOutput", "usagePriceInput", "usagePriceOutput", "usageCost"] as const).map((k) => ENGLISH.t(k)))
    expect(rows(openai)).toEqual([
      ["gpt-6-luna", "42", "1,500,000", "200,000", "", "", "–"],
      ["gpt-6.1-terra", "1", "100", "50", "", "", "–"],
    ])
    expect(openai.querySelector("a")!.title).toBe(ENGLISH.t("tipPrices"))
  })

  it("shows today, another month and all time; an added service that charges stays with its model", async () => {
    await open(settings())
    period("today")
    expect(names()).toEqual(["OpenAI"])
    expect(rows(items()[0]).map((row) => row.slice(0, 2))).toEqual([["gpt-6-luna", "2"], ["gpt-6.1-terra", "1"]])
    period("2026-11")
    expect(names()).toEqual(["OpenAI", "Google Gemini"])
    expect(rows(item("OpenAI"))).toEqual([["gpt-6-luna", "0", "0", "0", "", "", "–"]])
    period("")
    expect(names()).toHaveLength(3)
  })

  it("says when no online service was used", async () => {
    await open(createDefaultSettings("en"), {})
    expect($("usageList").textContent).toBe(ENGLISH.t("usageNone"))
  })

  it("works out the cost at the prices of the user, for each period; an emptied price is none, 0 is one", async () => {
    const page = await open(settings())
    enter(price(item("OpenAI"), "input"), "0.4")
    enter(price(item("OpenAI"), "output"), "2")
    expect(rows(item("OpenAI"))[0].at(-1)).toBe("1")
    expect(price(item("OpenAI"), "input").title).toBe(ENGLISH.t("tipUsagePrice"))
    expect(price(item("OpenAI"), "output", 1).getAttribute("aria-label")).toBe(`${ENGLISH.t("usagePriceOutput")}: gpt-6.1-terra`)
    enter(price(item("OpenAI"), "input", 1), "0")
    expect(rows(item("OpenAI"))[1].slice(4)).toEqual(["0", "0", "0"])
    await flushSave()
    expect(page.stored().providers.openai.prices).toEqual({ "gpt-6-luna": { input: 0.4, output: 2 }, "gpt-6.1-terra": { input: 0, output: 0 } })
    period("today")
    expect(rows(item("OpenAI"))[0].at(-1)).toBe("0.2")
    enter(price(item("OpenAI"), "input", 1), "")
    expect(rows(item("OpenAI"))[1].slice(4)).toEqual(["", "", "–"])
    // One of two prices emptied: the other one stays.
    enter(price(item("OpenAI"), "input"), "")
    expect(rows(item("OpenAI"))[0].slice(4)).toEqual(["0", "2", "0"])
    await flushSave()
    expect(page.stored().providers.openai.prices).toEqual({ "gpt-6-luna": { input: 0, output: 2 } })
  })

  it("stores the monthly limits, says how much of them is used and points out a limit that is near or reached", async () => {
    const page = await open(settings((s) => (s.providers.openai.prices = { "gpt-6-luna": { input: 0.4, output: 2 } })))
    const [amount, cost] = [0, 1].map((i) => limit(item("OpenAI"), i))
    expect(Array.from(item("OpenAI").querySelectorAll(".grid label"), (l) => [l.firstChild!.textContent, (l as HTMLElement).title])).toEqual([
      [ENGLISH.t("labelLimitTokens"), ENGLISH.t("tipUsageLimit")],
      [ENGLISH.t("labelLimitCost"), ENGLISH.t("tipUsageLimit")],
    ])
    expect([amount.state(), cost.state()]).toEqual([[used("1,700,150"), "hint"], [used("1"), "hint"]])
    const warning = item("OpenAI").querySelector<HTMLElement>(".field-warning")!
    expect(warning.hidden).toBe(true)
    enter(amount.input, "2000000")
    enter(cost.input, "1")
    expect([amount.state()[1], cost.state()[1]]).toEqual(["hint near", "hint reached"])
    // The second model has no price, so its use does not count towards the cost.
    expect([warning.hidden, warning.textContent]).toEqual([false, ENGLISH.t("usageUnpriced", ["gpt-6.1-terra"])])
    await flushSave()
    expect(page.stored().providers.openai).toMatchObject({ monthlyAmount: 2_000_000, monthlyCost: 1 })
    // Another period on screen changes nothing about the month.
    period("today")
    expect(limit(item("OpenAI"), 0).state()).toEqual([used("1,700,150"), "hint near"])
    // 0 is none, as an empty field.
    enter(limit(item("OpenAI"), 0).input, "0")
    enter(limit(item("OpenAI"), 1).input, "")
    await flushSave()
    expect(Object.keys(page.stored().providers.openai)).not.toContain("monthlyAmount")
    expect(Object.keys(page.stored().providers.openai)).not.toContain("monthlyCost")
    expect(limit(item("OpenAI"), 0).input.value).toBe("")
  })

  it("keeps a limit and a price when what is typed over them is no number, and shows them again once the field is left", async () => {
    const before = { monthlyCost: 5, prices: { "gpt-6-luna": { input: 0.4, output: 2 } } }
    const page = await open(settings((s) => void Object.assign(s.providers.openai, before)))
    // "10$": the browser then reports no value and a bad input, which jsdom does not know.
    const mistype = (input: HTMLInputElement) => {
      input.focus()
      Object.defineProperty(input, "validity", { configurable: true, value: { valid: false, badInput: true } })
      enter(input, "")
      input.blur()
    }
    const [cost, output] = [limit(item("OpenAI"), 1).input, price(item("OpenAI"), "output")]
    mistype(cost)
    mistype(output)
    enter(price(item("OpenAI"), "input"), "-1")
    price(item("OpenAI"), "input").dispatchEvent(new Event("blur"))
    expect([cost.value, output.value, price(item("OpenAI"), "input").value]).toEqual(["5", "2", "0.4"])
    await flushSave()
    expect(page.stored().providers.openai).toMatchObject(before)
  })

  it("counts a machine translator with a key in characters, with one price", async () => {
    const page = await open(
      settings((s) => (s.providers.deepl = { ...emptyProviderConfig(), enabled: true, apiKey: "k", monthlyCost: 5 })),
      { "2026-12": { "deepl|": [3, 2_000_000, 0] } },
    )
    const deepl = item("DeepL API")
    expect(heads(deepl)).toEqual((["usageRequests", "usageCharacters", "usagePriceCharacters", "usageCost"] as const).map((k) => ENGLISH.t(k)))
    // Without a price nothing counts towards the cost limit; the service has no model to name.
    expect(deepl.querySelector(".field-warning")!.textContent).toBe(ENGLISH.t("usageUnpriced", ["DeepL API"]))
    enter(price(deepl, "input"), "20")
    expect(price(deepl, "input").getAttribute("aria-label")).toBe(ENGLISH.t("usagePriceCharacters"))
    expect(rows(deepl)).toEqual([["3", "2,000,000", "20", "40"]])
    expect(deepl.querySelector(".grid label")!.firstChild!.textContent).toBe(ENGLISH.t("labelLimitCharacters"))
    expect(limit(deepl, 1).state()).toEqual([used("40"), "hint reached"])
    await flushSave()
    expect(page.stored().providers.deepl.prices).toEqual({ "": { input: 20, output: 0 } })
  })

  it("lists the free interface of Microsoft Translator and the key of the user apart, with prices and limits for the key only", async () => {
    const log = { "2026-12": { "microsoft-free|": [300, 1_500_000, 0], "microsoft-free|Azure Translator": [2, 2000, 0] } }
    const key = { ...emptyProviderConfig(), enabled: true, mode: "key" as const, apiKey: "k", monthlyAmount: 1_000_000, monthlyCost: 5 }
    const page = await open(settings((s) => (s.providers["microsoft-free"] = key)), log)
    const microsoft = () => item("Microsoft Translator")
    expect(heads(microsoft())).toEqual((["microsoftModeLabel", "usageRequests", "usageCharacters", "usagePriceCharacters", "usageCost"] as const).map((k) => ENGLISH.t(k)))
    const unpaid = [ENGLISH.t("microsoftModeFree"), "300", "1,500,000", "–", "–"]
    expect(rows(microsoft())).toEqual([["Azure Translator", "2", "2,000", "", "–"], unpaid])
    expect(microsoft().querySelector(".field-warning")!.textContent).toBe(ENGLISH.t("usageUnpriced", ["Azure Translator"]))
    enter(price(microsoft(), "input"), "10")
    expect(rows(microsoft())).toEqual([["Azure Translator", "2", "2,000", "10", "0.02"], unpaid])
    expect([0, 1].map((i) => limit(microsoft(), i).state())).toEqual([[used("2,000"), "hint"], [used("0.02"), "hint"]])
    await flushSave()
    expect(page.stored().providers["microsoft-free"].prices).toEqual({ "Azure Translator": { input: 10, output: 0 } })
    // Without the key, the free interface is all there is to count, and it has no name of its own.
    page.external((s) => delete s.providers["microsoft-free"].mode)
    page.browser.local.data[USAGE_KEY] = { "2026-12": { "microsoft-free|": [300, 1_500_000, 0] } }
    page.browser.local.announce(USAGE_KEY)
    const free = item(ENGLISH.t("providerFree", ["Microsoft Translator"]))
    expect(heads(free)).toEqual([ENGLISH.t("usageRequests"), ENGLISH.t("usageCharacters")])
    expect(rows(free)).toEqual([["300", "1,500,000"]])
  })

  it("follows the record while a field is being edited: its numbers at once, a new model once the field is left", async () => {
    const page = await open(settings())
    const input = price(item("OpenAI"), "input")
    input.focus()
    input.value = "0.4"
    page.browser.local.data[USAGE_KEY] = { ...LOG, "2026-12-29": { "openai|gpt-6-luna": [3, 600_000, 0], "openai|gpt-6-sol": [1, 1, 1] } }
    page.browser.local.announce(USAGE_KEY)
    expect(price(item("OpenAI"), "input")).toBe(input)
    expect([input.value, document.activeElement]).toEqual(["0.4", input])
    expect(rows(item("OpenAI")).map((row) => row.slice(0, 3))).toEqual([["gpt-6-luna", "43", "1,600,000"], ["gpt-6.1-terra", "0", "0"]])
    input.dispatchEvent(new Event("change"))
    input.blur()
    await flushSave()
    expect(rows(item("OpenAI")).map((row) => row[0])).toEqual(["gpt-6-luna", "gpt-6-sol"])
    expect(price(item("OpenAI"), "input").value).toBe("0.4")
  })

  it("follows the services of the settings and the interface language", async () => {
    const page = await open(settings())
    page.external((s) => {
      s.providers.gemini.enabled = true
    })
    expect(names()).toContain("Google Gemini")
    enter($<HTMLSelectElement>("uiLanguage"), "de")
    await until(() => expect(heads(item("OpenAI"))[1]).toBe(localeText("de", "usageRequests")))
    expect($<HTMLSelectElement>("usagePeriod").selectedOptions[0].textContent).toBe("Dezember 2026")
    expect(rows(item("OpenAI"))[0][2]).toBe("1.500.000")
  })

  it("asks before it resets the usage, which the background script does", async () => {
    const asked: string[] = []
    const page = await open(settings(), LOG, (req) => void asked.push(req.type))
    const state = () => [$("usageResetAsk").hidden, document.activeElement!.id]
    $("usageReset").click()
    expect(state()).toEqual([false, "usageResetCancel"])
    $("usageResetCancel").click()
    expect(state()).toEqual([true, "usageReset"])
    expect(asked).not.toContain("resetUsage")
    period("2026-11")
    $("usageReset").click()
    $("usageResetConfirm").click()
    expect(state()).toEqual([true, "usageReset"])
    expect(asked).toContain("resetUsage")
    page.browser.local.data[USAGE_KEY] = {}
    page.browser.local.announce(USAGE_KEY)
    expect(rows(item("OpenAI"))).toEqual([["gpt-6-luna", "0", "0", "0", "", "", "–"]])
    // The month that was on screen is gone with the record.
    expect($<HTMLSelectElement>("usagePeriod").value).toBe("2026-12")
  })
})

describe("Read models", () => {
  const MODELS: ModelInfo[] = [
    { id: "gpt-6-luna", vision: "yes" },
    { id: "gpt-7-text", vision: "no" },
    { id: "gpt-7-new", vision: "unknown" },
  ]
  const answering = (answer: unknown = { ok: true, models: MODELS }) => vi.fn((req: BackgroundRequest) => (req.type === "listModels" ? answer : undefined))
  /** The field of the input `id` with its parts. */
  const field = (id: string) => {
    const el = $(id).closest(".field-group")!
    return {
      input: $<HTMLInputElement>(id),
      button: el.querySelector<HTMLButtonElement>(".models button")!,
      select: el.querySelector<HTMLSelectElement>(".models select")!,
      box: el.querySelector<HTMLElement>(".test-result")!,
      suggested: () => Array.from(el.querySelectorAll("datalist option"), (o) => (o as HTMLOptionElement).value),
    }
  }
  const offered = (id: string) => Array.from(field(id).select.options, (o) => o.textContent)
  const open = async (s: Settings, respond?: (req: BackgroundRequest) => unknown) => {
    const page = await openPage("options", s, { respond })
    await until(() => expect(document.querySelector("#providerPanel h3")).not.toBeNull())
    return page
  }

  it("asks the service with the configuration on the page, offers its models and takes the chosen one as the model", async () => {
    const respond = answering()
    const page = await open(settings(), respond)
    const { input, button, select, box, suggested } = field("providerModel")
    expect([button.textContent, button.title, select.hidden]).toEqual([ENGLISH.t("buttonReadModels"), ENGLISH.t("tipReadModels"), true])
    expect([input.getAttribute("list"), suggested()[0]]).toEqual(["providerModels", "gpt-6-luna"])
    button.click()
    expect([button.disabled, box.textContent]).toEqual([true, ENGLISH.t("probeRunning")])
    await until(() => expect(box.textContent).toBe(ENGLISH.t("modelsRead", [3])))
    expect(button.disabled).toBe(false)
    expect(respond).toHaveBeenCalledWith({ type: "listModels", providerId: "openai", config: page.stored().providers.openai })
    expect(offered("providerModel")).toEqual([ENGLISH.t("modelChoose"), ENGLISH.t("modelReadsImages", ["gpt-6-luna"]), "gpt-7-text", "gpt-7-new"])
    expect(suggested()).toEqual(MODELS.map((m) => m.id))
    expect([select.title, select.getAttribute("aria-label"), select.value]).toEqual([ENGLISH.t("tipModelList"), ENGLISH.t("tipModelList"), ""])
    enter(select, "gpt-7-new")
    expect(input.value).toBe("gpt-7-new")
    await flushSave()
    expect(page.stored().providers.openai.model).toBe("gpt-7-new")
    // The selector follows a name that is typed; "Choose a model…" is no choice.
    enter(input, "gpt-7-text")
    expect(select.value).toBe("gpt-7-text")
    enter(select, "")
    expect([input.value, select.value]).toEqual(["gpt-7-text", "gpt-7-text"])
    enter(input, "something-else")
    expect(select.value).toBe("")
  })

  it("offers what was read at the fields of the images and of the summary too, for images without the models that read none", async () => {
    const page = await open(settings((s) => (s.precise.enabled = true)), answering())
    field("providerModel").button.click()
    await until(() => expect(offered("summaryModel")).toHaveLength(4))
    expect(offered("imageModel")).toEqual([ENGLISH.t("modelChoose"), ENGLISH.t("modelReadsImages", ["gpt-6-luna"]), "gpt-7-new"])
    enter(field("imageModel").select, "gpt-7-new")
    enter(field("summaryModel").select, "gpt-7-text")
    await flushSave()
    expect(page.stored()).toMatchObject({ image: { model: "gpt-7-new" }, summary: { model: "gpt-7-text" } })
  })

  it("says when the service names no model for the field, and why nothing could be read", async () => {
    let answer: unknown = { ok: true, models: [MODELS[1]] }
    await open(settings((s) => (s.precise.enabled = true)), (req) => (req.type === "listModels" ? answer : undefined))
    const { button, select, box } = field("imageModel")
    button.click()
    await until(() => expect(box.textContent).toBe(ENGLISH.t("modelsNone")))
    expect(select.hidden).toBe(true)
    answer = { ok: false, error: "HTTP 401 Unauthorized\nInvalid key" }
    button.click()
    await until(() => expect(Array.from(box.children, (el) => el.textContent)).toEqual([ENGLISH.t("modelsFailed"), "HTTP 401 Unauthorized", "Invalid key"]))
  })

  it("has no button without an AI service, nor for Azure, whose deployments its API does not name", async () => {
    await open(createDefaultSettings("en"))
    expect([field("summaryModel").button.hidden, field("summaryModel").suggested()]).toEqual([true, []])
    const pick = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("#providerList button")).find((b) => b.firstChild?.textContent === name)!.click()
    pick("Azure OpenAI")
    expect([field("providerModel").button.hidden, field("providerModel").suggested()[0]]).toEqual([true, "gpt-5.6-luna"])
    pick("OpenAI")
    expect(field("providerModel").button.hidden).toBe(false)
  })

  it("shows the models and the answer of the service the field is about", async () => {
    const page = await open(settings((s) => (s.providers.gemini = { ...emptyProviderConfig(), enabled: true, apiKey: "k" })), answering())
    const { button, select, box, suggested } = field("summaryModel")
    button.click()
    await until(() => expect(box.textContent).toBe(ENGLISH.t("modelsRead", [3])))
    enter($<HTMLSelectElement>("summaryProvider"), "gemini")
    expect([field("summaryModel").box.textContent, select.hidden, suggested()[0]]).toEqual(["", true, "gemini-3.5-flash-lite"])
    // The language changes the texts; the models that were read stay.
    enter($<HTMLSelectElement>("summaryProvider"), "openai")
    page.external((s) => (s.uiLanguage = "de"))
    await until(() => expect(button.textContent).toBe(localeText("de", "buttonReadModels")))
    expect(select.options).toHaveLength(4)
  })

  it("keeps the answer of a service away from the one chosen before it came", async () => {
    let answer: (value: unknown) => void = () => {}
    await open(settings((s) => (s.providers.gemini = { ...emptyProviderConfig(), enabled: true, apiKey: "k" })), (req) => (req.type === "listModels" ? new Promise((resolve) => (answer = resolve)) : undefined))
    const { button } = field("summaryModel")
    button.click()
    await vi.advanceTimersByTimeAsync(0)
    enter($<HTMLSelectElement>("summaryProvider"), "gemini")
    expect([field("summaryModel").box.textContent, button.disabled]).toEqual(["", false])
    answer({ ok: false, error: "HTTP 401 Unauthorized" })
    await vi.advanceTimersByTimeAsync(0)
    expect(field("summaryModel").box.textContent).toBe("")
  })

  it("is offered in the setup guide", async () => {
    const page = await openPage("welcome", settings(), { stored: { [WELCOME_KEY]: { step: "ai" } }, respond: answering() })
    await until(() => expect($("providerModel")).not.toBeNull())
    const { button, select } = field("providerModel")
    button.click()
    await until(() => expect(select.hidden).toBe(false))
    enter(select, "gpt-7-new")
    await flushSave()
    expect(page.stored().providers.openai.model).toBe("gpt-7-new")
  })
})

describe("the popup", () => {
  const open = async (s: Settings, log: UsageLog = LOG) => {
    const page = await openPage("popup", s, { stored: { [USAGE_KEY]: log }, activeTab: { id: 3 }, respond: (req) => (req.type === "getTabState" ? IDLE_TAB_STATE : undefined) })
    await until(() => expect($("status").textContent).not.toBe(""))
    return page
  }
  const line = () => ($("usageLimits").hidden ? null : $("usageLimitsText").textContent)

  it("names a service in use near or at its monthly limit, and no other", async () => {
    const page = await open(settings((s) => ((s.providers.openai.monthlyAmount = 2_000_000), (s.providers.gemini.monthlyAmount = 1))))
    await until(() => expect(line()).toBe(ENGLISH.t("popupLimitNear", ["OpenAI", 85])))
    page.external((s) => (s.providers.openai.monthlyAmount = 1_700_150))
    expect(line()).toBe(ENGLISH.t("popupLimitReached", ["OpenAI"]))
    page.external((s) => {
      s.providers.deepl = { ...emptyProviderConfig(), enabled: true, apiKey: "k", monthlyAmount: 100 }
      s.tiers.machine = "deepl"
    })
    page.browser.local.data[USAGE_KEY] = { ...LOG, "2026-12-29": { "deepl|": [1, 81, 0] } }
    page.browser.local.announce(USAGE_KEY)
    expect(line()).toBe(ENGLISH.t("popupLimitNear", ["DeepL API", 81]))
    page.external((s) => (s.providers.deepl.monthlyAmount = undefined))
    expect(line()).toBeNull()
  })

  it("leads to the usage and the limits on the settings page", async () => {
    const page = await open(settings((s) => (s.providers.openai.monthlyAmount = 1)))
    await until(() => expect(line()).toBe(ENGLISH.t("popupLimitReached", ["OpenAI"])))
    expect([$("openUsage").textContent, $("openUsage").title]).toEqual([ENGLISH.t("sectionUsage"), ENGLISH.t("tipOpenUsage")])
    $("openUsage").click()
    await until(() => expect(page.created).toEqual(["moz-extension://test/options.html#usage"]))
    expect(page.close).toHaveBeenCalled()
  })

  it("says nothing without a limit", async () => {
    await open(settings())
    expect(line()).toBeNull()
  })
})
