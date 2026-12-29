/**
 * The content scripts connected to the background script, by tab: their
 * Ports, the translation state each tab reports, the badge of the header
 * button that shows whether a tab is translated, and the messages to one
 * tab or to every content script. Each content script is a session of its
 * own for the translation of images (background/images.ts), opened when it
 * connects and forgotten when it goes away. A tab also counts the remote
 * images its content script could read with the access to remote images,
 * which the popup offers while the count is above 0, and keeps the questions
 * of its consent panels after "Allow…" until the popup answers them, each with
 * an id that changes with the question. What the user leaves open in a message
 * is noted (background/left-open.ts), and a content script that starts in it
 * again is told.
 */

import type { AskedQuestion, ConsentKind, ConsentQuestion } from "../shared/consent"
import { ext, isExtensionPage } from "../shared/ext"
import { t } from "../shared/i18n"
import type { MailContext } from "../shared/mail-context"
import { CONTENT_PORT_NAME, IDLE_TAB_STATE, type ImageRequest, type ImageResponse, isPortReport, type PortPush, type PortReport, type TabState, type TranslateRequest, type TranslateResponse } from "../shared/messages"
import type { Tier } from "../shared/providers"
import type { PublicSettings } from "../shared/settings"
import type { SummaryResponse } from "../shared/summary"
import type { LeftOpen } from "./left-open"

export interface TabRegistryDeps {
  /** Settles once the settings are read: translations and the first settings of a content script wait for it. */
  ready: () => Promise<void>
  /** The settings a content script gets. */
  publicSettings: () => PublicSettings
  /** Registers the message of a tab for precise translation; `tabId` of a content script, none for the sample of a page. */
  setContext: (context: MailContext, bypassCache: boolean, tabId?: number) => void
  /**
   * Translates one paragraph and reports each tier; `sample`: the request comes from a page of the extension (the trial
   * of the setup guide), not from a message; `signal` aborts once its Port went away, so nothing more is sent for it.
   */
  translate: (request: TranslateRequest, onTier: (tier: Tier, result: TranslateResponse) => void, options: { sample: boolean; signal: AbortSignal }) => Promise<void>
  /** The summary of the message displayed in a tab, of its text; `fresh`: past the cache; `signal` aborts once its Port went away; `cachedOnly`: from the cache or not at all. */
  summarize: (text: string, tabId: number, fresh: boolean, signal: AbortSignal, cachedOnly: boolean) => Promise<SummaryResponse>
  /** What the user left open in the message displayed in a tab. */
  leftOpen: (tabId: number) => LeftOpen
  /** A content script connected in a tab: the session of its images. */
  openSession: (session: string, tabId: number) => void
  /** An image of the message displayed in a tab, for the content script `session`. */
  image: (session: string, tabId: number, request: ImageRequest) => Promise<ImageResponse>
  /** The popup allowed what a consent panel of the content script `session` asked: recorded before the answer goes to the panel. */
  grantConsent: (session: string, question: ConsentQuestion) => Promise<void>
  /** "Allow…" in a consent panel of the message in `tab`: the popup of the message opens, which shows the question. */
  consentAsked: (tab: browser.tabs.Tab) => void
  /** The content script `session` went away. */
  forgetSession: (session: string) => void
  /** The last question of the consent panels of `tabId` is answered, withdrawn or gone with its content script. */
  consentOver: (tabId: number) => void
  /** A click in the message of `tab` asks for the access to remote images, which only a page of the extension can request. */
  remoteAccess: (tab: browser.tabs.Tab) => void
}

export interface TabRegistry {
  /** For runtime.onConnect: a content script connected. */
  connect(port: browser.runtime.Port): void
  /** What a tab reported last; IDLE_TAB_STATE for a tab without content script. */
  stateOf(tabId: number): TabState
  /** A message to the content scripts of one tab: toggle or retranslate. */
  postToTab(tabId: number, msg: PortPush): void
  /** A message to every content script. */
  broadcast(msg: PortPush): void
  /** Draws the badge of every connected tab again, e.g. in a new interface language. */
  redrawBadges(): void
  /** The popup answered the question `id` of the consent panel of `kind` in tab `tabId`: recorded when allowed, then told to the panel; false when no such question is open (it changed or went). */
  answerConsent(tabId: number, kind: ConsentKind, id: number, allowed: boolean): Promise<boolean>
}

/** What connected in a tab: the content script of its message, or a page of the extension that translates its own sample text. */
interface Client {
  port: browser.runtime.Port
  tab: browser.tabs.Tab
  tabId: number
  /** The content script as a session; none for a page of the extension. */
  session?: string
  /** Aborts once the Port went away: what it asked for and is still waiting in a queue is not sent. */
  signal: AbortSignal
  /** What is left open in the message of a content script. */
  left?: LeftOpen
}

function safePost(port: browser.runtime.Port, msg: PortPush): void {
  try {
    port.postMessage(msg)
  } catch {
    // The content script went away.
  }
}

export function createTabRegistry({ ready, publicSettings, setContext, translate, summarize, leftOpen, openSession, image, grantConsent, consentAsked, forgetSession, consentOver, remoteAccess }: TabRegistryDeps): TabRegistry {
  const ports = new Map<number, Set<browser.runtime.Port>>()
  let sessions = 0
  const tabStates = new Map<number, TabState>()
  /** The remote images waiting for the access, by tab. */
  const remoteImages = new Map<number, number>()
  let lastQuestion = 0
  /** The content scripts, by session, and the questions of their consent panels that wait for the popup. */
  const sessionPorts = new Map<string, { port: browser.runtime.Port; tabId: number; questions: Map<ConsentKind, AskedQuestion> }>()

  // One colour for every badge, before the first of them: Thunderbird draws a text whose colour comes later in its own red first.
  void ext.messageDisplayAction.setBadgeBackgroundColor({ color: "#4c8bf5" })

  async function updateBadge(tabId: number): Promise<void> {
    const active = tabStates.get(tabId)?.active
    try {
      await ext.messageDisplayAction.setBadgeText({ tabId, text: active ? t("badgeOn") : "" })
    } catch {
      // Tab already closed.
    }
  }

  /** Tells that no question is left in `tabId`, if none is. */
  function questionsGone(tabId: number): void {
    if (![...sessionPorts.values()].some((own) => own.tabId === tabId && own.questions.size > 0)) consentOver(tabId)
  }

  /** The requests of a client: translations and the message as context; the summary, images and consent panels only of the message on screen. */
  function serve({ port, tab, tabId, session, signal, left }: Client, msg: PortReport): void {
    const noMessage = () => Promise.reject(new Error("no message"))
    switch (msg.type) {
      case "context":
        setContext(msg.context, msg.bypassCache === true, session ? tabId : undefined)
        break
      case "translate":
        // A failure of the translation itself, not of a tier (each tier reports its own): the request still ends.
        void ready()
          .then(() => translate(msg.request, (tier, result) => safePost(port, { type: "tier", id: msg.id, tier, result }), { sample: !session, signal }))
          .catch(() => {})
          .finally(() => safePost(port, { type: "done", id: msg.id }))
        break
      case "summary": {
        const result = session ? ready().then(() => summarize(msg.text, tabId, msg.bypassCache === true, signal, msg.cachedOnly === true)) : noMessage()
        void result.catch((): SummaryResponse => ({ ok: false, error: t("errUnknown") })).then((answer) => safePost(port, { type: "summary", id: msg.id, result: answer }))
        break
      }
      case "summaryOpen":
        left?.note("summary", msg.open)
        break
      case "image": {
        const result = session ? ready().then(() => image(session, tabId, msg.image)) : noMessage()
        void result.catch((): ImageResponse => ({ status: "error", error: t("errUnknown") })).then((answer) => safePost(port, { type: "imageResult", id: msg.id, result: answer }))
        break
      }
      case "consentAsk": {
        const own = session && sessionPorts.get(session)
        if (!own || (msg.question?.kind !== "text" && msg.question?.kind !== "image")) break
        own.questions.set(msg.question.kind, { ...msg.question, id: ++lastQuestion })
        consentAsked(tab)
        break
      }
      case "consentClosed":
        if (session) {
          sessionPorts.get(session)?.questions.delete(msg.kind)
          questionsGone(tabId)
        }
        break
      case "remoteImages":
        if (session) remoteImages.set(tabId, Number.isInteger(msg.count) && msg.count > 0 ? msg.count : 0)
        break
      case "remoteAccess":
        if (session) remoteAccess(tab)
        break
    }
  }

  /** The settings to a Port that just connected, once they are read. */
  const sendSettings = (port: browser.runtime.Port) =>
    void ready()
      .then(() => safePost(port, { type: "settings", settings: publicSettings() }))
      .catch(() => {})

  /** What the user left open in the message, to its content script, after the settings. */
  const sendLeftOpen = (port: browser.runtime.Port, left: LeftOpen) =>
    void ready()
      .then(() => left.read())
      .then((parts) => (parts.translation || parts.summary) && safePost(port, { type: "restore", ...parts }))
      .catch(() => {})

  function connect(port: browser.runtime.Port): void {
    if (port.name !== CONTENT_PORT_NAME) return
    const tab = port.sender?.tab
    const tabId = tab?.id
    if (!tab || tabId === undefined) return
    const session = isExtensionPage(port.sender) ? undefined : `${tabId}:${++sessions}`
    if (session) {
      openSession(session, tabId)
      sessionPorts.set(session, { port, tabId, questions: new Map() })
    }
    const gone = new AbortController()
    const left = session ? leftOpen(tabId) : undefined
    const client = { port, tab, tabId, session, signal: gone.signal, left }
    if (!ports.has(tabId)) ports.set(tabId, new Set())
    ports.get(tabId)!.add(port)
    tabStates.set(tabId, { ...IDLE_TAB_STATE, connected: true })
    remoteImages.delete(tabId)
    void updateBadge(tabId)

    port.onMessage.addListener((msg) => {
      if (!isPortReport(msg)) return
      if (msg.type !== "state") return serve(client, msg)
      const wasActive = tabStates.get(tabId)?.active
      tabStates.set(tabId, { connected: true, ...msg.state })
      // Progress reports come many times a second; the badge only shows whether the tab is translated.
      if (msg.state.active === wasActive) return
      void updateBadge(tabId)
      left?.note("translation", msg.state.active)
    })
    port.onDisconnect.addListener(() => {
      gone.abort()
      if (session) {
        forgetSession(session)
        sessionPorts.delete(session)
        questionsGone(tabId)
      }
      const set = ports.get(tabId)
      set?.delete(port)
      if (!set || set.size === 0) {
        ports.delete(tabId)
        tabStates.delete(tabId)
        remoteImages.delete(tabId)
        void updateBadge(tabId)
      }
    })
    sendSettings(port)
    if (left) sendLeftOpen(port, left)
  }

  return {
    connect,
    stateOf: (tabId) => {
      const state = tabStates.get(tabId) ?? IDLE_TAB_STATE
      const remote = remoteImages.get(tabId) ?? 0
      const consent = [...sessionPorts.values()].flatMap((own) => (own.tabId === tabId ? [...own.questions.values()] : []))
      return { ...state, ...(remote > 0 ? { remoteImages: remote } : {}), ...(consent.length > 0 ? { consent } : {}) }
    },
    async answerConsent(tabId, kind, id, allowed) {
      let answered = false
      for (const [session, own] of sessionPorts) {
        const question = own.tabId === tabId ? own.questions.get(kind) : undefined
        if (question?.id !== id) continue
        own.questions.delete(kind)
        // A consent that cannot be recorded is no consent: the background script would refuse the requests.
        const recorded = allowed && (await grantConsent(session, question).then(() => true, () => false))
        safePost(own.port, { type: "consentAnswer", kind, allowed: recorded })
        answered = true
      }
      if (answered) questionsGone(tabId)
      return answered
    },
    postToTab(tabId, msg) {
      for (const port of ports.get(tabId) ?? []) safePost(port, msg)
    },
    broadcast(msg) {
      for (const set of ports.values()) for (const port of set) safePost(port, msg)
    },
    redrawBadges() {
      for (const tabId of tabStates.keys()) void updateBadge(tabId)
    },
  }
}
