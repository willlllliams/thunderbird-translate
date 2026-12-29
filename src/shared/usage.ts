/**
 * How much the online services were used, counted on this computer: the answered requests with the tokens the AI
 * services report, or the characters sent to the machine translators, by service and model; and what the monthly
 * limits of the user say about it. The background script counts (background/usage.ts) and stops a service at its
 * limit (background/outbound.ts); the popup and the settings page read the same record (usage-store.ts).
 */

import { getPreset } from "./providers"
import { imageStatus, type ModelPrice, type ProviderConfig, type Settings, summaryProvider } from "./settings"

/** The key of the record in storage.local. */
export const USAGE_KEY = "usage"

/** Answered requests, input and output: tokens of an AI service; the characters sent to a machine translator are its input. */
export type UsageCount = [requests: number, input: number, output: number]

/** The counts of today ("2026-12-29") and of each month ("2026-12", without today), by service and usageModel() ("openai|gpt-6-luna", "deepl|"). */
export type UsageLog = Record<string, Record<string, UsageCount>>

const pad = (n: number) => String(n).padStart(2, "0")

/** The calendar month of this computer: "2026-12". */
export const monthOf = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}`

/** The day of this computer: "2026-12-29". */
export const dayOf = (date: Date): string => `${monthOf(date)}-${pad(date.getDate())}`

const PERIOD = /^\d{4}-\d{2}(?:-\d{2})?$/
const isObject = (v: unknown): v is object => typeof v === "object" && v !== null
const isCount = (v: unknown): v is UsageCount => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && n >= 0)

/** The stored record; what is no count is left out. */
export function readUsage(stored: unknown): UsageLog {
  const periods = Object.entries(isObject(stored) ? stored : {}).filter(([period, counts]) => PERIOD.test(period) && isObject(counts))
  return Object.fromEntries(periods.map(([period, counts]) => [period, Object.fromEntries(Object.entries(counts).filter(([, count]) => isCount(count)))])) as UsageLog
}

/** Adds `count` to the counts of `period`. */
export function addUsage(log: UsageLog, period: string, key: string, count: UsageCount): void {
  const sum = ((log[period] ??= {})[key] ??= [0, 0, 0])
  count.forEach((n, i) => (sum[i] += n))
}

/** The counts of every day but `today` go to their month. */
export function foldDays(log: UsageLog, today: string): void {
  for (const period of Object.keys(log)) {
    if (period.length < today.length || period === today) continue
    for (const [key, count] of Object.entries(log[period])) addUsage(log, period.slice(0, 7), key, count)
    delete log[period]
  }
}

/** How much the service `id` was used in `period` (a day, a month, "" for all time), by model. */
export function usageByModel(log: UsageLog, id: string, period: string): Record<string, UsageCount> {
  const models: UsageLog = { [period]: {} }
  for (const [key, counts] of Object.entries(log)) {
    if (!key.startsWith(period)) continue
    for (const [service, count] of Object.entries(counts)) if (service.startsWith(`${id}|`)) addUsage(models, period, service.slice(id.length + 1), count)
  }
  return models[period]
}

/** What `count` costs at `price`; 0 without one of them. */
export const costOf = ([, input, output]: UsageCount = [0, 0, 0], price: ModelPrice = { input: 0, output: 0 }): number => (input * price.input + output * price.output) / 1e6

/** What the use of a service is counted by: the model of an AI service, "" for a machine translator. Microsoft Translator with the key of the user is told from its free interface. */
export const usageModel = ({ mode, model }: Pick<ProviderConfig, "mode" | "model">): string => (mode === "key" ? "Azure Translator" : model)

/** Whether the service `id` charges its user for what is counted by `model`, so that prices and monthly limits apply: not a free route, nor a server on this computer. */
export function isCharged(id: string, model: string): boolean {
  const preset = getPreset(id)
  if (preset?.kind === "llm") return !preset.local
  return preset?.requiresKey === true || model !== ""
}

/** How much the calendar month of `now` has used of what the service `id` charges for: tokens or characters, and what they cost at the prices of the user. */
export function usedThisMonth({ prices }: Pick<ProviderConfig, "prices">, log: UsageLog, id: string, now: Date): { amount: number; cost: number } {
  const used = { amount: 0, cost: 0 }
  for (const [model, count] of Object.entries(usageByModel(log, id, monthOf(now)))) {
    if (!isCharged(id, model)) continue
    used.amount += count[1] + count[2]
    used.cost += costOf(count, prices?.[model])
  }
  return used
}

/** The monthly limit of the service `id` that is closest to its end, and what is used of it; null without a limit. */
export function monthlyLimit(cfg: ProviderConfig | undefined, log: UsageLog, id: string, now: Date): { used: number; limit: number } | null {
  if (!cfg || !isCharged(id, usageModel(cfg))) return null
  const { amount, cost } = usedThisMonth(cfg, log, id, now)
  const limits = [
    { used: amount, limit: cfg.monthlyAmount ?? 0 },
    { used: cost, limit: cfg.monthlyCost ?? 0 },
  ].filter(({ limit }) => limit > 0)
  return limits.sort((a, b) => b.used / b.limit - a.used / a.limit)[0] ?? null
}

/** From this share of a monthly limit on the popup and the settings page point it out. */
export const LIMIT_WARNING = 0.8

/** The services in use (the tiers, the summary, the images while they are translated) near or at a monthly limit, with the share they have used. */
export function nearLimit(settings: Settings, log: UsageLog, now: Date): { id: string; share: number }[] {
  const images = imageStatus(settings)
  const inUse = new Set([...Object.values(settings.tiers), summaryProvider(settings), images.active && settings.image.mode !== "off" ? images.id : null])
  return [...inUse].flatMap((id) => {
    const use = id && monthlyLimit(settings.providers[id], log, id, now)
    return use && use.used >= use.limit * LIMIT_WARNING ? [{ id, share: use.used / use.limit }] : []
  })
}
