// Screenshots for the listing on addons.thunderbird.net: node tools/store-screenshots/shoot.mjs [name ...]
//
// Opens each page in headless Chrome at 1280×800 (tools/lib/stage.mjs) and writes store/screenshots/*.png; run npm run
// build first. Names of shots as arguments (1-bilingual 9-summary) take only those again. The pages are the real pages
// of the extension over a stand-in for Thunderbird's WebExtension API (stub.js). The message is a made-up German email
// with made-up names and example.com addresses, the sample of the README animations (tools/readme-gif/): the AI tier
// answers in Markdown, with a list and a bold date. The images shot takes the message with the chart of those
// animations (tools/readme-gif/samples.js), with precise translation and image translation "On". No Thunderbird or
// Mozilla logo appears.
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { root, withStage } from "../lib/stage.mjs"

const out = join(root, "store", "screenshots")

/** The body of the sample message: five paragraphs. */
const UNITS = 5
const SHOTS = [
  { name: "1-bilingual", url: "/__shots/mail.html?shot=bilingual", ready: `frame('body').querySelectorAll('.tt-translation').length === ${UNITS} && frame('body').querySelector('.tt-translation strong') !== null && !frame('body').querySelector('.tt-loading, .tt-provisional')` },
  { name: "2-translation-only", url: "/__shots/mail.html?shot=translation-only", ready: `frame('body').querySelectorAll('.tt-translation.tt-only').length === ${UNITS} && frame('body').querySelector('.tt-translation strong') !== null && !frame('body').querySelector('.tt-loading, .tt-provisional')` },
  { name: "3-provisional-tiers", url: "/__shots/mail.html?shot=provisional", ready: `frame('body').querySelectorAll('.tt-translation.tt-provisional').length >= ${UNITS - 1}` },
  { name: "4-popup", url: "/__shots/mail.html?shot=popup", ready: `frame('body').querySelectorAll('.tt-translation').length === ${UNITS} && !frame('body').querySelector('.tt-loading, .tt-provisional') && document.querySelector('iframe.popup').contentDocument.getElementById('status')?.textContent.trim().length > 0`, after: "const popup = document.querySelector('iframe.popup'); popup.style.height = `${popup.contentDocument.documentElement.scrollHeight + 2}px`" },
  { name: "5-settings-tiers", url: "/options.html?shot=settings", ready: "document.querySelector('#providerPanel h3') !== null && document.getElementById('tier-ai').value === 'openai'", after: "window.scrollTo(0, document.querySelector('main section').getBoundingClientRect().top + window.scrollY - 76)" },
  { name: "6-setup-guide", url: "/welcome.html?shot=welcome", ready: "/OpenAI/.test(document.getElementById('demoStatus')?.textContent ?? '')" },
  { name: "7-consent", url: "/__shots/mail.html?shot=consent", ready: "frame('body').querySelector('.tt-consent') !== null" },
  // The style section is at the end of the settings page: the space below it lets the page scroll it to the top.
  { name: "8-settings-markdown", url: "/options.html?shot=settings", ready: "document.querySelector('#providerPanel h3') !== null && document.getElementById('renderMarkdown').checked", after: "document.body.style.paddingBottom = '400px'; window.scrollTo(0, document.getElementById('renderMarkdown').closest('section').getBoundingClientRect().top + window.scrollY - 76)" },
  { name: "9-summary", url: "/__shots/mail.html?shot=summary", ready: `frame('body').querySelectorAll('.tt-translation').length === ${UNITS} && !frame('body').querySelector('.tt-loading, .tt-provisional') && frame('body').querySelector('.tt-summary li') !== null` },
  { name: "10-images", url: "/__shots/mail.html?shot=images", ready: "frame('body').querySelectorAll('.tt-translation').length >= 2 && !frame('body').querySelector('.tt-loading, .tt-provisional') && frame('body').querySelector('.tt-image-result table td') !== null" },
  { name: "11-usage", url: "/options.html?shot=usage", ready: "document.querySelectorAll('#usageList table').length === 3", after: "window.scrollTo(0, document.getElementById('usage').getBoundingClientRect().top + window.scrollY - 76)" },
]

const FRAME = "const frame = (id) => document.getElementById(id).contentDocument;"
const only = process.argv.slice(2)
const unknown = only.filter((name) => !SHOTS.some((s) => s.name === name))
if (unknown.length > 0) throw new Error(`no such shot: ${unknown.join(", ")}`)
mkdirSync(out, { recursive: true })
const stage = {
  port: 9339,
  folders: { "/__shots/": join(root, "tools", "store-screenshots"), "/__gif/": join(root, "tools", "readme-gif") },
  scripts: ["/__shots/stub.js"],
  profile: join(root, ".cache", "store-screenshots-profile"),
}
await withStage(stage, async (open) => {
  for (const shot of SHOTS.filter((s) => only.length === 0 || only.includes(s.name))) {
    const page = await open(shot.url, { width: 1280, height: 800 })
    await page.until(`(() => { ${FRAME} return ${shot.ready} })()`, shot.name, "(document.getElementById('body')?.contentDocument ?? document).body.innerHTML.slice(0, 1500)")
    if (shot.after) await page.evaluate(`(() => { ${shot.after} })()`)
    // Transitions of the renderer and the demo end.
    await new Promise((r) => setTimeout(r, 700))
    await page.screenshot(join(out, `${shot.name}.png`))
    console.log(`store/screenshots/${shot.name}.png`)
    page.close()
  }
})
