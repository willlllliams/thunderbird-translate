/**
 * Numbers and names the documents state, checked against the code: the number of AI provider presets, the extension name, the interface
 * languages and the keyboard shortcuts. The 12 READMEs share their structure, so a translated README states a number
 * on the same lines as README.md.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { CONTENT_REQUESTS } from "../src/background/router"
import { SUPPORTED_LOCALES } from "../src/shared/locales"
import { PROVIDER_PRESETS, tierOf } from "../src/shared/providers"

const root = join(__dirname, "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")
const READMES = ["README.md", ...readdirSync(join(root, "readmes")).map((name) => `readmes/${name}`)]
const readmeOf = (locale: string) => (locale === "en" ? "README.md" : `readmes/README.${locale.replace("_", "-")}.md`)
const DOCS = readdirSync(join(root, "docs"))
  .filter((name) => name.endsWith(".md"))
  .map((name) => `docs/${name}`)
const STORE = readdirSync(join(root, "store"))
  .filter((name) => name.endsWith(".md"))
  .map((name) => `store/${name}`)

/** A text of the interface with its $1, $2, … filled in. */
const fill = (template: string, ...args: string[]) => args.reduce((text, arg, i) => text.replace(`$${i + 1}`, arg), template)

/** Line numbers (from 1) of the lines of `text` that contain `number` as a number of its own. */
const linesWith = (text: string, number: number) =>
  text.split("\n").flatMap((line, i) => (new RegExp(`(^|[^\\d.])${number}(?![\\d.]\\d)`).test(line) ? [i + 1] : []))

describe("facts in the documents", () => {
  it("count the AI provider presets as the provider table does", () => {
    const ai = PROVIDER_PRESETS.filter((p) => tierOf(p) === "ai")
    const presets = ai.length
    const readme = read("README.md")
    expect([/(\d+) AI provider presets/, /\| (\d+) AI providers \|/, /\| AI \| (\d+) presets \|/].map((pattern) => Number(readme.match(pattern)?.[1]))).toEqual([presets, presets, presets])
    const lines = linesWith(readme, presets)
    expect(lines).toHaveLength(3)
    for (const file of READMES) expect([file, linesWith(read(file), presets)]).toEqual([file, lines])
    // The package description gives a lower bound.
    const atLeast = Number((JSON.parse(read("package.json")) as { description: string }).description.match(/(\d+)\+ AI providers/)?.[1])
    expect(presets).toBeGreaterThanOrEqual(atLeast)
    for (const [file, pattern] of [["store/listing.md", /(\d+) AI (?:services|presets)/g], ["store/listing.zh-CN.md", /(\d+) 个 AI /g]] as const) {
      expect([file, [...read(file).matchAll(pattern)].map((m) => Number(m[1]))]).toEqual([file, [presets, presets]])
    }
    // The page where the user gets a key, as the settings page links it.
    for (const file of [...READMES, "docs/providers.md"]) expect([file, ai.filter((p) => p.docsUrl && !read(file).includes(`(${p.docsUrl})`)).map((p) => p.id)]).toEqual([file, []])
  })

  it("count the interface languages as the locale table does, with a README and a locale file for each", () => {
    const languages = SUPPORTED_LOCALES.length
    const readme = read("README.md")
    expect(Number(readme.match(/Interface in (\d+) languages/)?.[1])).toBe(languages)
    const line = readme.split("\n").findIndex((l) => l.startsWith("- Interface in")) + 1
    for (const file of READMES) expect([file, linesWith(read(file), languages).includes(line)]).toEqual([file, true])
    expect(READMES).toHaveLength(languages)
    expect(readdirSync(join(root, "locales")).filter((name) => name.endsWith(".json")).map((name) => name.replace(".json", "")).sort()).toEqual([...SUPPORTED_LOCALES].sort())
    const development = read("docs/development.md")
    expect(Number(development.match(/The README exists in the same (\d+) languages/)?.[1])).toBe(languages)
    const table = [...development.matchAll(/^\| `([a-z]{2}(?:_[A-Z]{2})?)` \| /gm)].map((m) => m[1])
    expect(table).toEqual([...SUPPORTED_LOCALES])
  })

  it("name the extension '<name> for Thunderbird' in every interface language, as the add-on site requires, and title each README with it", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const name = (JSON.parse(read(`locales/${locale}.json`)) as { extensionName: string }).extensionName
      // Thunderbird appears once, at the end, after the word for "for" of the language.
      expect([locale, /^\S.* (for|para|pour|für|для|cho) Thunderbird$/u.test(name), name.split("Thunderbird").length]).toEqual([locale, true, 2])
      expect([locale, name.startsWith("Thunderbird")]).toEqual([locale, false])
      expect([locale, read(readmeOf(locale)).split("\n")[0]]).toEqual([locale, `# ${name}`])
    }
    expect((JSON.parse(read("locales/en.json")) as { extensionName: string }).extensionName).toBe("Multi Translate for Thunderbird")
  })

  it("name the keyboard shortcuts of the manifest, and no other", () => {
    const commands = (JSON.parse(read("static/manifest.json")) as { commands: Record<string, { suggested_key?: { default: string } }> }).commands
    // The summary has no key of its own.
    const keys = Object.values(commands).flatMap((c) => (c.suggested_key ? [c.suggested_key.default] : []))
    expect(keys).toEqual(["Alt+A", "Alt+S", "Alt+R"])
    for (const file of READMES) {
      const table = [...read(file).matchAll(/^\| (Alt\+\w) \|/gm)].map((m) => m[1])
      expect([file, table]).toEqual([file, keys])
    }
    for (const file of [...READMES, ...DOCS, "locales/en.json"]) {
      const named = new Set([...read(file).matchAll(/\bAlt\+\w+/g)].map((m) => m[0]))
      for (const key of named) expect([file, key, keys.includes(key)]).toEqual([file, key, true])
    }
  })

  it("list in the development guide the requests a content script gets answered, as CONTENT_REQUESTS holds them", () => {
    const sentence = read("docs/development.md").match(/It gets answers only to the \w+ requests it sends, (.+?) \(`CONTENT_REQUESTS`\)/)?.[1] ?? ""
    const named = [...sentence.matchAll(/`(\w+)`/g)].map((m) => m[1])
    expect(named.sort()).toEqual([...CONTENT_REQUESTS].sort())
  })

  it("state in the reviewer notes the version of the manifest as the one the webext-linter run checked (the run itself is a step of the release, see development.md)", () => {
    const version = (JSON.parse(read("static/manifest.json")) as { version: string }).version
    expect(read("store/reviewer-notes.md").match(/webext-linter [\d.]+ on the xpi of (\d+\.\d+\.\d+)/)?.[1]).toBe(version)
    expect(read("store/reviewer-notes.zh-CN.md").match(/webext-linter [\d.]+ 检查 (\d+\.\d+\.\d+) 的 xpi/)?.[1]).toBe(version)
  })

  it("name only functions the sources have", () => {
    const sources = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts")).map((name) => read(`src/${name}`)).join("\n")
    for (const file of [...DOCS, ...STORE]) {
      const names = [...read(file).matchAll(/`(?:[\w.]+\.)?(\w+)\([^`]*\)`/g)].map((m) => m[1])
      expect([file, names.filter((name) => !sources.includes(name))]).toEqual([file, []])
    }
  })

  it("quote in settings.md the errors of a missing consent or host access and the note about the limit of images as the extension shows them", () => {
    const en = JSON.parse(read("locales/en.json")) as Record<string, string>
    const settings = read("docs/settings.md")
    for (const text of [fill(en.errConsentRequired, "<service>"), fill(en.errHostPermission, "<host>"), fill(en.imageLimitCount, "5")]) expect(settings).toContain(`"${text}"`)
  })

  it("quote in the reviewer notes the error texts and the labels the extension shows, in English and Chinese", () => {
    for (const [file, locale] of [["store/reviewer-notes.md", "en"], ["store/reviewer-notes.zh-CN.md", "zh_CN"]]) {
      const m = JSON.parse(read(`locales/${locale}.json`)) as Record<string, string>
      const notes = read(file)
      expect([file, notes.includes(fill(m.errApiKeyRequired, "OpenAI"))]).toEqual([file, true])
      // The error without host access is quoted up to the host.
      expect([file, notes.includes(m.errHostPermission.split("$1")[0].trimEnd())]).toEqual([file, true])
      for (const key of ["buttonAddProvider", "buttonUse", "buttonAllowHost", "buttonPreciseOn", "imageConsentAllow", "sectionProviders", "providerDictionary"]) {
        expect([file, key, notes.includes(`“${m[key]}”`) || notes.includes(`"${m[key]}"`)]).toEqual([file, key, true])
      }
    }
  })

  it("say that remote images take part, in the hints of the image settings and in settings.md", () => {
    const en = JSON.parse(read("locales/en.json")) as Record<string, string>
    for (const key of ["hintImage", "tipImageInline"]) expect([key, /remote/.test(en[key])]).toEqual([key, true])
    expect(read("docs/settings.md")).not.toContain("Remote images are not translated")
    expect(read("docs/settings.md")).not.toContain("remote images are not translated")
  })

  it("name in the privacy policy the image attachments that are sent and every button that asks for a host", () => {
    const en = read("store/privacy-policy.md")
    const zh = read("store/privacy-policy.zh-CN.md")
    expect(en).not.toMatch(/recipients and attachments of a message are never sent/)
    expect(zh).not.toContain("收件人和附件从不发送")
    for (const label of ["Allow access", "Read models", "Test connection", "Test image", "Next", "Skip this step"]) expect([label, en.includes(`"${label}"`)]).toEqual([label, true])
    for (const label of ["授权访问", "读取模型列表", "测试连接", "测试图片", "下一步", "跳过此步"]) expect([label, zh.includes(`“${label}”`)]).toEqual([label, true])
  })

  it("name in every README the section of the usage and the buttons that ask for a host as the interface does", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const m = JSON.parse(read(`locales/${locale}.json`)) as Record<string, string>
      for (const key of ["sectionUsage", "buttonReadModels", "buttonAllowHost", "buttonTest", "buttonNext"]) expect([locale, key, read(readmeOf(locale)).includes(m[key])]).toEqual([locale, key, true])
    }
  })

  it("say in the privacy section of every README that the settings page checks the free routes with the sentence of Test connection", () => {
    const line = read("README.md").split("\n").findIndex((l) => l.startsWith("- Two lists come from the network"))
    expect(line).toBeGreaterThan(0)
    const lengths = new Set(READMES.map((file) => read(file).split("\n").length))
    expect(lengths.size).toBe(1)
    for (const locale of SUPPORTED_LOCALES) {
      const button = (JSON.parse(read(`locales/${locale}.json`)) as { buttonTest: string }).buttonTest
      expect([locale, read(readmeOf(locale)).split("\n")[line].includes(button)]).toEqual([locale, true])
    }
  })
})
