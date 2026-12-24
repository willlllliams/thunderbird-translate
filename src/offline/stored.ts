/** The localized errors of the offline stores (dictionary/store.ts, bergamot/store.ts). */

import { LocalizedError } from "../shared/errors"
import type { MessageKey } from "../shared/i18n"

/** What went wrong, in the words of the browser or the server. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error)
}

/** Runs the work of a store, which fails with the localized error `key` and the cause as its detail. */
export function failingWith(key: MessageKey) {
  return async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation()
    } catch (error) {
      throw new LocalizedError(key, [], errorText(error))
    }
  }
}
