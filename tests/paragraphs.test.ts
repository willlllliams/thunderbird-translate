// @vitest-environment jsdom
/** Text filters, paragraph detection on quotes, tables, lists, code and plain text, rendering and exact restoration, sample translations and the styles of the message. */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { collectParagraphs, extractText, restoreLeftovers } from "../src/content/paragraphs"
import { Renderer, sampleRenderer } from "../src/content/render"
import { hasTranslatableText, unwrapPlainText } from "../src/shared/text"
import { HTML_MAIL } from "./fixtures/content"
import { shownText } from "./helpers"

const texts = (html: string) => {
  document.body.innerHTML = html
  return collectParagraphs(document.body).units.map((u) => u.text)
}
const PLAIN_MAIL = `<div class="moz-text-plain" wrap="true"><pre class="moz-quote-pre" wrap="">Hi Anna,

Thanks for the update. The meeting is moved to Thursday at 10:00, please let
everyone in your team know about the change as soon as possible.

- bring the slides
- bring the budget

Best,
Tom
</pre></div>`
const plain = (body: string) => `<div class="moz-text-plain"><pre class="moz-quote-pre" wrap="">${body}</pre></div>`

beforeEach(() => {
  document.body.innerHTML = ""
})

describe("text filters", () => {
  it("rejects empty, numeric, link-only and address-only text", () => {
    expect(hasTranslatableText("   ")).toBe(false)
    expect(hasTranslatableText("12,345.00 €")).toBe(false)
    expect(hasTranslatableText("https://example.com/path?q=1")).toBe(false)
    expect(hasTranslatableText("someone@example.com")).toBe(false)
    expect(hasTranslatableText("— — !!")).toBe(false)
    expect(hasTranslatableText("See https://example.com for details")).toBe(true)
    expect(hasTranslatableText("你好")).toBe(true)
  })

  it("joins hard-wrapped lines but keeps short lines and lists", () => {
    const src = "This line is long enough to be a hard wrapped line in mail\ncontinued here.\n- item one\nBest,\nTom"
    expect(unwrapPlainText(src)).toBe(
      "This line is long enough to be a hard wrapped line in mail continued here.\n- item one\nBest,\nTom",
    )
  })
})

describe("paragraph detection", () => {
  it.each<[string, string, string[]]>([
    ["nested quotes", `<blockquote type="cite"><p>Outer quote</p><blockquote type="cite">Inner quote text</blockquote></blockquote>`, ["Outer quote", "Inner quote text"]],
    ["a table with header, caption and cells", `<table><caption>Order summary</caption><tr><th>Item name</th></tr><tr><td>Blue chair</td></tr></table>`, ["Order summary", "Item name", "Blue chair"]],
    ["a list item with a nested list", `<ul><li>Fruits to buy<ul><li>Green apples</li></ul></li></ul>`, ["Fruits to buy", "Green apples"]],
    ["an ordered list", `<ol><li>Open the file</li><li>Save it again</li></ol>`, ["Open the file", "Save it again"]],
    ["code-only paragraphs", `<p><code>npm ci</code> <kbd>Ctrl</kbd></p><p><tt>make all</tt></p><p><samp>OK</samp><var>x</var></p>`, []],
    ["code inside prose, kept in the text", `<p>Run <code>npm ci</code> before the build</p>`, ["Run npm ci before the build"]],
    ["a preformatted HTML block with code", `<pre><code>for (const x of list) print(x)</code></pre><p>After the code</p>`, ["After the code"]],
    ["hidden and opted-out elements", `<p hidden>Hidden text</p><p style="visibility:hidden">Invisible text</p><span aria-hidden="true"></span><p class="notranslate">Brand name here</p><p>Visible text</p>`, ["Visible text"]],
    ["a span shown as a block next to inline text", `<div>Inline lead text<span style="display:block">Block span text</span></div>`, ["Inline lead text", "Block span text"]],
    ["a single <br> inside a paragraph", `<p>Line one<br>Line two</p>`, ["Line one\nLine two"]],
    ["<br> runs with whitespace in between", `<div>First part<br> <br>Second part<br><br><br>Third part</div>`, ["First part", "Second part", "Third part"]],
    ["a <br> part without letters", `<div>Only text<br><br>12.00</div>`, ["Only text"]],
    ["whitespace between blocks next to a loose run", `<div>Loose run<p>First block</p> <p>Second block</p></div>`, ["Loose run", "First block", "Second block"]],
    ["a trailing <br> run",`<p>Only one part<br><br></p>`, ["Only one part"]],
    ["inline root without blocks", `<span>Inline root text</span>`, ["Inline root text"]],
  ])("%s", (_name, html, expected) => {
    expect(texts(html)).toEqual(expected)
  })

  it("leaves an inline root alone", () => {
    document.body.innerHTML = "<span>Text inside a span root</span>"
    expect(collectParagraphs(document.body.firstElementChild as HTMLElement).units).toEqual([])
  })

  it("keeps quoted plain-text lines on their own and joins wrapped lines", () => {
    const quoted = "> This quoted line is long enough to be a hard wrapped line\n> continued in the next quoted line."
    expect(texts(plain(`On Monday Anna wrote:\n${quoted}\n\nMy answer.`))).toEqual([`On Monday Anna wrote:\n${quoted}`, "My answer."])
  })

  it("splits a plain-text mail around quote blocks inside it, in document order", () => {
    const html = `<div class="moz-text-plain"><pre class="moz-quote-pre">My reply here.\n\n<blockquote type="cite">Quoted first paragraph.\n\nQuoted second paragraph.</blockquote>\n<span> </span>\n\nAfter the quote.</pre></div>`
    document.body.innerHTML = html
    const units = collectParagraphs(document.body).units
    expect(units.map((u) => [u.text, u.pre])).toEqual([
      ["My reply here.", true],
      ["Quoted first paragraph.", true],
      ["Quoted second paragraph.", true],
      ["After the quote.", true],
    ])
  })

  it("keeps the lines of a quote rendered by Thunderbird, each with its \"> \" tag element, in one paragraph", () => {
    // Markup of Thunderbird 156 for a format=fixed quote; its lines are one paragraph, not one each.
    const cite = '<span class="moz-txt-citetags">&gt; </span>'
    const html = `<div class="moz-text-plain"><pre class="moz-quote-pre">Hello Bob,\n</pre><blockquote type="cite"><pre class="moz-quote-pre">${cite}Could you please confirm that the report will be ready\n${cite}with the client on Thursday?\n</pre></blockquote></div>`
    expect(texts(html)).toEqual(["Hello Bob,", "> Could you please confirm that the report will be ready\n> with the client on Thursday?"])
  })

  it("leaves out the \"> \" tags of a quote that Thunderbird hides, so its wrapped lines join", () => {
    // The style of Thunderbird while quotes show as a bar (mail.quoted_graphical, the default); it names an ancestor, so it applies in the document only.
    const style = '<style>.moz-text-plain[graphical-quote="true"] .moz-txt-citetags { display: none }</style>'
    const cite = '<span class="moz-txt-citetags">&gt; </span>'
    const html = `${style}<div class="moz-text-plain" graphical-quote="true"><blockquote type="cite"><pre class="moz-quote-pre">${cite}Could you please confirm that the report will be ready\n${cite}with the client on Thursday?\n</pre></blockquote></div>`
    expect(texts(html)).toEqual(["Could you please confirm that the report will be ready with the client on Thursday?"])
  })

  it("treats a pre inside .moz-text-flowed as plain text, with CRLF line ends", () => {
    expect(texts(`<div class="moz-text-flowed"><pre>First paragraph\r\n\r\nSecond paragraph</pre></div>`)).toEqual(["First paragraph", "Second paragraph"])
  })

  it("keeps the text of an element whose computed style cannot be read", () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
      throw new Error("no style")
    })
    expect(texts("<p>Still found</p>")).toEqual(["Still found"])
  })

  it("extracts text without code when asked, and keeps whitespace in pre", () => {
    document.body.innerHTML = "<p>Use <code>x</code> here</p>"
    expect(extractText(document.body.firstChild!, false, true)).toMatch(/^Use +here$/)
    document.body.innerHTML = "<pre>  a  b\n\n\n</pre>"
    expect(extractText(document.body.firstChild!, true)).toBe("  a  b")
  })

  it("does not join a line after a short one", () => {
    expect(unwrapPlainText("Short line\nnext line")).toBe("Short line\nnext line")
    // 35 Japanese characters fill 70 columns; the lines join without a space.
    const ja = "お世話になっております。来週の打ち合わせの件ですが、会議室の都合により"
    expect(unwrapPlainText(`${ja}\n月曜日の午後に変更させてください。`)).toBe(`${ja}月曜日の午後に変更させてください。`)
    expect(unwrapPlainText(`${ja}\n> 引用`)).toBe(`${ja}\n> 引用`)
    expect(unwrapPlainText("短い行\n次の行")).toBe("短い行\n次の行")
    // Korean breaks at a space.
    const ko = "안녕하세요. 다음 주 회의 건으로 연락드립니다. 회의실 사정으로"
    expect(unwrapPlainText(`${ko}\n월요일 오후로 바꿔 주세요.`)).toBe(`${ko} 월요일 오후로 바꿔 주세요.`)
    expect(unwrapPlainText("")).toBe("")
  })

  it("finds paragraph-level blocks in an HTML mail and skips non-text", () => {
    const found = texts(HTML_MAIL)
    expect(found).toEqual([
      "Quarterly update",
      "Hello team, the report is attached.",
      "First item to review",
      "Second item, with emphasis",
      "Cell text in a table",
      "Nested cell content",
      "Quoted text from the previous mail",
      "Loose text before a block",
      "Inner block paragraph",
      "and loose text after",
      "First line of a paragraph\nsecond line",
      "Next paragraph after blank line",
      "这是一段中文，不需要翻译。",
    ])
  })

  it("splits a plain-text mail into blank-line separated paragraphs", () => {
    document.body.innerHTML = PLAIN_MAIL
    const units = collectParagraphs(document.body).units
    expect(units.map((u) => u.text)).toEqual([
      "Hi Anna,",
      "Thanks for the update. The meeting is moved to Thursday at 10:00, please let everyone in your team know about the change as soon as possible.",
      "- bring the slides\n- bring the budget",
      "Best,\nTom",
    ])
    expect(units.every((u) => u.pre)).toBe(true)
  })

  it("restore() puts back the exact original DOM", () => {
    for (const html of [HTML_MAIL, PLAIN_MAIL]) {
      document.body.innerHTML = html
      const before = document.body.innerHTML
      const collected = collectParagraphs(document.body)
      expect(document.body.innerHTML).not.toBe(before) // wrappers were inserted
      collected.restore()
      expect(document.body.innerHTML).toBe(before)
    }
  })

  it("extracts text with <br> as newline and collapsed whitespace", () => {
    document.body.innerHTML = "<p>  a\n  b <br> c  </p>"
    expect(extractText(document.body.firstElementChild!)).toBe("a b\nc")
  })
})

/** Mails whose paragraphs are wrapped by the detection: inline runs, <br> parts and plain text. */
const WRAPPED = {
  "inline runs next to blocks": "<div>Lead text <b>bold</b><p>A block</p>tail text<br></div>",
  "<br>-separated parts": "<div>Part one<br>still one<br><br>Part two <a href='#'>link</a></div>",
  "a Thunderbird plain-text quote":
    '<div class="moz-text-plain"><pre class="moz-quote-pre">Hi Anna,\n\n</pre><blockquote type="cite"><pre class="moz-quote-pre"><span class="moz-txt-citetags">&gt; </span>First quoted line\n<span class="moz-txt-citetags">&gt; </span>second quoted line\n</pre></blockquote></div>',
  "plain text": plain("Hi Anna,\n\nThe meeting moved to Thursday.\n\n<blockquote type=\"cite\">Old text here\n\nMore old text</blockquote>\nBest,\nTom\n"),
  "a table and a list": "<table><tr><td>Cell one<br><br>Cell two</td></tr></table><ul><li>Item <i>one</i></li></ul>",
}

describe("rendering and restoring", () => {
  it.each(Object.entries(WRAPPED))("%s: both modes, a mode switch and a clear give back the original DOM", (_name, html) => {
    document.body.innerHTML = html
    const original = document.body.innerHTML
    const collected = collectParagraphs(document.body)
    expect(collected.units.length).toBeGreaterThan(1)
    const renderer = new Renderer(document)
    collected.units.forEach((unit, i) => renderer.showTranslation(unit, `T${i}`, i % 2 ? "bilingual" : "translation-only", "zh-CN"))
    expect(document.querySelectorAll(".tt-translation")).toHaveLength(collected.units.length)
    for (const unit of collected.units) renderer.showTranslation(unit, "again", "translation-only")
    renderer.showError(collected.units[0], "HTTP 500", "Failed", () => {})
    renderer.showLoading(collected.units[1], "Translating")
    renderer.clearAll()
    collected.restore()
    expect(document.body.innerHTML).toBe(original)
  })

  it("marks plain-text translations to keep their line breaks and sets the language", () => {
    document.body.innerHTML = plain("Hello there\n\nGood bye")
    const [unit] = collectParagraphs(document.body).units
    new Renderer(document).showTranslation(unit, "你好", "bilingual", "zh-CN")
    const node = unit.el.querySelector(".tt-translation")!
    expect(node.className).toBe("tt-translation tt-bilingual tt-style-border tt-pre")
    expect(node.getAttribute("lang")).toBe("zh-CN")
    expect(node.getAttribute("dir")).toBe("ltr")
  })

  it("gives a translation the direction of the target language, whatever its first letters; none without a language", () => {
    document.body.innerHTML = "<p>You have a new message in Teams</p><p>Second paragraph here</p>"
    const [first, second] = collectParagraphs(document.body).units
    const r = new Renderer(document)
    r.showTranslation(first, "Microsoft Teams: لديك رسالة جديدة", "bilingual", "ar")
    expect(first.el.querySelector(".tt-translation")!.getAttribute("dir")).toBe("rtl")
    r.showTranslation(first, "Microsoft Teams: لديك رسالة جديدة", "translation-only", "ar")
    expect(first.el.querySelector(".tt-translation")!.classList.contains("tt-turned")).toBe(true)
    r.showTranslation(second, "第二段", "translation-only", "zh-CN")
    expect(second.el.querySelector(".tt-translation")!.getAttribute("dir")).toBe("ltr")
    r.showTranslation(second, "第二段", "bilingual")
    expect(second.el.querySelector(".tt-translation")!.getAttribute("dir")).toBe("auto")
  })

  it("shows the original as tooltip in translation-only mode, cut after 600 characters", () => {
    const long = "word ".repeat(200).trim()
    document.body.innerHTML = `<p>Short original</p><p>${long}</p>`
    const [short, longUnit] = collectParagraphs(document.body).units
    const r = new Renderer(document)
    r.showTranslation(short, "短", "translation-only")
    r.showTranslation(longUnit, "长", "translation-only")
    expect(short.el.querySelector<HTMLElement>(".tt-only")!.title).toBe("Short original")
    const title = longUnit.el.querySelector<HTMLElement>(".tt-only")!.title
    expect(title).toBe(`${long.slice(0, 600)}…`)
    expect(short.el.querySelector(".tt-only")!.hasAttribute("lang")).toBe(false)
  })

  it("makes a mark a retry button only with a handler, and the click does not reach the page", () => {
    document.body.innerHTML = "<p>Good morning</p><p>See you</p>"
    const [a, b] = collectParagraphs(document.body).units
    const r = new Renderer(document)
    const onRetry = vi.fn()
    const onPage = vi.fn()
    document.body.addEventListener("click", onPage)
    r.showTranslation(a, "早上好", "bilingual", undefined, { kind: "fallback", label: "AI failed", title: "HTTP 401", onRetry })
    r.showTranslation(b, "再见", "bilingual", undefined, { kind: "provisional", label: "Dictionary", title: "waiting" })
    // A button, which Enter and Space press as well.
    const retry = a.el.querySelector<HTMLButtonElement>(".tt-error")!
    expect([retry.tagName, retry.type]).toEqual(["BUTTON", "button"])
    expect(a.el.querySelector<HTMLElement>(".tt-fallback")!.title).toBe("HTTP 401")
    retry.focus()
    expect(document.activeElement).toBe(retry)
    retry.click()
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onPage).not.toHaveBeenCalled()
    const tag = b.el.querySelector<HTMLElement>(".tt-tag")!
    expect([tag.tagName, tag.hasAttribute("tabindex"), tag.hasAttribute("role")]).toEqual(["SPAN", false, false])
    expect(tag.textContent).toBe("Dictionary")
  })

  it("a later content script finds the message as it was, from what an earlier one left in either mode", () => {
    const html = `<p>Good <b>morning</b></p><div>Intro<p>Block</p>tail text</div><pre>one

two</pre>`
    for (const mode of ["bilingual", "translation-only"] as const) {
      document.head.innerHTML = '<style id="tt-style-vars"></style>'
      document.body.innerHTML = html
      const before = document.body.innerHTML
      const r = new Renderer(document)
      for (const unit of collectParagraphs(document.body).units) r.showTranslation(unit, `T(${unit.text})`, mode)
      // The hidden originals count as ours: nothing is found to translate twice.
      if (mode === "translation-only") expect(collectParagraphs(document.body).units).toEqual([])
      restoreLeftovers(document.body)
      expect([mode, document.body.innerHTML]).toEqual([mode, before])
      expect(document.getElementById("tt-style-vars")).toBeNull()
    }
  })

  it("clearing a paragraph that shows nothing changes nothing", () => {
    document.body.innerHTML = "<p>Good morning</p>"
    const original = document.body.innerHTML
    const [unit] = collectParagraphs(document.body).units
    new Renderer(document).clear(unit)
    expect(document.body.innerHTML).toBe(original)
  })

  it("renders bilingual and translation-only, then restores", () => {
    document.body.innerHTML = HTML_MAIL
    const original = document.body.innerHTML
    const collected = collectParagraphs(document.body)
    const renderer = new Renderer(document)
    const [h1, p] = collected.units

    renderer.showTranslation(h1, "季度更新", "bilingual")
    const added = h1.el.querySelector(".tt-translation")!
    expect(added.textContent).toBe("季度更新")
    expect(added.classList.contains("tt-bilingual")).toBe(true)
    expect(h1.el.textContent).toContain("Quarterly update")

    renderer.showTranslation(p, "大家好，报告已附上。", "translation-only")
    expect(shownText(p.el)).toBe("大家好，报告已附上。")
    expect(p.el.querySelector("b")!.closest<HTMLElement>(".tt-original")!.hidden).toBe(true)

    // Switch modes in place.
    renderer.showTranslation(h1, "季度更新", "translation-only")
    expect(shownText(h1.el)).toBe("季度更新")
    renderer.showTranslation(p, "大家好，报告已附上。", "bilingual")
    expect(p.el.querySelector("b")?.textContent).toBe("report")

    renderer.clearAll()
    collected.restore()
    expect(document.body.innerHTML).toBe(original)
  })

  it("keeps original element nodes (not copies) after translation-only restore", () => {
    document.body.innerHTML = "<p>Click <a href='#'>here</a> to continue</p>"
    const link = document.querySelector("a")!
    const collected = collectParagraphs(document.body)
    const r = new Renderer(document)
    r.showTranslation(collected.units[0], "点击此处继续", "translation-only")
    expect(link.closest<HTMLElement>(".tt-original")!.hidden).toBe(true)
    r.clearAll()
    collected.restore()
    expect(document.querySelector("a")).toBe(link)
  })
})

describe("sample translations of a page", () => {
  it("show in the style of the settings and the interface language, each paragraph replacing what it showed", () => {
    document.body.innerHTML = "<div id=box><p>Hello</p></div>"
    const box = document.getElementById("box")!
    const p = box.querySelector("p")!
    const sample = sampleRenderer(box, { preset: "dashed", color: "#112233", textColor: "", opacity: 0.9, fontScale: 1 })
    sample.loading(p, "…")
    sample.show(p, "Hallo", "bilingual")
    expect(box.style.getPropertyValue("--tt-color")).toBe("#112233")
    expect(Array.from(p.querySelectorAll(".tt-translation, .tt-loading"), (el) => [el.className, el.getAttribute("lang")])).toEqual([["tt-translation tt-bilingual tt-style-dashed tt-flow", "en"]])
  })
})

describe("the styles of the message", () => {
  it("use logical sides, so lines and gaps stand at the start of a right-to-left translation", () => {
    const css = readFileSync(join(__dirname, "..", "static", "content.css"), "utf8")
    const rules = Array.from(css.matchAll(/([^{}]+)\{([^}]*)\}/g), ([, selector, body]) => [selector.trim(), body] as const)
    const physical = rules.flatMap(([selector, body]) => (body.match(/^\s*[\w-]*-(?:left|right)[\w-]*\s*:/gm) ?? []).map((property) => `${selector.split("\n").at(-1)} ${property.trim()}`))
    // The spinner turns a circle with one transparent side.
    expect(physical).toEqual([".tt-loading border-right-color:"])
  })
})

describe("the hidden originals of translation only", () => {
  it("stay hidden whatever the styles of the message say about spans", () => {
    const css = readFileSync(join(__dirname, "..", "static", "content.css"), "utf8")
    expect(css).toMatch(/\.tt-original\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/)
  })
})
