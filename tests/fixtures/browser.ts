/** The WebExtension API (`browser`) of Thunderbird as the background script, the extension pages and the content script see it. */
import { vi } from "vitest"
import { type BackgroundRequest, CONTENT_PORT_NAME, type PortPush, type PortReport } from "../../src/shared/messages"
import { FIXED_HOSTS, KEYED_HOSTS } from "../../src/shared/hosts"
import { fakeEvent } from "./events"
import { fakeStorageArea, type StorageAreaOptions, type StorageChanges } from "./storage"

/** A content script's Port as the background script sees it: `send` delivers a report of the content script, `posted` lists what the background pushed. */
export function backgroundPort(tabId: number | undefined, name = CONTENT_PORT_NAME, url?: string) {
  const onMessage = fakeEvent<[unknown]>()
  const onDisconnect = fakeEvent<[]>()
  const posted: PortPush[] = []
  return {
    name,
    sender: { ...(tabId === undefined ? {} : { tab: { id: tabId } }), ...(url ? { url } : {}) },
    posted,
    // A Port copies what it carries.
    postMessage: (msg: PortPush) => void posted.push(structuredClone(msg)),
    onMessage,
    onDisconnect,
    send: (msg: PortReport) => onMessage.fire(msg),
    disconnect: () => onDisconnect.fire(),
  }
}

export type BackgroundPort = ReturnType<typeof backgroundPort>

/** The Port of a content script or page as it sees it: `push` delivers a message of the background script, `posted` lists what the page reported. */
export function pagePort() {
  const onMessage = fakeEvent<[unknown]>()
  const onDisconnect = fakeEvent<[]>()
  const postMessage = vi.fn((_msg: PortReport) => {})
  return {
    postMessage,
    onMessage,
    onDisconnect,
    push: (msg: PortPush) => onMessage.fire(msg),
    disconnect: () => onDisconnect.fire(),
    posted: <T extends PortReport["type"]>(type: T) =>
      postMessage.mock.calls.map(([msg]) => msg).filter((msg): msg is Extract<PortReport, { type: T }> => msg.type === type),
  }
}

/** A pagePort() whose background script answers every tier of a translation request with "[zh] <text>". */
export function translatingPort() {
  const port = pagePort()
  port.postMessage.mockImplementation((m: PortReport) => {
    if (m.type !== "translate") return
    queueMicrotask(() => {
      for (const tier of m.request.tiers) port.push({ type: "tier", id: m.id, tier, result: { ok: true, text: `[zh] ${m.request.text}` } })
      port.push({ type: "done", id: m.id })
    })
  })
  return port
}

export interface FakeBrowserOptions {
  /** storage.local at the start. */
  stored?: Record<string, unknown>
  storage?: Omit<StorageAreaOptions, "onChanged" | "areaName">
  /** i18n.getUILanguage(). */
  uiLanguage?: string
  /** i18n.getPreferredSystemLanguages(); absent with null, as in older Thunderbird versions. */
  systemLanguages?: string[] | null
  /** Answer of runtime.sendMessage(). */
  respond?: (req: BackgroundRequest) => unknown
  /** runtime.connect(); absent without it. */
  connect?: (info: { name: string }) => unknown
  /** What tabs.query() reports; with { active: true }, `activeTabs`; with { url }, the tabs whose url starts as the pattern before its "*". */
  tabs?: { id?: number; type?: string; url?: string }[]
  activeTabs?: { id?: number }[]
  /** What tabs.getCurrent() reports. */
  currentTab?: { id?: number }
  /**
   * Optional host permissions granted at the start; the host permissions of the manifest are granted too. By default
   * the hosts of the key services (KEYED_HOSTS), as an update from 3.0, where they were host permissions of the
   * manifest, keeps them granted.
   */
  granted?: string[]
  /** Answer of the user to permissions.request(); true by default. */
  allowRequest?: boolean
}

export function fakeBrowser({
  stored = {},
  storage = {},
  uiLanguage = "en-US",
  systemLanguages = null,
  respond,
  connect,
  tabs = [],
  activeTabs = [],
  currentTab = { id: 7 },
  granted = [...KEYED_HOSTS],
  allowRequest = true,
}: FakeBrowserOptions = {}) {
  const storageChanged = fakeEvent<[StorageChanges, string]>()
  const local = fakeStorageArea(stored, { ...storage, onChanged: storageChanged })
  const events = {
    connect: fakeEvent<[unknown]>(),
    /** runtime.onMessage: the message and its sender. */
    message: fakeEvent<[unknown, unknown?]>(),
    installed: fakeEvent<[{ reason: string }]>(),
    command: fakeEvent<[string, { id?: number }?]>(),
  }
  /** URLs of the tabs opened with tabs.create() and ids of those closed with tabs.remove(). */
  const created: string[] = []
  const removed: number[] = []
  /** Host permissions: those of the manifest and the optional ones granted. */
  const origins = new Set([...FIXED_HOSTS, ...granted])
  /** As Gecko matches them: a host is covered by its own pattern or by the pattern of every host of its scheme. */
  const covered = (origin: string) => origins.has(origin) || origins.has(`${origin.split("//")[0]}//*/*`)
  const windowRemoved = fakeEvent<[number]>()
  let lastWindow = 0
  const permissionAdded = fakeEvent<[{ origins?: string[] }]>()
  const permissionRemoved = fakeEvent<[{ origins?: string[] }]>()
  const api = {
    runtime: {
      getURL: (path: string) => `moz-extension://test/${path}`,
      sendMessage: vi.fn(async (req: BackgroundRequest) => respond?.(req)),
      openOptionsPage: vi.fn(),
      ...(connect ? { connect } : {}),
      onConnect: events.connect,
      onMessage: events.message,
      onInstalled: events.installed,
    },
    storage: { local: { get: local.get, set: local.set, remove: local.remove }, onChanged: storageChanged },
    tabs: {
      query: vi.fn(async (info: { active?: boolean; url?: string } = {}) => (info.active ? activeTabs : info.url ? tabs.filter((tab) => tab.url?.startsWith(info.url!.replace(/\*$/, ""))) : tabs)),
      update: vi.fn(async (_id: number, _details: { url?: string; active?: boolean }) => ({})),
      create: vi.fn(async ({ url }: { url: string }) => {
        created.push(url)
        return {}
      }),
      getCurrent: async () => currentTab,
      remove: vi.fn(async (id: number) => void removed.push(id)),
      insertCSS: vi.fn(async (_tabId: number, _details: object) => {}),
      executeScript: vi.fn(async (_tabId: number, _details: object) => []),
    },
    windows: {
      create: vi.fn(async (_options: object) => ({ id: ++lastWindow })),
      update: vi.fn(async (_id: number, _info: object) => ({})),
      remove: vi.fn(async (id: number) => void windowRemoved.fire(id)),
      onRemoved: windowRemoved,
    },
    commands: { onCommand: events.command },
    i18n: { getUILanguage: () => uiLanguage, ...(systemLanguages ? { getPreferredSystemLanguages: async () => systemLanguages } : {}) },
    messageDisplayAction: {
      setTitle: vi.fn(async (_details: { title: string }) => {}),
      setBadgeText: vi.fn(async (_details: { tabId: number; text: string }) => {}),
      setBadgeBackgroundColor: vi.fn(async (_details: { tabId: number; color: string }) => {}),
      openPopup: vi.fn(async (_options?: { windowId?: number }) => true),
    },
    messageDisplayScripts: { register: vi.fn(async (_options: object) => ({ unregister: async () => {} })) },
    permissions: {
      contains: vi.fn(async ({ origins: asked = [] }: { origins?: string[] }) => asked.every(covered)),
      // A host covered already is not recorded by itself, as in Gecko.
      request: vi.fn(async ({ origins: asked = [] }: { origins?: string[] }) => {
        const fresh = asked.filter((origin) => !covered(origin))
        if (fresh.length === 0) return true
        if (!allowRequest) return false
        for (const origin of fresh) origins.add(origin)
        permissionAdded.fire({ origins: fresh })
        return true
      }),
      remove: vi.fn(async ({ origins: removedOrigins = [] }: { origins?: string[] }) => {
        for (const origin of removedOrigins) origins.delete(origin)
        permissionRemoved.fire({ origins: removedOrigins })
        return true
      }),
      getAll: vi.fn(async () => ({ origins: [...origins], permissions: [] as string[] })),
      onAdded: permissionAdded,
      onRemoved: permissionRemoved,
    },
  }
  return { api, local, events, created, removed, origins }
}

export type FakeBrowser = ReturnType<typeof fakeBrowser>

/** fakeBrowser() as the global `browser`, which shared/ext.ts reads at every call. */
export function stubBrowser(options: FakeBrowserOptions = {}): FakeBrowser {
  const browser = fakeBrowser(options)
  vi.stubGlobal("browser", browser.api)
  return browser
}

/** Turns of the event loop that work left by a test gets to end in; an IndexedDB request takes one turn. */
export const SETTLE_TURNS = 50

/** Let work that waits for no timer end: promise chains and IndexedDB requests. */
export async function settle(turns = SETTLE_TURNS): Promise<void> {
  for (let turn = 0; turn < turns; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
}
