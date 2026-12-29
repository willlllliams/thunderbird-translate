/**
 * The record of how much the online services were used (shared/usage.ts), in storage.local: read before the first
 * request goes out, written a moment after an answer, together with the answers until then. Only the background
 * script writes it. While it cannot be read, the counts stay in memory and are added to it once it can.
 */

import type { ProviderConfig } from "../shared/settings"
import { addUsage, dayOf, foldDays, readUsage, USAGE_KEY, type UsageLog, usageModel } from "../shared/usage"
import type { KeyValueStorage } from "./cache"

const SAVE_DELAY_MS = 1000

export class UsageRecord {
  private log: UsageLog = {}
  /** The read of the stored record; null before the first one and after one that failed. */
  private reading: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  /** `storage`: storage.local. */
  constructor(
    private readonly storage: KeyValueStorage,
    readonly now: () => Date = () => new Date(),
  ) {}

  /** The counts so far, complete once ready() settled. */
  get current(): UsageLog {
    return this.log
  }

  /** Settles once the stored record is read, or could not be; never rejects. */
  ready(): Promise<void> {
    this.reading ??= this.storage.get(USAGE_KEY).then(
      (stored) => {
        for (const [period, counts] of Object.entries(readUsage(stored))) for (const [key, count] of Object.entries(counts)) addUsage(this.log, period, key, count)
      },
      () => void (this.reading = null),
    )
    return this.reading
  }

  /** An answered request of `provider`. */
  add(provider: { id: string } & Pick<ProviderConfig, "mode" | "model">, input: number, output: number): void {
    const today = dayOf(this.now())
    foldDays(this.log, today)
    addUsage(this.log, today, `${provider.id}|${usageModel(provider)}`, [1, input, output])
    this.timer ??= setTimeout(() => void this.save(), SAVE_DELAY_MS)
  }

  /** Forgets every count; the monthly limits start again. */
  async reset(): Promise<void> {
    await this.ready()
    this.log = {}
    this.reading = Promise.resolve()
    await this.save()
  }

  private async save(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    await this.ready()
    // Not read: writing now would replace what is stored.
    if (this.reading) await this.storage.set(USAGE_KEY, this.log).catch(() => {})
  }
}
