/**
 * The extension's own i18n runtime.
 *
 * browser.i18n.getMessage() is bound to Thunderbird's UI language and cannot
 * switch at run time, so the popup, the settings page, the content script and
 * the background use this instead. Messages come from the extension's own
 * `_locales/<locale>/messages.json` (generated from locales/*.json at build
 * time); English serves as the fallback for missing keys. Only the
 * background script bundles the English table: the build gives the pages
 * and the content script an empty one (scripts/build.mjs), which a page
 * fills from `_locales/en/messages.json` when it loads its language
 * (i18n-ext.ts), and the content script gets its tables from the background
 * script with the English texts in them.
 */

import enSource from "../../locales/en.json"
import { appLang, LANGUAGES, languageTag } from "./languages"
import { DEFAULT_LOCALE, localeToLanguageTag, resolveUiLocale, textDirection, type UiLocale } from "./locales"

export type MessageKey = keyof typeof enSource
/** key → template; `$1`…`$9` are substitutions, `$$` is a literal dollar sign. */
export type MessageTable = Partial<Record<string, string>>
export type Substitution = string | number

export const EN_MESSAGES: MessageTable = enSource

/** Fill the English table of a bundle that has an empty one; nothing changes where it is complete. */
export function useEnglishMessages(table: MessageTable): void {
  Object.assign(EN_MESSAGES, table)
}

export function formatMessage(template: string, subs: readonly string[] = []): string {
  return template.replace(/\$(\$|[1-9])/g, (_, g: string) => (g === "$" ? "$" : (subs[Number(g) - 1] ?? "")))
}

/**
 * Convert a WebExtension messages.json object (named placeholders such as
 * `$COUNT$` with `{ "count": { "content": "$1" } }`) into key → template.
 */
export function compileMessagesJson(json: unknown): MessageTable {
  const out: MessageTable = {}
  if (!json || typeof json !== "object") return out
  for (const [key, entry] of Object.entries(json as Record<string, unknown>)) {
    const e = entry as { message?: unknown; placeholders?: Record<string, { content?: unknown }> } | null
    if (typeof e?.message !== "string") continue
    const named = new Map<string, string>()
    for (const [name, ph] of Object.entries(e.placeholders ?? {})) {
      if (typeof ph?.content === "string") named.set(name.toLowerCase(), ph.content)
    }
    out[key] = e.message.replace(/\$\$|\$([A-Za-z0-9_@]+)\$/g, (m: string, name?: string) =>
      name === undefined ? m : (named.get(name.toLowerCase()) ?? m),
    )
  }
  return out
}

export class I18n {
  /** BCP 47 tag, e.g. "zh-CN". */
  readonly lang: string
  readonly dir: "ltr" | "rtl"
  private displayNames: Intl.DisplayNames | null | undefined

  constructor(
    readonly locale: UiLocale,
    readonly messages: MessageTable,
  ) {
    this.lang = localeToLanguageTag(locale)
    this.dir = textDirection(this.lang)
  }

  /** Message for `key`; falls back to English, then to the key itself. Numbers are formatted for the locale. */
  t(key: MessageKey, subs?: Substitution | readonly Substitution[]): string {
    const template = this.messages[key] || EN_MESSAGES[key]
    if (!template) return key
    const list: readonly Substitution[] = subs === undefined ? [] : Array.isArray(subs) ? subs : [subs as Substitution]
    return formatMessage(
      template,
      list.map((s) => (typeof s === "number" ? this.number(s) : s)),
    )
  }

  /** Items joined as the interface language joins a list: "A, B and C", "A、B和C". */
  list(items: readonly string[]): string {
    try {
      return new Intl.ListFormat(this.lang, { type: "conjunction" }).format(items)
    } catch {
      return items.join(", ")
    }
  }

  /** A number as the interface language writes it, with at most `digits` decimal places. */
  number(n: number, digits = 3): string {
    try {
      return n.toLocaleString(this.lang, { maximumFractionDigits: digits })
    } catch {
      return String(n)
    }
  }

  /**
   * Name of a language in the interface language, followed by its own name:
   * "Japanese (日本語)". Only the native name when both are the same.
   */
  languageName(code: string, native: string): string {
    if (this.displayNames === undefined) {
      try {
        this.displayNames = new Intl.DisplayNames([this.lang, "en"], { type: "language" })
      } catch {
        this.displayNames = null
      }
    }
    let local: string | undefined
    try {
      // Intl.DisplayNames names Chinese better by script (zh-Hans) than by region (zh-CN).
      local = this.displayNames?.of(code.startsWith("zh") ? languageTag(code) : code)
    } catch {
      local = undefined
    }
    if (!local || local === code) return native
    local = local.charAt(0).toLocaleUpperCase(this.lang) + local.slice(1)
    if (local.toLocaleLowerCase(this.lang) === native.toLocaleLowerCase(this.lang)) return native
    return this.t("languageNameFormat", [local, native])
  }

  /** Name of a language tag of the dictionary packs and offline models (en, zh-Hans, nb…). */
  tagName(tag: string): string {
    const known = LANGUAGES.find((l) => l.code === appLang(tag))
    if (known) return this.languageName(known.code, known.native)
    try {
      return new Intl.DisplayNames([this.lang, "en"], { type: "language" }).of(tag) ?? tag
    } catch {
      return tag
    }
  }

  /** Name of a direction: "en>zh-Hans" → "English → 简体中文". */
  pairName(pair: string): string {
    return pair.split(">").map((tag) => this.tagName(tag)).join(" → ")
  }
}

export const ENGLISH = new I18n(DEFAULT_LOCALE, EN_MESSAGES)

/** Returns the raw messages.json object of a locale. */
export type FetchMessages = (locale: UiLocale) => Promise<unknown>

/**
 * Resolve the interface-language setting ("auto" or a locale) against
 * Thunderbird's UI language and load that locale's messages. Any failure
 * yields English.
 */
export async function loadI18n(setting: unknown, uiLanguage: string | null | undefined, fetchMessages: FetchMessages): Promise<I18n> {
  const locale = resolveUiLocale(setting, uiLanguage)
  if (locale === DEFAULT_LOCALE) return ENGLISH
  try {
    const messages = compileMessagesJson(await fetchMessages(locale))
    if (Object.keys(messages).length > 0) return new I18n(locale, messages)
  } catch {
    // Missing or unreadable file: English below.
  }
  return ENGLISH
}

/* ---------- the instance used by the current page or script ---------- */

let current: I18n = ENGLISH

export function getI18n(): I18n {
  return current
}

export function setI18n(i18n: I18n): void {
  current = i18n
}

export function t(key: MessageKey, subs?: Substitution | readonly Substitution[]): string {
  return current.t(key, subs)
}
