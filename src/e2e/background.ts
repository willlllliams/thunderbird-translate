/**
 * End-to-end test hook of the background script, compiled only into the e2e
 * build (scripts/build.mjs --e2e <server> puts src/e2e/hooks/ in place of
 * src/hooks/; src/e2e/hooks/background.ts hands setUpE2e() over).
 *
 * Before the background script reads its settings, the hook asks the mock
 * server for the scenario of the run (GET /scenario), stores the settings of
 * the scenario (scenario-settings.ts), installs or removes the dictionary
 * packs and, for the setup guide, opens its page. It tells the server that
 * the set-up is ready, also whether i18n.getPreferredSystemLanguages()
 * exists. Afterwards it does what the probes ask (E2eMessage): keyboard
 * commands, the answer to a consent panel, changes of the settings,
 * screenshots, and handing their report to the server.
 * docs/development.md describes the runs.
 */

import type { ConsentKind } from "../shared/consent"
import type { BackgroundHookDeps } from "../hooks/background"
import { ext } from "../shared/ext"
import { type ImageMode, SETTINGS_KEY } from "../shared/settings"
import { updateSettings } from "../shared/settings-store"
import { USAGE_KEY } from "../shared/usage"
import type { KeyValueStorage } from "../background/cache"
import type { DictionaryManager } from "../offline/dictionary/manager"
import { pairKey } from "../shared/languages"
import { E2E_MARKER, WELCOME_PROBE_PARAM } from "./marker"
import { DICT_TAG } from "./release"
import { scenarioSettings } from "./scenario-settings"
import { WORKER_FILE, type WorkerResponse } from "../offline/bergamot/protocol"

declare const __E2E_SERVER__: string

/** Messages of the e2e content script; they carry no "type", so the regular handler ignores them. */
export type E2eMessage =
  | { e2e: "command"; command: "toggle-translation" | "toggle-display-mode" | "retranslate" | "summarize" }
  /** Allow in the popup what the consent panel of `kind` in the tab of the sender asks, as the user would. */
  | { e2e: "consent"; kind: ConsentKind }
  /** What "Refine with AI" in the popup sends to the tab of the sender. */
  | { e2e: "refine" }
  | { e2e: "report"; report: unknown }
  | { e2e: "log"; message: string }
  /** Answer: the scenario of the run. */
  | { e2e: "scenario" }
  /** Answer: the muted notices of the settings, after switching to Google without the dictionary or to another mode of image translation when asked. */
  | { e2e: "settings"; useGoogle?: boolean; imageMode?: ImageMode }
  /** A screenshot of the most recent window of a type (experiment e2eCapture), saved by the mock server as <name>.png. */
  | { e2e: "screenshot"; name: string; windowType: string }

async function post(path: string, body: unknown): Promise<void> {
  try {
    await fetch(`${__E2E_SERVER__}${path}`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body) })
  } catch (error) {
    console.error(`[${E2E_MARKER}] cannot reach the mock server`, error)
  }
}

/** Take a screenshot of the most recent window of `windowType` with the experiment of the test build and hand it to the mock server; a failure goes to the log. */
async function screenshot(name: string, windowType: string): Promise<void> {
  const capture = (browser as unknown as { e2eCapture?: { window(windowType: string): Promise<string> } }).e2eCapture
  try {
    if (!capture) throw new Error("the experiment e2eCapture is missing")
    await post("/screenshot", { name, dataUrl: await capture.window(windowType) })
  } catch (error) {
    await post("/log", { message: `screenshot ${name}: ${error}` })
  }
}

/** Install every pack of the mock server's release through the dictionary manager of the background script. */
async function installDictionary(dictionary: DictionaryManager): Promise<string[]> {
  const { items, error } = await dictionary.list({ tag: DICT_TAG })
  if (error !== undefined) throw error
  for (const pack of items) if (!pack.installed) await dictionary.install(pack.src, pack.tgt, undefined, undefined, { tag: DICT_TAG })
  return items.map((p) => pairKey(p.src, p.tgt))
}

/**
 * Start the real Bergamot worker and ask it to load a direction without model
 * files. The worker has to load the glue script and the wasm (CSP, zstd,
 * instantiation) before it can reject the empty model, so the expected answer
 * is "no model file"; any other answer is a failure of the engine itself.
 */
function probeBergamotWorker(): Promise<string> {
  return new Promise((resolve) => {
    const worker = new Worker(ext.runtime.getURL(WORKER_FILE))
    const timer = setTimeout(() => finish("no answer from the worker within 60 s"), 60_000)
    const finish = (answer: string) => {
      clearTimeout(timer)
      worker.terminate()
      resolve(answer)
    }
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => finish(data.ok ? "loaded" : data.error)
    worker.onerror = (event) => finish(`worker error: ${event.message}`)
    worker.postMessage({ id: 1, type: "load", key: "e2e", src: "en", tgt: "zh-Hans", files: [] })
  })
}

/** Remove every installed pack, so that the setup guide has packs to download. */
async function uninstallDictionary(dictionary: DictionaryManager): Promise<void> {
  for (const key of await dictionary.installedKeys()) {
    const [src, tgt] = key.split(">")
    await dictionary.remove(src, tgt)
  }
}

export interface E2eDeps {
  storage: KeyValueStorage
  dictionary: DictionaryManager
  runCommand: (command: string, tab?: browser.tabs.Tab) => Promise<void>
  tabs: BackgroundHookDeps["tabs"]
}

/** Allow what the consent panel of `kind` in tab `tabId` asks; the question goes over the Port, which may arrive after this message. Fails, with the reason in the log of the server, when none arrives within 5 s. */
async function allowConsent(tabs: ReturnType<E2eDeps["tabs"]>, tabId: number, kind: ConsentKind): Promise<void> {
  for (let tries = 0; tries < 50; tries++) {
    // As the popup does: the answer names the question that is asked now.
    const question = tabs.stateOf(tabId).consent?.find((q) => q.kind === kind)
    if (question && (await tabs.answerConsent(tabId, kind, question.id, true))) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const message = `no consent question of kind ${kind} in tab ${tabId} after 5 s`
  await post("/log", { message })
  throw new Error(message)
}

/** Store the test settings and install the dictionary; never rejects, failures go to the server. */
export async function setUpE2e({ storage, dictionary, runCommand, tabs }: E2eDeps): Promise<void> {
  let scenario = ""
  ext.runtime.onMessage.addListener((raw: unknown, sender: browser.runtime.MessageSender) => {
    const msg = raw as E2eMessage
    if (!msg || typeof msg !== "object" || !("e2e" in msg)) return undefined
    // The mark separates the requests before and after the command in the server's log.
    if (msg.e2e === "command") return post("/mark", { command: msg.command }).then(() => runCommand(msg.command, sender.tab))
    if (msg.e2e === "consent") return sender.tab?.id === undefined ? Promise.resolve() : allowConsent(tabs(), sender.tab.id, msg.kind)
    if (msg.e2e === "refine") {
      if (sender.tab?.id !== undefined) tabs().postToTab(sender.tab.id, { type: "refine" })
      return Promise.resolve()
    }
    if (msg.e2e === "report") return post("/report", { ...(msg.report as object), userAgent: navigator.userAgent })
    if (msg.e2e === "scenario") return Promise.resolve(scenario)
    if (msg.e2e === "screenshot") return screenshot(msg.name, msg.windowType)
    if (msg.e2e === "settings") {
      return updateSettings((s) => {
        if (msg.imageMode) s.image.mode = msg.imageMode
        if (!msg.useGoogle) return
        s.tiers = { dictionary: null, machine: "google-free", ai: null }
        s.offlineMutedPairs = []
      }).then((s) => s.offlineMutedPairs)
    }
    return post("/log", { message: msg.message })
  })
  const i18n = ext.i18n as typeof ext.i18n & { getPreferredSystemLanguages?: () => Promise<string[]> }
  const systemLanguagesApi = typeof i18n.getPreferredSystemLanguages === "function"
  try {
    scenario = await (await fetch(`${__E2E_SERVER__}/scenario`)).text()
    const welcome = scenario.startsWith("welcome")
    const offline = welcome || scenario === "missing"
    const settings = scenarioSettings(scenario, __E2E_SERVER__)
    await storage.set(SETTINGS_KEY, settings)
    // The runs share a profile: each one counts its own requests.
    await storage.remove(USAGE_KEY)
    if (offline) await uninstallDictionary(dictionary)
    if (welcome) {
      await post("/ready", { scenario, systemLanguagesApi, version: ext.runtime.getManifest().version })
      // Not awaited: the page needs this script to finish its set-up.
      const url = ext.runtime.getURL(`welcome.html?${WELCOME_PROBE_PARAM}=${scenario}`)
      ext.tabs.create({ url }).catch((error) => post("/log", { message: `cannot open the setup guide: ${error}` }))
      return
    }
    if (offline) {
      await post("/ready", { scenario, systemLanguagesApi, version: ext.runtime.getManifest().version })
      return
    }
    const packs = await installDictionary(dictionary)
    const bergamotWorker = await probeBergamotWorker()
    await post("/ready", { scenario, packs, bergamotWorker, systemLanguagesApi, version: ext.runtime.getManifest().version })
    // Diagnostics for the run log: the tabs a content script could run in.
    setTimeout(async () => {
      const tabs = await ext.tabs.query({})
      await post("/log", { message: `tabs: ${JSON.stringify(tabs.map((t) => ({ id: t.id, type: (t as { type?: string }).type, url: t.url, status: t.status })))}` })
    }, 5000)
  } catch (error) {
    await post("/ready", { error: error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error) })
  }
}
