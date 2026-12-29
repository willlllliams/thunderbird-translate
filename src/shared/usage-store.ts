/** The record of the usage (usage.ts), as the popup and the settings page read it from storage.local. */

import { ext } from "./ext"
import { onStored } from "./settings-store"
import { readUsage, USAGE_KEY, type UsageLog } from "./usage"

/** Calls `show` with the record now and after every change. */
export async function followUsage(show: (log: UsageLog) => void): Promise<void> {
  onStored(USAGE_KEY, (stored) => show(readUsage(stored)))
  show(readUsage((await ext.storage.local.get(USAGE_KEY))[USAGE_KEY]))
}
