/** The registry of the content scripts (background/tabs.ts) for the tests of what goes through it. */
import { createTabRegistry, type TabRegistry, type TabRegistryDeps } from "../../src/background/tabs"
import { createDefaultSettings, toPublicSettings } from "../../src/shared/settings"
import { backgroundPort } from "./browser"

/** A registry with the default settings that does nothing for a request beyond what `deps` give. */
export const tabRegistry = (deps: Partial<TabRegistryDeps> = {}): TabRegistry =>
  createTabRegistry({
    ready: async () => {},
    publicSettings: () => toPublicSettings(createDefaultSettings()),
    setContext: () => {},
    translate: async () => {},
    summarize: async () => ({ ok: false, error: "no summary here" }),
    leftOpen: () => ({ read: async () => ({ translation: false, summary: false }), note: () => {} }),
    openSession: () => {},
    image: async () => ({ status: "error", error: "no images here" }),
    grantConsent: async () => {},
    consentAsked: () => {},
    forgetSession: () => {},
    consentOver: () => {},
    remoteAccess: () => {},
    ...deps,
  })

/** The Port of a content script, or with an address of a page of the extension, connected to `tabs`; takes the arguments of backgroundPort(). */
export function connectPort(tabs: TabRegistry, ...args: Parameters<typeof backgroundPort>) {
  const port = backgroundPort(...args)
  tabs.connect(port as unknown as browser.runtime.Port)
  return port
}
