/** Test doubles for the content side: public settings and translate() stand-ins for the TranslationController. */
import { vi } from "vitest"
import type { TranslateRequest, TranslateResponse } from "../../src/shared/messages"
import type { Tier } from "../../src/shared/providers"
import type { PublicImageSettings, PublicSettings } from "../../src/shared/settings"

export type OnTier = (tier: Tier, result: TranslateResponse) => void

/** Machine translation alone, Chinese target, bilingual. */
export const publicSettings = (over: Partial<PublicSettings> = {}): PublicSettings => ({
  uiLanguage: "auto",
  sourceLang: "auto",
  targetLang: "zh-CN",
  mode: "bilingual",
  autoTranslate: false,
  readLanguages: [],
  aiOnDemand: false,
  renderMarkdown: true,
  tiers: ["machine"],
  signatures: { machine: "google-free" },
  credentials: 0,
  precise: false,
  style: { preset: "border", color: "#4c8bf5", textColor: "", opacity: 0.85, fontScale: 1 },
  offlineMutedPairs: [],
  consent: [],
  summary: { available: false, inlineButton: false, auto: "off", collapsed: false, consent: null },
  image: imageSettings(),
  ...over,
})

/** The image settings of the content script: "off" unless the test says otherwise, the filters of the defaults. */
export const imageSettings = (over: Partial<PublicImageSettings> = {}): PublicImageSettings => ({
  mode: "off",
  sources: { inline: true, attachments: true },
  maxPerMessage: 5,
  minSide: 100,
  minArea: 40000,
  maxAspect: 8,
  skipSignature: true,
  collapsed: false,
  showUsage: true,
  consent: null,
  confirmEachMessage: false,
  maxLongEdge: 1568,
  format: "image/jpeg",
  glossary: false,
  signature: "sig",
  hostAccess: 0,
  ...over,
})

/** The given tiers with simple signatures; the AI signature follows the display mode like the real prompt kind. */
export const tieredSettings = (tiers: Tier[], over: Partial<PublicSettings> = {}): PublicSettings => {
  const mode = over.mode ?? "bilingual"
  const all: Record<Tier, string> = { dictionary: "dictionary", machine: "google-free", ai: `openai|${mode}` }
  return publicSettings({ tiers, signatures: Object.fromEntries(tiers.map((tier) => [tier, all[tier]])), ...over })
}

/** translate() that answers every requested tier at once. */
export const answering = (answer: (text: string, tier: Tier) => TranslateResponse) =>
  vi.fn(async (req: TranslateRequest, onTier: OnTier) => {
    for (const tier of req.tiers) onTier(tier, answer(req.text, tier))
  })

/** translate() whose tiers answer when the test says so; requests are keyed by paragraph text (the latest one wins). */
export function manualTranslate() {
  const waiting = new Map<string, { onTier: OnTier; done: () => void }>()
  const translate = vi.fn((req: TranslateRequest, onTier: OnTier) => new Promise<void>((done) => waiting.set(req.text, { onTier, done })))
  return {
    translate,
    answer: (text: string, tier: Tier, result: TranslateResponse) => waiting.get(text)!.onTier(tier, result),
    done: (text: string) => waiting.get(text)!.done(),
  }
}

/** An HTML mail with blocks to translate and content to leave alone; one paragraph is Chinese. */
export const HTML_MAIL = `
<div class="moz-text-html">
  <h1>Quarterly update</h1>
  <p>Hello team, the <b>report</b> is attached.</p>
  <p>   </p>
  <p>12,345.00</p>
  <p><a href="https://example.com/x">https://example.com/x</a></p>
  <p><code>npm install --save foo</code></p>
  <ul><li>First item to review</li><li>Second item, with <i>emphasis</i></li></ul>
  <table><tr><td>Cell text in a table</td><td><table><tr><td>Nested cell content</td></tr></table></td></tr></table>
  <blockquote type="cite">Quoted text from the previous mail</blockquote>
  <div>Loose text before a block<div>Inner block paragraph</div>and loose text after</div>
  <div>First line of a paragraph<br>second line<br><br>Next paragraph after blank line</div>
  <pre>const x = 1; // code in an HTML pre</pre>
  <div style="display:none">Hidden preheader text</div>
  <p translate="no">Do not translate me</p>
  <p>这是一段中文，不需要翻译。</p>
</div>`
