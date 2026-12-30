import { sampleRenderer } from "../content/render"
import { consentParts } from "../shared/consent"
import { ext } from "../shared/ext"
import { getI18n, t } from "../shared/i18n"
import { type OfflineStatus, type OptionsPlace, type PageNotice, send } from "../shared/messages"
import { type LanguageInfo, LANGUAGES } from "../shared/languages"
import type { OfflineService } from "../shared/offline-needs"
import { $, fillAiServiceSelect, fillSelect, fillTierSelects, showSameLanguage, offlineName, offlineStatus, onTierChange, showOfflineHint } from "../shared/page"
import { getPreset, PROVIDER_PRESETS, providerDisplayName, type ProviderPreset, type Tier, TIER_NAME_KEYS, TIERS, tierOf } from "../shared/providers"
import { addedProviders, addProvidersInUse, type DisplayMode, enabledTiers, removalBlocker, type Settings, SUMMARY_AUTO, SUMMARY_PARTS, summaryProvider } from "../shared/settings"
import type { BergamotSection } from "./bergamot"
import type { DictionarySection } from "./dictionaries"
import { button, h, setTitle } from "../shared/dom"
import { ImageSettingsSection } from "./image-settings"
import { modelField } from "./model-field"
import type { PromptEditor } from "./prompt-editor"
import { servicePanel } from "./provider-panel"
import type { SettingsSession } from "./session"
import { fillLanguageControls, openSettingsPage } from "./page-setup"
import { UsageSection } from "./usage"

let session: SettingsSession
/** Settings as edited on this page. */
let settings: Settings
let selectedProvider = ""
let dictionaries: DictionarySection
let bergamot: BergamotSection
let prompts: PromptEditor
let images: ImageSettingsSection
let summaryModel: { refresh: () => void }
let usage: UsageSection
/** The service list shows the services of this tier; "" = all. */
let providerTier: Tier | "" = ""
/** What the selected offline services lack for the languages. */
let offline: OfflineStatus = {}

/** The tier selectors with the marks of the offline services, and the line under them. */
function fillTiers(): void {
  fillTierSelects(settings, false, offline)
  showOfflineHint($("offlineMissing"), settings, offline, goTo)
}

async function refreshOffline(): Promise<void> {
  offline = await offlineStatus(settings)
  fillTiers()
}

/** Show a place of the page: the offline lists filtered, the services of a tier. */
function goTo({ section, dictionaries: dict, bergamot: models, tier }: OptionsPlace): void {
  if (dict) $<HTMLInputElement>("dictFilter").value = dict.join(", ")
  if (models) $<HTMLInputElement>("bergamotFilter").value = models.join(", ")
  if (tier) showProviderTier(tier)
  dictionaries.render()
  bergamot.render()
  document.getElementById(section)?.scrollIntoView()
}

/** Show the services of one tier ("" = all), and one of them in the panel. */
function showProviderTier(tier: Tier | ""): void {
  providerTier = tier
  $<HTMLSelectElement>("providerTierFilter").value = tier
  const shown = PROVIDER_PRESETS.filter((p) => !tier || tierOf(p) === tier)
  if (!shown.some((p) => p.id === selectedProvider)) selectedProvider = (shown.find((p) => !settings.providers[p.id]?.enabled) ?? shown[0]).id
  renderProviderList()
  renderProviderPanel()
}

/** The muted notices about missing offline data, and the button that brings them back. */
function renderMuted(): void {
  const entries = settings.offlineMutedPairs.map((key) => {
    const [service, pair] = key.split(":")
    return t("mutedPairEntry", [offlineName(service as OfflineService), getI18n().pairName(pair)])
  })
  $("mutedPairs").textContent = entries.length > 0 ? t("mutedPairsList", [getI18n().list(entries)]) : t("mutedPairsNone")
  $<HTMLButtonElement>("clearMuted").disabled = entries.length === 0
}

/** The languages the user reads, each with its switch, and the chosen ones under the closed list. */
function renderReadLanguages(): void {
  const name = ({ code, native }: LanguageInfo) => getI18n().languageName(code, native)
  $("readLanguages").replaceChildren(
    ...LANGUAGES.map((language) => {
      const input = h("input", { type: "checkbox", value: language.code, checked: settings.readLanguages.includes(language.code) })
      input.addEventListener("change", () => {
        settings.readLanguages = LANGUAGES.map((l) => l.code).filter((code) => (code === language.code ? input.checked : settings.readLanguages.includes(code)))
        showChosen()
        session.save()
      })
      const label = h("label", { className: "check" }, input, h("span", { text: name(language) }))
      setTitle(label, t("tipReadLanguages"))
      return label
    }),
  )
  const showChosen = () => void ($("readLanguagesList").textContent = getI18n().list(LANGUAGES.filter((l) => settings.readLanguages.includes(l.code)).map(name)))
  showChosen()
}

/** The online services allowed to receive the text of messages and those allowed to receive their images, each with a button that takes the consent back. */
function renderConsent(): void {
  const list = (listId: string, key: "onlineConsent" | "imageConsent") => {
    const items = settings[key].map((entry) => {
      const { id, host } = consentParts(entry)
      const preset = getPreset(id)
      const name = preset ? providerDisplayName(preset) : id
      const revoke = button(
        t("buttonRevokeConsent"),
        () => {
          settings[key] = settings[key].filter((other) => other !== entry)
          renderConsent()
          session.save()
        },
        false,
        t(key === "onlineConsent" ? "tipRevokeConsent" : "tipRevokeImageConsent"),
      )
      return h("li", { className: "row" }, h("span", { text: host ? t("consentService", [name, host]) : name }), revoke)
    })
    $(listId).replaceChildren(...(items.length > 0 ? items : [h("li", { className: "hint", text: t("consentListNone") })]))
  }
  list("consentList", "onlineConsent")
  list("imageConsentList", "imageConsent")
}

/** The services the summary can use: the one of the AI tier, then every added AI service; under the model, the model of the service in use. */
function fillSummaryProviders(): void {
  const id = summaryProvider(settings)
  fillAiServiceSelect($<HTMLSelectElement>("summaryProvider"), $<HTMLInputElement>("summaryModel"), settings, settings.summary.provider, id)
  summaryModel.refresh()
  $("summaryNone").hidden = id !== null
}

/** Changes made elsewhere were taken over: redraw what depends on them. */
function remoteChanged(before: Settings): void {
  const providerState = (s: Settings) => JSON.stringify([s.providers, s.tiers])
  applyPreview()
  renderMuted()
  renderReadLanguages()
  renderConsent()
  images.refresh()
  const languages = (s: Settings) => JSON.stringify([s.sourceLang, s.targetLang, s.tiers])
  if (languages(settings) !== languages(before)) void refreshOffline()
  if (providerState(settings) === providerState(before)) return
  fillTiers()
  fillSummaryProviders()
  renderProviderList()
  if (!$("providerPanel").contains(document.activeElement)) renderProviderPanel()
}

/** Side list in two groups: added services, then the ones that can be added. */
function renderProviderList(): void {
  const item = (p: ProviderPreset) => {
    const tag = removalBlocker(settings, p.id) ? h("span", { className: "tag active", text: t("providerInUse"), title: t("tipInUse") }) : null
    const selected = p.id === selectedProvider
    // A button, so the keyboard reaches every service; the list is drawn again, so the focus goes to the new button.
    const pick = h("button", { type: "button", className: "provider-item", title: t("tipProviderItem"), "aria-current": selected ? "true" : undefined }, h("span", { text: providerDisplayName(p) }), tag)
    pick.addEventListener("click", () => {
      selectedProvider = p.id
      renderProviderList()
      renderProviderPanel()
      $("providerList").querySelector<HTMLElement>("[aria-current]")?.focus()
    })
    return h("li", { className: selected ? "selected" : "" }, pick)
  }
  const group = (label: string, title: string, presets: ProviderPreset[]) =>
    presets.length > 0 ? [h("li", { className: "group", role: "presentation", text: label, title }), ...presets.map(item)] : []
  const shown = PROVIDER_PRESETS.filter((p) => !providerTier || tierOf(p) === providerTier)
  const added = addedProviders(settings).filter((p) => shown.includes(p))
  $("providerList").replaceChildren(
    ...group(t("providerGroupAdded"), t("tipGroupAdded"), added),
    ...group(t("providerGroupAvailable"), t("tipGroupAvailable"), shown.filter((p) => !added.includes(p))),
  )
}

/** A service was added or removed, or a service came into use: redraw everything that lists services. */
function providersChanged(): void {
  addProvidersInUse(settings)
  renderProviderList()
  renderProviderPanel()
  fillTiers()
  fillSummaryProviders()
  showTierControls()
  session.save()
  void refreshOffline()
}

/** Precise translation needs the AI tier, and the AI tier on request a lower one beside it; a warning when the source and the target language are the same. */
function showTierControls(): void {
  $<HTMLInputElement>("preciseEnabled").disabled = !settings.tiers.ai
  $<HTMLInputElement>("aiOnDemand").disabled = !settings.tiers.ai || enabledTiers(settings.tiers).length < 2
  showSameLanguage(settings)
}

function renderProviderPanel(): void {
  const p = getPreset(selectedProvider)!
  const cfg = session.provider(p.id)
  // Not added: "Add". Added: "Use this service" (in its tier) and "Remove"; the services of the tiers cannot be removed.
  const actions = h("div", { className: "row" })
  const blockedHint = h("p", { className: "hint remove-hint" })
  const addWhileTyping = (value: string) => {
    if (!value || cfg.enabled) return
    cfg.enabled = true
    renderProviderList()
    fillTiers()
    renderActions()
  }
  let test: HTMLButtonElement
  const renderActions = () => {
    blockedHint.textContent = ""
    if (!cfg.enabled) {
      const add = button(t("buttonAddProvider"), () => {
        cfg.enabled = true
        providersChanged()
      }, true, t("tipAdd"))
      actions.replaceChildren(test, add)
      return
    }
    const use = button(t("buttonUse"), () => {
      settings.tiers[tierOf(p)] = p.id
      providersChanged()
    }, true, t("tipUse"))
    use.disabled = settings.tiers[tierOf(p)] === p.id
    const remove = button(t("buttonRemoveProvider"), () => {
      cfg.enabled = false
      providersChanged()
    }, false, t("tipRemove"))
    const blocker = removalBlocker(settings, p.id)
    if (blocker) {
      remove.disabled = true
      blockedHint.textContent = t("removeBlockedTier", [t(TIER_NAME_KEYS[blocker])])
      remove.title = blockedHint.textContent
    }
    actions.replaceChildren(test, use, remove)
  }
  // The button that was clicked goes with the panel: the focus moves to the button that follows it ("Add" → "Use this service"), else to the first one that can take it.
  const clicked = document.activeElement instanceof HTMLButtonElement && $("providerPanel").contains(document.activeElement) ? document.activeElement.textContent : null
  $("providerPanel").replaceChildren(
    ...servicePanel(session, p, addWhileTyping, (button) => {
      test = button
      renderActions()
      return actions
    }, [blockedHint]),
  )
  if (clicked === null) return
  const buttons = Array.from(actions.querySelectorAll("button")).filter((b) => !b.disabled)
  const next = clicked === t("buttonAddProvider") ? t("buttonUse") : clicked
  ;(buttons.find((b) => b.textContent === next) ?? buttons[0])?.focus({ preventScroll: true })
}

/** The sample paragraph and its translation as the renderer of the messages draws them, in the style of the settings. */
function applyPreview(): void {
  const original = h("p", { text: t("stylePreviewOriginal") })
  $("preview").replaceChildren(original)
  sampleRenderer($("preview"), settings.style).show(original, t("stylePreviewTranslation"), "bilingual")
}

async function refreshCacheCount(): Promise<void> {
  const r = await send({ type: "cacheStats" })
  $("cacheCount").textContent = t("cacheCount", [r?.size ?? 0])
}

/** Write every text of the page in the current interface language. */
function applyLanguage(): void {
  fillLanguageControls(settings)
  // The sample sentences of the style preview are text of the page as well.
  applyPreview()
  fillSelect($<HTMLSelectElement>("providerTierFilter"), [new Option(t("providerFilterAll"), ""), ...TIERS.map((tier) => new Option(t(TIER_NAME_KEYS[tier]), tier))], providerTier)
  fillTiers()
  renderMuted()
  renderReadLanguages()
  renderConsent()
  renderProviderList()
  renderProviderPanel()
  fillSummaryProviders()
  images.refresh()
  dictionaries.render()
  bergamot.render()
  prompts.refresh()
  usage.refresh()
  void refreshCacheCount()
}

async function main(): Promise<void> {
  ;({ session, settings, dictionaries, bergamot, prompts } = await openSettingsPage({ stylePreview: applyPreview, applyLanguage, onRemoteChange: remoteChanged }))
  selectedProvider = settings.tiers[enabledTiers(settings.tiers).at(-1)!]!
  images = new ImageSettingsSection(session)
  summaryModel = modelField(session, $<HTMLInputElement>("summaryModel"), () => summaryProvider(settings))
  usage = new UsageSection(session)
  // The popup, the notice above a message and the tier selectors link to a place: options.html?dict=…&bergamot=…&tier=…#section.
  const placeOfLocation = () => {
    const query = new URLSearchParams(location.search)
    const terms = (name: string) => query.get(name)?.split(",").filter(Boolean)
    providerTier = TIERS.find((tier) => tier === query.get("tier")) ?? ""
    return location.hash ? { section: location.hash.slice(1) as OptionsPlace["section"], dictionaries: terms("dict"), bergamot: terms("bergamot"), tier: providerTier || undefined } : null
  }
  const place = placeOfLocation()
  applyLanguage()
  if (place) goTo(place)
  // Opened again at another place while it is open (shared/options-tab.ts): a new hash goes there without a reload.
  window.addEventListener("hashchange", () => {
    const next = placeOfLocation()
    if (next) goTo(next)
  })
  void refreshOffline()
  // Packs or models were installed or deleted, also through another page.
  ext.runtime.onMessage.addListener((message: unknown) => {
    if ((message as PageNotice | undefined)?.type === "offlineDataChanged") void refreshOffline()
  })
  $("openWelcome").addEventListener("click", () => void ext.tabs.create({ url: ext.runtime.getURL("welcome.html") }))

  // General
  session.bind("sourceLang", "change", (el) => (el.value = settings.sourceLang), (el) => {
    settings.sourceLang = el.value
    showTierControls()
    void refreshOffline()
  })
  session.bind("targetLang", "change", (el) => (el.value = settings.targetLang), (el) => {
    settings.targetLang = el.value
    showTierControls()
    prompts.refresh()
    void refreshOffline()
  })
  session.bind("mode", "change", (el) => (el.value = settings.mode), (el) => (settings.mode = el.value as DisplayMode))
  session.bindCheck("autoTranslate", () => settings.autoTranslate, (v) => (settings.autoTranslate = v))

  // Tiers; "+ Add translation service…" shows the services of the tier.
  onTierChange(
    () => settings.tiers,
    (tier, value) => {
      settings.tiers[tier] = value
      providersChanged()
    },
    (tier) => goTo({ section: "providers", tier }),
  )
  $<HTMLSelectElement>("providerTierFilter").addEventListener("change", (e) => showProviderTier((e.target as HTMLSelectElement).value as Tier | ""))
  $("clearMuted").addEventListener("click", () => {
    settings.offlineMutedPairs = []
    renderMuted()
    session.save()
  })
  session.bindCheck("aiOnDemand", () => settings.aiOnDemand, (v) => (settings.aiOnDemand = v))
  session.bindCheck("preciseEnabled", () => settings.precise.enabled, (v) => {
    settings.precise.enabled = v
    images.refresh()
  })
  // The note of the image settings turns precise translation on with one click.
  $("imagePreciseOn").addEventListener("click", () => {
    settings.precise.enabled = true
    $<HTMLInputElement>("preciseEnabled").checked = true
    images.refresh()
    session.save()
  })
  session.onRemote(showTierControls)

  // Dictionaries
  session.bind("dictReleaseTag", "change", (el) => (el.value = settings.dictionary.releaseTag), (el) => {
    settings.dictionary.releaseTag = el.value.trim() || settings.dictionary.releaseTag
    el.value = settings.dictionary.releaseTag
    void dictionaries.load()
  })
  $("dictReload").addEventListener("click", () => void dictionaries.load(true))
  void dictionaries.load()

  // Offline models. Both lists follow the languages, also when they change elsewhere.
  $("bergamotReload").addEventListener("click", () => void bergamot.load(true))
  let listed = ""
  session.onRemote(() => {
    if (listed === (listed = `${settings.sourceLang}>${settings.targetLang}>${settings.uiLanguage}`)) return
    dictionaries.render()
    bergamot.render()
  })
  void bergamot.load()

  // Summary and to-dos
  session.bind("summaryProvider", "change", fillSummaryProviders, (el) => {
    settings.summary.provider = el.value || null
    fillSummaryProviders()
  })
  session.bind("summaryModel", "input", (el) => (el.value = settings.summary.model), (el) => (settings.summary.model = el.value.trim()))
  session.bindNumber("summaryMaxTokens", () => settings.summary.maxOutputTokens, (v) => (settings.summary.maxOutputTokens = v))
  session.bind("summaryAuto", "change", (el) => (el.value = settings.summary.auto), (el) => (settings.summary.auto = SUMMARY_AUTO.find((auto) => auto === el.value) ?? "off"))
  session.bind("summaryDisplay", "change", (el) => (el.value = settings.summary.display), (el) => (settings.summary.display = el.value === "collapsed" ? "collapsed" : "expanded"))
  for (const part of SUMMARY_PARTS) {
    session.bindCheck(`summaryPart-${part}`, () => settings.summary.parts.includes(part), (v) => {
      settings.summary.parts = SUMMARY_PARTS.filter((p) => (p === part ? v : settings.summary.parts.includes(p)))
    })
  }
  session.bindCheck("summaryInline", () => settings.summary.inlineButton, (v) => (settings.summary.inlineButton = v))

  // Batching
  const b = settings.batch
  session.bindNumber("batchDelayMs", () => b.batchDelayMs, (v) => (b.batchDelayMs = v))
  session.bindNumber("maxCharsPerBatch", () => b.maxCharsPerBatch, (v) => (b.maxCharsPerBatch = v))
  session.bindNumber("maxItemsPerBatch", () => b.maxItemsPerBatch, (v) => (b.maxItemsPerBatch = v))
  session.bindNumber("concurrency", () => b.concurrency, (v) => (b.concurrency = v))
  session.bindNumber("maxRetries", () => b.maxRetries, (v) => (b.maxRetries = v))
  session.bindNumber("timeoutSeconds", () => b.timeoutSeconds, (v) => (b.timeoutSeconds = v))
  session.bindCheck("llmBatchEnabled", () => b.llmBatchEnabled, (v) => (b.llmBatchEnabled = v))

  applyPreview()
  session.bindCheck("renderMarkdown", () => settings.renderMarkdown, (v) => (settings.renderMarkdown = v))

  // Cache
  session.bindCheck("cacheEnabled", () => settings.cache.enabled, (v) => (settings.cache.enabled = v))
  session.bindNumber("cacheMax", () => settings.cache.maxEntries, (v) => (settings.cache.maxEntries = v))
  $("clearCache").addEventListener("click", async () => {
    await send({ type: "clearCache" })
    await refreshCacheCount()
    $("cacheCount").textContent += ` · ${t("cacheCleared")}`
  })
}

void main()
