/**
 * The buttons of the settings page and the setup guide that ask a service something with its configuration on the
 * page, saved or not: "Test connection", "Test image" and "Read models".
 */

import { h } from "../shared/dom"
import { describeError } from "../shared/errors"
import { getI18n, type MessageKey, t } from "../shared/i18n"
import type { ProviderConfig } from "../shared/settings"
import { requestHostAccess } from "./host-access"
import type { SettingsSession } from "./session"

/** Box for the answer to such a button. */
export const resultBox = (): HTMLElement => h("div", { className: "test-result", "aria-live": "polite" })

/** Why a service did not answer: a title, then reason, server message, suggestions and URL on their own lines. */
export function showFailure(box: HTMLElement, description: string | undefined, title: MessageKey = "testFailed"): void {
  const text = description?.trim() ? description : describeError(undefined, getI18n())
  const [reason, ...rest] = text.split("\n").filter((line) => line.trim())
  box.className = `test-result fail${box.classList.contains("reach") ? " reach" : ""}`
  box.replaceChildren(
    h("div", { className: "test-title", text: t(title) }),
    h("div", { className: "test-reason", text: reason }),
    ...rest.map((line) => h("div", { className: "test-line", text: line })),
  )
}

type Answer = { ok: true } | { ok: false; error: string }

interface Probe<A extends Answer> {
  button: HTMLButtonElement
  box: HTMLElement
  /** The service. */
  id: string
  /** The request to the background script. */
  ask: (config: ProviderConfig) => Promise<A | undefined>
  /** What `box` shows of the answer. */
  done: (answer: Extract<A, { ok: true }>) => string
  /** The title above the reason of a failure; "Connection test failed" when absent. */
  failed?: MessageKey
}

/**
 * Asks the service and shows its answer. Called first thing in a click handler: the permission to connect to the host
 * is asked for in it, and Thunderbird grants that only from a user action.
 */
export async function probe<A extends Answer>(session: SettingsSession, { button, box, id, ask, done, failed }: Probe<A>): Promise<void> {
  const config = { ...session.provider(id) }
  const access = requestHostAccess(id, config)
  box.className = "test-result"
  box.textContent = t("probeRunning")
  button.disabled = true
  try {
    // Without the permission the background script refuses and says why.
    await access
    const answer = await ask(config)
    if (answer?.ok) {
      box.textContent = done(answer as Extract<A, { ok: true }>)
      box.className = "test-result ok"
    } else showFailure(box, answer?.error, failed)
  } catch (error) {
    showFailure(box, describeError(error, getI18n()), failed)
  } finally {
    button.disabled = false
  }
}
