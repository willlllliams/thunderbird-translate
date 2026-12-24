/**
 * Image translation in the background script (background/images.ts): animation by content, the encoding attempts,
 * data: URIs, the codec of the background page, the filters on the bytes, the cache and its keys, the consent checked
 * again, the limits per message and their rounds, the answer and the test image; the request of the AI SDK with an
 * image part (translators/llm.ts); the requests over the Port (tabs.ts), the test request (router.ts), the part of a
 * message (displayed.ts) and the glossary of precise translation (service.ts).
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { PersistentCache } from "../src/background/cache"
import { HeldImages } from "../src/background/remote-images"
import { browserCodec, encodeAttempts, type ImageDeps, ImageService, readImageAnswer } from "../src/background/images"
import { dataBytes, imageSize, isAnimated, sniffImageType } from "../src/background/image-format"
import { createHandlers } from "../src/background/router"
import { displayedMessage, messagePart } from "../src/background/displayed"
import { createTabRegistry } from "../src/background/tabs"
import { type ImageAnswer, type ImageInput, llmReadImage } from "../src/background/translators/llm"
import type { LlmCallOptions } from "../src/background/translators/llm"
import { ENGLISH } from "../src/shared/i18n"
import { IMAGE_MAX_BYTES } from "../src/shared/image"
import { createMailContext } from "../src/shared/mail-context"
import type { ImageRequest, ImageResponse } from "../src/shared/messages"
import { createDefaultSettings, defaultImageSettings, resolveProviderConfig, type Settings, toPublicSettings } from "../src/shared/settings"
import { backgroundPort, stubBrowser } from "./fixtures/browser"
import { allowed, anthropicMessage, chatCompletion, createService, jsonResponse, memoryStorage, nextTask, until } from "./helpers"

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0))

/** A GIF of `frames` 1 × 1 images, with a graphic control extension before each when `extension`. */
function gif(frames: number, extension = false): Uint8Array<ArrayBuffer> {
  const bytes = [...ascii("GIF89a"), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]
  for (let i = 0; i < frames; i++) {
    if (extension) bytes.push(0x21, 0xf9, 4, 0, 0, 0, 0, 0)
    bytes.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x80, 0, 0, 0, 255, 255, 255, 2, 2, 0x4c, 0x01, 0)
  }
  bytes.push(0x3b)
  return new Uint8Array(bytes)
}

/** A PNG of about `size` bytes and 400 × 200 pixels unless `pixels` says otherwise: IHDR, an acTL chunk when `animated`, then IDAT. */
function png(size = 5000, animated = false, pixels: [number, number] = [400, 200]): Uint8Array<ArrayBuffer> {
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const chunk = (type: string, length: number, data: number[] = new Array(length).fill(7)) => [...u32(length), ...ascii(type), ...data, 0, 0, 0, 0]
  const header = [...u32(pixels[0]), ...u32(pixels[1]), 8, 6, 0, 0, 0]
  const bytes = [0x89, ...ascii("PNG\r\n\x1a\n"), ...chunk("IHDR", 13, header),...(animated ? chunk("acTL", 8) : []), ...chunk("IDAT", Math.max(0, size - 45))]
  return new Uint8Array(bytes)
}

/** A WebP with a VP8X chunk whose flags are `flags`. */
const webp = (flags: number) => new Uint8Array([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP8X"), 10, 0, 0, 0, flags, 0, 0, 0])

describe("the bytes of an image", () => {
  it("tells animated images by their content", () => {
    expect(isAnimated(gif(1))).toBe(false)
    expect(isAnimated(gif(2))).toBe(true)
    expect(isAnimated(gif(3, true))).toBe(true)
    expect(isAnimated(gif(1, true))).toBe(false)
    // Cut after the first frame, or in the middle of a block: the frames it holds.
    const cut = gif(2)
    expect(isAnimated(cut.subarray(0, 40))).toBe(false)
    expect(isAnimated(cut.subarray(0, 20))).toBe(false)
    expect(isAnimated(new Uint8Array([...ascii("GIF89a"), 1, 0, 1, 0, 0, 0, 0, 0x99]))).toBe(false)
    expect(isAnimated(webp(0x02))).toBe(true)
    expect(isAnimated(webp(0x10))).toBe(false)
    expect(isAnimated(new Uint8Array([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP8 ")]))).toBe(false)
    expect(isAnimated(png(100, true))).toBe(true)
    expect(isAnimated(png(100))).toBe(false)
    expect(isAnimated(png(100).subarray(0, 30))).toBe(false)
    expect(isAnimated(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(false)
  })

  it("skips the sub-blocks of a GIF by their lengths, up to the image descriptor after them", () => {
    // One frame and a million bytes of sub-blocks, whose bytes would read as image descriptors (0x2c) one by one.
    const blocks = new Array(4000).fill([255, ...new Array(255).fill(0x2c)]).flat()
    const big = new Uint8Array([...gif(1).subarray(0, -6), 2, ...blocks, 0, 0x3b])
    expect(isAnimated(big)).toBe(false)
    // A second image after the same blocks is found.
    const frame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x80, 0, 0, 0, 255, 255, 255, 2, 2, 0x4c, 0x01, 0]
    expect(isAnimated(new Uint8Array([...gif(1).subarray(0, -6), 2, ...blocks, 0, ...frame, 0x3b]))).toBe(true)
  })

  it("encodes at the long edge with the quality of the settings, then lower qualities, then three smaller sizes", () => {
    const s = { maxLongEdge: 1568, quality: 0.85 }
    expect(encodeAttempts(3136, 1000, s, true)).toEqual([
      { width: 1568, height: 500, quality: 0.85 },
      { width: 1568, height: 500, quality: 0.7 },
      { width: 1568, height: 500, quality: 0.55 },
      { width: 1254, height: 400, quality: 0.55 },
      { width: 1004, height: 320, quality: 0.55 },
      { width: 803, height: 256, quality: 0.55 },
    ])
    // A smaller image keeps its size; a low quality of the settings stays the lowest; PNG has no quality to lower.
    expect(encodeAttempts(400, 200, { maxLongEdge: 1568, quality: 0.6 }, true).map((a) => a.quality)).toEqual([0.6, 0.55, 0.55, 0.55, 0.55])
    expect(encodeAttempts(400, 200, { maxLongEdge: 1568, quality: 0.5 }, true)[0]).toEqual({ width: 400, height: 200, quality: 0.5 })
    expect(encodeAttempts(400, 200, s, false)).toEqual([
      { width: 400, height: 200, quality: 0.85 },
      { width: 320, height: 160, quality: 0.85 },
      { width: 256, height: 128, quality: 0.85 },
      { width: 205, height: 102, quality: 0.85 },
    ])
    expect(encodeAttempts(5000, 1, s, true)[5]).toEqual({ width: 803, height: 1, quality: 0.55 })
  })

  it("reads the bytes of a base64 data: URI only", () => {
    expect(dataBytes("data:image/png;base64,AAEC")).toEqual({ bytes: new Uint8Array([0, 1, 2]), type: "image/png" })
    expect(dataBytes("data:IMAGE/JPEG;name=a.jpg;base64,AA\nEC")).toEqual({ bytes: new Uint8Array([0, 1, 2]), type: "image/jpeg" })
    for (const uri of ["data:image/svg+xml,<svg/>", "data:text/plain;base64,AAEC", "data:image/png;base64,A", "mailbox:///x"]) expect(dataBytes(uri)).toBeNull()
  })
})

describe("the codec of the background page", () => {
  afterEach(() => vi.unstubAllGlobals())

  /** createImageBitmap and OffscreenCanvas stand-ins that record their calls. */
  function stubCanvas() {
    const calls: unknown[][] = []
    const bitmap = (width: number, height: number) => ({ width, height, close: vi.fn(() => calls.push(["close", width, height])) })
    vi.stubGlobal("createImageBitmap", vi.fn(async (source: unknown, options?: { resizeWidth: number; resizeHeight: number }) => (calls.push(["createImageBitmap", options ?? null]), options ? bitmap(options.resizeWidth, options.resizeHeight) : (source as object) instanceof Blob ? bitmap(800, 600) : source)))
    class Canvas {
      constructor(readonly width: number, readonly height: number) {
        calls.push(["canvas", width, height])
      }
      getContext() {
        const ctx: Record<string, unknown> = {}
        for (const name of ["fillRect", "drawImage", "fillText"]) ctx[name] = (...args: unknown[]) => calls.push([name, ...args.map((a) => (typeof a === "object" && a ? "bitmap" : a)), ctx.fillStyle])
        return ctx
      }
      async convertToBlob(options: { type: string; quality?: number }) {
        calls.push(["convertToBlob", options])
        return new Blob(["x"], { type: options.type })
      }
    }
    vi.stubGlobal("OffscreenCanvas", Canvas)
    return calls
  }

  it("decodes a blob, scales with high quality and encodes JPEG on white", async () => {
    const calls = stubCanvas()
    const bitmap = await browserCodec.decode(new Blob(["png"]))
    expect([bitmap.width, bitmap.height]).toEqual([800, 600])
    const blob = await browserCodec.encode(bitmap, 400, 300, "image/jpeg", 0.85)
    expect(blob.type).toBe("image/jpeg")
    expect(calls).toEqual([
      ["createImageBitmap", null],
      ["canvas", 400, 300],
      ["fillRect", 0, 0, 400, 300, "#fff"],
      ["createImageBitmap", { resizeWidth: 400, resizeHeight: 300, resizeQuality: "high" }],
      ["drawImage", "bitmap", 0, 0, 400, 300, "#fff"],
      ["close", 400, 300],
      ["convertToBlob", { type: "image/jpeg", quality: 0.85 }],
    ])
  })

  it("draws an image of its own size as it is, and PNG without a ground", async () => {
    const calls = stubCanvas()
    const bitmap = await browserCodec.decode(new Blob(["png"]))
    calls.length = 0
    await browserCodec.encode(bitmap, 800, 600, "image/png", 0.85)
    expect(calls).toEqual([
      ["canvas", 800, 600],
      ["drawImage", "bitmap", 0, 0, 800, 600, undefined],
      ["convertToBlob", { type: "image/png", quality: 0.85 }],
    ])
  })

  it("draws the test image: TEST 42 in black on white, as PNG", async () => {
    const calls = stubCanvas()
    expect((await browserCodec.testImage()).type).toBe("image/png")
    expect(calls).toEqual([["canvas", 160, 48], ["fillRect", 0, 0, 160, 48, "#fff"], ["fillText", "TEST 42", 12, 25, "#000"], ["convertToBlob", { type: "image/png" }]])
  })
})

/** What the model answers about the chart of the tests. */
const TABLE = "| Original | Translation |\n| --- | --- |\n| Umsatz | Revenue |"

/** Precise translation with OpenAI, allowed to receive images, in mode "ask". */
function settingsWithImages(over: (s: Settings) => void = () => {}): Settings {
  const s = createDefaultSettings("en")
  s.tiers.ai = "openai"
  s.providers.openai = { enabled: true, apiKey: "sk-image", baseURL: "", model: "" }
  s.precise.enabled = true
  s.imageConsent = ["openai"]
  s.targetLang = "en"
  over(s)
  // Each with the host it sends to, as the settings record the consent.
  s.imageConsent = allowed(s, ...s.imageConsent)
  return s
}

/** A codec whose decoded images have `size` and whose encoded files have `bytes(attempt)` bytes. */
function fakeCodec(size = { width: 400, height: 200 }, bytes: (width: number, quality: number) => number = () => 2000) {
  const codec = {
    encoded: [] as unknown[][],
    closed: 0,
    decode: vi.fn(async () => ({ ...size, close: () => void codec.closed++ })),
    encode: vi.fn(async (_bitmap: unknown, width: number, height: number, type: string, quality: number) => {
      codec.encoded.push([width, height, type, quality])
      return new Blob([new Uint8Array(bytes(width, quality))], { type })
    }),
    testImage: vi.fn(async () => new Blob([png(200)], { type: "image/png" })),
  }
  return codec
}

/** The message the tab shows, as messageDisplay gives it (displayed.ts). */
const shownMessage = (id: number, headerMessageId = `${id}@example.com`) => ({ id, headerMessageId })

/** The image service over `settings`, a message whose part "1.2" is `file`, and a model that answers `answer`. */
function service({ settings = settingsWithImages(), file = new File([png()], "chart.png", { type: "image/png" }), answer = async () => ({ text: TABLE, usage: { input: 1036, output: 80 }, truncated: false }), codec = fakeCodec(), deps = {} }: { settings?: Settings; file?: File; answer?: (image: ImageInput, text: string, opts: LlmCallOptions) => Promise<ImageAnswer>; codec?: ReturnType<typeof fakeCodec>; deps?: Partial<ImageDeps> } = {}) {
  const cache = new PersistentCache(memoryStorage(), 100, 10)
  const read = vi.fn(answer)
  const part = vi.fn(async (_message: number, _part: string) => file)
  const recordConsent = vi.fn(async (ids: string[]) => void (settings.imageConsent = [...settings.imageConsent, ...allowed(settings, ...ids)]))
  const glossary = vi.fn(async (_context: string) => [{ source: "Umsatz", target: "Revenue" }])
  const images = new ImageService({ getSettings: () => settings, cache, read, displayed: async () => shownMessage(42), part, recordConsent, glossary, codec, sleep: async () => {}, ...deps })
  const ask = (over: Partial<ImageRequest> = {}, session = "s1") => images.request(session, 3, { source: { part: "1.2" }, width: 400, height: 200, index: 1, action: "translate", round: 1, ...over })
  return { images, settings, cache, read, part, codec, recordConsent, glossary, ask }
}

describe("an image request", () => {
  it("sends the image as JPEG with the system prompt, the user text and the options of the image settings, and caches the answer", async () => {
    const { ask, read, part, codec } = service()
    expect(await ask({ action: "peek" })).toEqual({ status: "ready" })
    expect(read).not.toHaveBeenCalled()
    expect(await ask()).toEqual({ status: "done", text: TABLE, service: "OpenAI", cached: false, usage: { input: 1036, output: 80 } })
    expect(part).toHaveBeenCalledWith(42, "1.2")
    expect(codec.encoded).toEqual([[400, 200, "image/jpeg", 0.85]])
    const [image, text, opts] = read.mock.calls[0]
    expect(image).toEqual({ bytes: new Uint8Array(2000), mediaType: "image/jpeg" })
    expect(text).toBe("Image 1 of the email. Target language: English.")
    expect(opts).toMatchObject({ systemPrompt: expect.stringContaining("Output format (follow exactly):"), targetLanguageName: "English", timeoutMs: 90_000, maxOutputTokens: 1024 })
    expect(opts.provider).toMatchObject({ id: "openai", model: "gpt-6-luna", thinking: false })
    expect(codec.closed).toBe(1)
    // The cache answers a peek and a request; the image is still read on this computer, nothing is sent.
    expect(await ask({ action: "peek" })).toEqual({ status: "done", text: TABLE, service: "OpenAI", cached: true })
    expect(await ask({ round: 2 })).toEqual({ status: "done", text: TABLE, service: "OpenAI", cached: true })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it("forgets the cached answer for a fresh peek and passes the cache for a fresh request", async () => {
    const { ask, read } = service()
    await ask()
    expect(await ask({ action: "peek", fresh: true })).toEqual({ status: "ready" })
    expect(await ask({ action: "peek" })).toEqual({ status: "ready" })
    await ask({ round: 2 })
    expect((await ask({ round: 3, fresh: true })).status).toBe("done")
    expect(read).toHaveBeenCalledTimes(3)
  })

  it("leaves out small files and animated images quietly, and sends the first frame when the settings ask for it", async () => {
    expect(await service({ file: new File([png(3000)], "a.png", { type: "image/png" }) }).ask()).toEqual({ status: "skipped", reason: ENGLISH.t("imageTooFewBytes"), quiet: true })
    const animated = new File([png(6000, true)], "a.png", { type: "image/png" })
    expect(await service({ file: animated }).ask({ action: "peek" })).toEqual({ status: "skipped", reason: ENGLISH.t("imageAnimated"), quiet: true })
    const firstFrame = service({ file: animated, settings: settingsWithImages((s) => (s.image.animated = "firstFrame")) })
    expect((await firstFrame.ask()).status).toBe("done")
    expect(firstFrame.codec.decode).toHaveBeenCalledTimes(1)
    expect(await service({ settings: settingsWithImages((s) => (s.image.minKB = 0)), file: new File([gif(1)], "a.gif", { type: "image/gif" }) }).ask({ action: "peek" })).toEqual({ status: "ready" })
  })

  it("says it cannot read a part that is no image, a message that is gone, an image that does not decode or encode", async () => {
    const unreadable = { status: "skipped", reason: ENGLISH.t("imageUnreadable") }
    expect(await service({ file: new File(["<html>"], "a.html", { type: "text/html" }) }).ask()).toEqual(unreadable)
    expect(await service({ deps: { displayed: async () => null } }).ask()).toEqual(unreadable)
    expect(await service({ deps: { part: async () => Promise.reject(new Error("no part")) } }).ask()).toEqual(unreadable)
    const broken = fakeCodec()
    broken.decode.mockRejectedValueOnce(new Error("TIFF"))
    expect(await service({ codec: broken }).ask()).toEqual(unreadable)
    const failing = fakeCodec()
    failing.encode.mockRejectedValueOnce(new Error("canvas"))
    const s = service({ codec: failing })
    expect(await s.ask()).toEqual(unreadable)
    expect(failing.closed).toBe(1)
    expect(s.read).not.toHaveBeenCalled()
  })

  it("reads a data: URI without asking Thunderbird, and leaves out one that is not base64", async () => {
    const s = service()
    const data = `data:image/png;base64,${Buffer.from(png()).toString("base64")}`
    expect((await s.ask({ source: { data } })).status).toBe("done")
    expect(s.part).not.toHaveBeenCalled()
    expect(await s.ask({ source: { data: "data:image/svg+xml,<svg/>" } })).toEqual({ status: "skipped", reason: ENGLISH.t("imageUnreadable") })
  })

  it("lowers the quality, then the size, and leaves out an image still above the limit", async () => {
    const codec = fakeCodec({ width: 3136, height: 1000 }, (width, quality) => (width <= 1004 && quality <= 0.55 ? 1000 * 1024 : 2000 * 1024))
    const s = service({ codec })
    expect((await s.ask()).status).toBe("done")
    expect(codec.encoded.map(([w, , , q]) => [w, q])).toEqual([[1568, 0.85], [1568, 0.7], [1568, 0.55], [1254, 0.55], [1004, 0.55]])
    const tooLarge = service({ codec: fakeCodec(undefined, () => 1600 * 1024) })
    expect(await tooLarge.ask()).toEqual({ status: "skipped", reason: ENGLISH.t("imageTooLarge", [1500]) })
    expect(tooLarge.read).not.toHaveBeenCalled()
  })

  it("uploads JPEG to xAI when the settings choose WebP, and sends the detail to OpenAI", async () => {
    const xai = service({ settings: settingsWithImages((s) => ((s.tiers.ai = "xai"), (s.providers.xai = { enabled: true, apiKey: "k", baseURL: "", model: "" }), (s.imageConsent = ["xai"]), (s.image.format = "webp"))) })
    await xai.ask()
    expect(xai.codec.encoded[0][2]).toBe("image/jpeg")
    const openai = service({ settings: settingsWithImages((s) => ((s.image.detail = "high"), (s.image.format = "png"))) })
    await openai.ask()
    expect(openai.read.mock.calls[0][0]).toEqual({ bytes: new Uint8Array(2000), mediaType: "image/png", providerOptions: { openai: { imageDetail: "high" } } })
  })

  it("names an image without text and keeps the mark of an answer cut at its limit, also from the cache", async () => {
    const noText = service({ answer: async () => ({ text: "**NO_TEXT**", truncated: false }) })
    expect(await noText.ask()).toEqual({ status: "noText", service: "OpenAI" })
    expect(await noText.ask({ action: "peek" })).toEqual({ status: "noText", service: "OpenAI" })
    const cut = service({ answer: async () => ({ text: "```markdown\n| a |\n```", truncated: true }) })
    expect(await cut.ask()).toEqual({ status: "done", text: "| a |", service: "OpenAI", cached: false, truncated: true })
    expect(await cut.ask({ action: "peek" })).toEqual({ status: "done", text: "| a |", service: "OpenAI", cached: true, truncated: true })
    // An answer that only looks like the cached form stays as it is.
    const odd = service({ answer: async () => ({ text: '{"text": not JSON', truncated: false }) })
    await odd.ask()
    expect(await odd.ask({ action: "peek" })).toEqual({ status: "done", text: '{"text": not JSON', service: "OpenAI", cached: true })
  })

  it("reads what the answer says", () => {
    expect(readImageAnswer("<think>hm</think>\nNO_TEXT.")).toEqual({ noText: true, text: "NO_TEXT." })
    expect(readImageAnswer("`NO_TEXT`").noText).toBe(true)
    expect(readImageAnswer("NO_TEXT here")).toEqual({ noText: false, text: "NO_TEXT here" })
    expect(readImageAnswer('{"text": broken')).toEqual({ noText: false, text: '{"text": broken' })
  })

  it("fails with the description of the error, and lets the image be sent again", async () => {
    let calls = 0
    const s = service({ answer: async () => (++calls === 1 ? Promise.reject(Object.assign(new Error("Unauthorized: sk-image"), { statusCode: 401 })) : { text: TABLE, truncated: false }) })
    const first = await s.ask()
    expect(first.status).toBe("error")
    expect((first as { error: string }).error).toContain("Unauthorized")
    expect((first as { error: string }).error).not.toContain("sk-image")
    expect((await s.ask()).status).toBe("done")
  })

  it("does nothing while image translation does not apply", async () => {
    const off = { status: "skipped", reason: ENGLISH.t("imageOff"), quiet: true }
    for (const change of [(s: Settings) => (s.image.mode = "off"), (s: Settings) => (s.precise.enabled = false), (s: Settings) => (s.providers.openai.model = "gpt-3.5-turbo-instruct-no"), (s: Settings) => (s.tiers.ai = null)]) {
      const s = service({ settings: settingsWithImages(change) })
      const answer = await s.ask()
      if (answer.status === "done") continue
      expect(answer).toEqual(off)
      expect(s.part).not.toHaveBeenCalled()
    }
    expect(await service({ settings: settingsWithImages((s) => ((s.tiers.ai = "zhipu"), (s.providers.zhipu.enabled = true))) }).ask()).toEqual(off)
  })
})

describe("the cache key of an image", () => {
  const changes: [string, (s: Settings) => void][] = [
    ["output", (s) => (s.image.output = "both")],
    ["images without text", (s) => (s.image.noText = "describe")],
    ["original shown", (s) => (s.image.showSource = false)],
    ["long edge", (s) => (s.image.maxLongEdge = 1024)],
    ["format", (s) => (s.image.format = "png")],
    ["quality", (s) => (s.image.quality = 0.7)],
    ["detail", (s) => (s.image.detail = "low")],
    ["answer length", (s) => (s.image.maxOutputTokens = 512)],
    ["model", (s) => (s.image.model = "gpt-4.1")],
    ["endpoint", (s) => (s.providers.openai.baseURL = "https://proxy.example/v1")],
    ["prompt", (s) => (s.prompts.image = "Read the image for {{to}}.")],
    ["target language", (s) => (s.targetLang = "ja")],
    ["temperature", (s) => (s.providers.openai.temperature = 0.9)],
  ]

  it.each(changes)("changes with the %s", async (_name, change) => {
    const s = service()
    await s.ask()
    change(s.settings)
    expect(await s.ask({ action: "peek" })).toEqual({ status: "ready" })
  })

  it("stays for a filter of the content script and for the limits", async () => {
    const s = service()
    await s.ask()
    Object.assign(s.settings.image, { minSide: 20, maxPerMessage: 1, maxImageKB: 4000, concurrency: 4 })
    expect((await s.ask({ action: "peek" })).status).toBe("done")
  })

  it("holds the message with the context switch on, and the glossary goes with the image", async () => {
    const s = service()
    await s.ask({ context: "mail-1" })
    expect(s.read.mock.calls[0][1]).toBe("Image 1 of the email. Target language: English.\nGlossary, use these translations:\n- Umsatz → Revenue")
    expect(s.glossary).toHaveBeenCalledWith("mail-1")
    expect(await s.ask({ action: "peek", context: "mail-2" })).toEqual({ status: "ready" })
    expect((await s.ask({ action: "peek", context: "mail-1" })).status).toBe("done")
    expect(await s.ask({ action: "peek" })).toEqual({ status: "ready" })
    // Off: one result for the image in every message, and no glossary.
    s.settings.image.useContext = false
    await s.ask({ context: "mail-1", round: 2 })
    expect(s.read.mock.calls[1][1]).toBe("Image 1 of the email. Target language: English.")
    expect((await s.ask({ action: "peek", context: "mail-9" })).status).toBe("done")
    // A failing glossary is no glossary.
    const failing = service({ deps: { glossary: async () => Promise.reject(new Error("gone")) } })
    await failing.ask({ context: "mail-1" })
    expect(failing.read.mock.calls[0][1]).toBe("Image 1 of the email. Target language: English.")
  })
})

describe("the consent for images", () => {
  it("is checked again here: without it nothing is sent, a peek still works", async () => {
    const s = service({ settings: settingsWithImages((x) => (x.imageConsent = [])) })
    expect(await s.ask({ action: "peek" })).toEqual({ status: "ready" })
    const refused = await s.ask()
    expect(refused).toEqual({ status: "error", error: expect.stringContaining(ENGLISH.t("errImageConsent", ["OpenAI"]).split(".")[0]) })
    expect(s.read).not.toHaveBeenCalled()
    // Recorded in the settings, then sent.
    await s.images.grant("s1", ["openai"], false)
    expect(s.recordConsent).toHaveBeenCalledWith(["openai"], undefined)
    expect((await s.ask()).status).toBe("done")
    // Taken back on the settings page: asked again.
    s.settings.imageConsent = []
    expect((await s.ask({ round: 2, fresh: true })).status).toBe("error")
  })

  it("holds for one message only with \"confirm each message\", even for a service allowed before", async () => {
    const s = service({ settings: settingsWithImages((x) => (x.image.confirmEachMessage = true)) })
    expect((await s.ask()).status).toBe("error")
    await s.images.grant("s1", ["openai"], true, ["api.openai.com"])
    expect(s.recordConsent).not.toHaveBeenCalled()
    expect((await s.ask()).status).toBe("done")
    // Another content script, another message: asked again.
    expect((await s.ask({ round: 1, fresh: true }, "s2")).status).toBe("error")
    s.images.forget("s1")
    expect((await s.ask({ fresh: true })).status).toBe("error")
  })

  it("C3: holds for one message only at the host the panel named", async () => {
    const s = service({ settings: settingsWithImages((x) => (x.image.confirmEachMessage = true)), deps: { hasOrigin: async () => true } })
    s.images.open("s1", 3)
    await s.images.grant("s1", ["openai"], true, ["api.openai.com"])
    s.settings.providers.openai.baseURL = "https://other.example/v1"
    expect(await s.ask()).toEqual({ status: "error", error: expect.stringContaining(ENGLISH.t("errImageConsent", ["OpenAI"]).split(".")[0]) })
    expect(s.read).not.toHaveBeenCalled()
    s.settings.providers.openai.baseURL = ""
    expect((await s.ask()).status).toBe("done")
  })

  it("B1: is checked again when the request leaves the queue: an image waiting there is not sent after the consent went", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const s = service({ settings: settingsWithImages((x) => (x.image.concurrency = 1)) })
    s.read.mockImplementationOnce(async () => {
      await gate
      return { text: TABLE, truncated: false }
    })
    const first = s.ask()
    await until(() => expect(s.read).toHaveBeenCalledTimes(1))
    const second = s.ask({ source: { data: `data:image/png;base64,${Buffer.from(png(6000)).toString("base64")}` }, index: 2 })
    // Decoded: the image waits in the queue of the service.
    await until(() => expect(s.codec.decode).toHaveBeenCalledTimes(2))
    await nextTask()
    s.settings.imageConsent = []
    release()
    expect((await first).status).toBe("done")
    expect(await second).toEqual({ status: "error", error: expect.stringContaining(ENGLISH.t("errImageConsent", ["OpenAI"]).split(".")[0]) })
    expect(s.read).toHaveBeenCalledTimes(1)
  })

  it("needs access to the endpoint of the service", async () => {
    const s = service({ deps: { hasOrigin: async () => false } })
    expect((await s.ask()) as { error: string }).toMatchObject({ status: "error", error: expect.stringContaining("api.openai.com") })
    const failing = service({ deps: { hasOrigin: async () => Promise.reject(new Error("no API")) } })
    expect((await failing.ask()).status).toBe("error")
    expect((await service({ deps: { hasOrigin: async () => true } }).ask()).status).toBe("done")
  })
})

describe("R5: models that reason even with thinking off", () => {
  it("get room for their reasoning beyond the answer of an image", async () => {
    const limit = async (id: string, model: string) => {
      const s = service({ settings: settingsWithImages((x) => ((x.tiers.ai = id), (x.providers[id] = { enabled: true, apiKey: "k", baseURL: "", model }), (x.imageConsent = [id]))) })
      await s.ask()
      return s.read.mock.calls[0][2].maxOutputTokens
    }
    expect(await limit("gemini", "gemini-3-flash")).toBe(1024 + 4096)
    expect(await limit("openai", "gpt-5-mini")).toBe(1024 + 4096)
    expect(await limit("gemini", "gemini-2.5-flash-lite")).toBe(1024)
  })
})

describe("the limits of a message", () => {
  const files = new Map<string, File>()
  const fileOf = (part: string) => {
    if (!files.has(part)) files.set(part, new File([png(5000 + Number(part.split(".").at(-1)))], `${part}.png`, { type: "image/png" }))
    return files.get(part)!
  }

  it("M2: send at most the images per message of the settings, whatever the content script draws again, and as many again after a retranslation", async () => {
    const s = service({ settings: settingsWithImages((x) => (x.image.maxPerMessage = 2)), deps: { part: async (_m, part) => fileOf(part) } })
    const answers = await Promise.all(["1.2", "1.3", "1.4"].map((part, i) => s.ask({ source: { part }, index: i + 1 })))
    // They arrive at the same time: which one is left out depends on the order their bytes are read in.
    expect(answers.map((a) => a.status).sort()).toEqual(["done", "done", "skipped"])
    const left = answers.findIndex((a) => a.status === "skipped")
    expect(answers[left]).toEqual({ status: "skipped", reason: ENGLISH.t("imageLimitCount", [2]) })
    // A new round of the same message (a setting drawn again, the translation turned off and on) counts on.
    expect(await s.ask({ source: { part: `1.${left + 2}` }, round: 2 })).toEqual({ status: "skipped", reason: ENGLISH.t("imageLimitCount", [2]) })
    expect(s.read).toHaveBeenCalledTimes(2)
    // A request of an earlier round that arrives late sends nothing and counts nothing.
    expect(await s.ask({ source: { part: "1.9" }, round: 1 })).toMatchObject({ status: "skipped", quiet: true })
    // A retranslation counts again; one after the other, the third is left out before it is decoded.
    const decoded = s.codec.decode.mock.calls.length
    await s.ask({ source: { part: "1.5" }, round: 3, fresh: true })
    await s.ask({ source: { part: "1.6" }, round: 3, fresh: true })
    expect(await s.ask({ source: { part: "1.7" }, round: 3, fresh: true })).toEqual({ status: "skipped", reason: ENGLISH.t("imageLimitCount", [2]) })
    expect(s.codec.decode.mock.calls.length).toBe(decoded + 2)
    expect(s.read).toHaveBeenCalledTimes(4)
  })

  it("R2: the images a retranslation aborted give back their count to their own translation, not to the new one", async () => {
    let hold = true
    const s = service({
      settings: settingsWithImages((x) => ((x.image.maxPerMessage = 2), (x.image.concurrency = 4))),
      deps: { part: async (_m, part) => fileOf(part) },
      answer: (_image, _text, opts) =>
        hold ? new Promise((_, reject) => opts.abortSignal?.addEventListener("abort", () => reject(opts.abortSignal!.reason))) : Promise.resolve({ text: TABLE, truncated: false }),
    })
    const old = [s.ask({ source: { part: "4.1" } }), s.ask({ source: { part: "4.2" } })]
    await until(() => expect(s.read).toHaveBeenCalledTimes(2))
    hold = false
    expect((await s.ask({ source: { part: "4.3" }, round: 2, fresh: true })).status).toBe("done")
    expect((await Promise.all(old)).map((a) => a.status)).toEqual(["error", "error"])
    expect((await s.ask({ source: { part: "4.4" }, round: 2, fresh: true })).status).toBe("done")
    expect(await s.ask({ source: { part: "4.5" }, round: 2, fresh: true })).toEqual({ status: "skipped", reason: ENGLISH.t("imageLimitCount", [2]) })
    expect(s.read).toHaveBeenCalledTimes(4)
  })

  it("M2: an image on its way when the content script draws again goes once", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const s = service({ answer: async () => (await gate, { text: TABLE, truncated: false }) })
    const first = s.ask({ round: 1 })
    await until(() => expect(s.read).toHaveBeenCalledTimes(1))
    const again = s.ask({ round: 2 })
    release()
    expect([(await first).status, (await again).status]).toEqual(["done", "done"])
    expect(s.read).toHaveBeenCalledTimes(1)
  })

  it("M1: what waits is not sent once the content script went away, translates the message again, or the mode is off", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const signals: (AbortSignal | undefined)[] = []
    const s = service({
      settings: settingsWithImages((x) => (x.image.concurrency = 1)),
      deps: { part: async (_m, part) => fileOf(part) },
      answer: async (_image, _text, opts) => (signals.push(opts.abortSignal), await gate, { text: TABLE, truncated: false }),
    })
    const first = s.ask({ source: { part: "3.1" } })
    await until(() => expect(s.read).toHaveBeenCalledTimes(1))
    const waiting = s.ask({ source: { part: "3.2" } })
    // Decoded: the image waits in the queue of the service.
    await until(() => expect(s.codec.decode).toHaveBeenCalledTimes(2))
    await nextTask()
    s.images.forget("s1")
    // The request on its way is aborted as well.
    expect(signals[0]?.aborted).toBe(true)
    release()
    await first
    expect((await waiting).status).toBe("error")
    expect(s.read).toHaveBeenCalledTimes(1)
    // A retranslation aborts what the rounds before it wait for.
    const other = service({ settings: settingsWithImages((x) => (x.image.concurrency = 1)), deps: { part: async (_m, part) => fileOf(part) }, answer: (_image, _text, opts) => new Promise((_, reject) => opts.abortSignal?.addEventListener("abort", () => reject(opts.abortSignal!.reason))) })
    void other.ask({ source: { part: "3.1" } })
    await until(() => expect(other.read).toHaveBeenCalledTimes(1))
    const queued = other.ask({ source: { part: "3.2" } })
    // Decoded: the image waits in the queue of the service.
    await until(() => expect(other.codec.decode).toHaveBeenCalledTimes(2))
    await nextTask()
    other.read.mockImplementation(async () => ({ text: TABLE, truncated: false }))
    expect((await other.ask({ source: { part: "3.3" }, round: 2, fresh: true })).status).toBe("done")
    // The first request was aborted and gave its slot to the second, which was not sent; the third went.
    expect((await queued).status).toBe("error")
    expect(other.read).toHaveBeenCalledTimes(2)
    // Turned off while an image waits: it is not sent.
    const off = service({ settings: settingsWithImages((x) => (x.image.concurrency = 1)), deps: { part: async (_m, part) => fileOf(part) }, answer: async () => (await gate, { text: TABLE, truncated: false }) })
    let hold!: () => void
    off.read.mockImplementationOnce(async () => (await new Promise<void>((r) => (hold = r)), { text: TABLE, truncated: false }))
    const busy = off.ask({ source: { part: "3.1" } })
    await until(() => expect(off.read).toHaveBeenCalledTimes(1))
    const pending = off.ask({ source: { part: "3.2" } })
    // Decoded: the image waits in the queue of the service.
    await until(() => expect(off.codec.decode).toHaveBeenCalledTimes(2))
    await nextTask()
    off.settings.image.mode = "off"
    hold()
    await busy
    expect(await pending).toEqual({ status: "error", error: expect.stringContaining(ENGLISH.t("imageOff")) })
    expect(off.read).toHaveBeenCalledTimes(1)
  })

  it("count the copies of one image once, and send them once", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const s = service({ settings: settingsWithImages((x) => (x.image.maxPerMessage = 1)), answer: async () => (await gate, { text: TABLE, truncated: false }) })
    const both = Promise.all([s.ask({ index: 1 }), s.ask({ source: { part: "1.5" }, index: 2 })])
    await until(() => expect(s.read).toHaveBeenCalledTimes(1))
    release()
    expect((await both).map((a) => a.status)).toEqual(["done", "done"])
    expect(s.read).toHaveBeenCalledTimes(1)
  })

  it("stop at the bytes per message", async () => {
    const s = service({ settings: settingsWithImages((x) => (x.image.maxMessageMB = 1)), codec: fakeCodec(undefined, () => 600 * 1024), deps: { part: async (_m, part) => fileOf(part) } })
    expect((await s.ask({ source: { part: "2.1" } })).status).toBe("done")
    expect(await s.ask({ source: { part: "2.2" } })).toEqual({ status: "skipped", reason: ENGLISH.t("imageLimitBytes", [1]) })
  })

  it("send the images through a queue of their own with the concurrency of the image settings", async () => {
    let running = 0
    let most = 0
    const s = service({
      settings: settingsWithImages((x) => (x.image.concurrency = 2)),
      deps: { part: async (_m, part) => fileOf(part) },
      answer: async () => {
        most = Math.max(most, ++running)
        await nextTask()
        running--
        return { text: TABLE, truncated: false }
      },
    })
    await Promise.all(["3.1", "3.2", "3.3", "3.4"].map((part) => s.ask({ source: { part } })))
    expect(most).toBe(2)
  })

  it("give local models three times the timeout", async () => {
    const s = service({ settings: settingsWithImages((x) => ((x.tiers.ai = "ollama"), (x.providers.ollama = { enabled: true, apiKey: "", baseURL: "", model: "qwen3-vl:8b" }), (x.imageConsent = ["ollama"]))) })
    await s.ask()
    expect(s.read.mock.calls[0][2].timeoutMs).toBe(270_000)
  })
})

describe("the test image", () => {
  const config = { apiKey: "sk-test", baseURL: "", model: "" }

  it("passes when the answer names 42, with the model of the field and without thinking", async () => {
    const s = service({ answer: async () => ({ text: "| TEST 42 | TEST 42 |", truncated: false }) })
    expect(await s.images.test("openai", { ...config, thinking: true }, "gpt-4.1")).toBe("| TEST 42 | TEST 42 |")
    const [image, text, opts] = s.read.mock.calls[0]
    expect(image.mediaType).toBe("image/png")
    expect(text).toBe("Image 1 of the email. Target language: English.")
    expect(opts.provider).toMatchObject({ model: "gpt-4.1", thinking: false, apiKey: "sk-test" })
    await s.images.test("openai", config, " ")
    expect(s.read.mock.calls[1][2].provider.model).toBe("gpt-6-luna")
  })

  it("fails with the answer, or with the description of the error without the key", async () => {
    await expect(service({ answer: async () => ({ text: "TEST 4Z", truncated: false }) }).images.test("openai", config, "")).rejects.toThrow(ENGLISH.t("errTestImage", ["TEST 4Z"]))
    const error = await service({ answer: async () => Promise.reject(Object.assign(new Error("bad key sk-test"), { statusCode: 401 })) }).images.test("openai", config, "").catch((e: Error) => e.message)
    expect(error).toContain("bad key")
    expect(error).not.toContain("sk-test")
    await expect(service({ deps: { hasOrigin: async () => false } }).images.test("openai", config, "")).rejects.toThrow(/api\.openai\.com/)
  })
})

describe("the request of the AI SDK", () => {
  /** Records the body of the request and answers in the form of the API. */
  function recorder(answer: (url: string) => Response) {
    const bodies: Record<string, unknown>[] = []
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return answer(String(input))
    }) as typeof fetch
    return { bodies, fetchFn }
  }
  const image = (providerOptions?: ImageInput["providerOptions"]): ImageInput => ({ bytes: new Uint8Array([1, 2, 3]), mediaType: "image/jpeg", ...(providerOptions ? { providerOptions } : {}) })
  const opts = (id: string, fetchFn: typeof fetch, model = ""): LlmCallOptions => ({
    provider: { ...resolveProviderConfig(id, { apiKey: "k", baseURL: id === "custom" ? "https://llm.example/v1" : "", model: model || (id === "custom" ? "m" : "") }), thinking: false },
    systemPrompt: "Read it.",
    targetLanguageName: "English",
    fetchFn,
  })

  it("puts the image as a data URL into the content of an OpenAI-compatible request, with the text after it", async () => {
    const { bodies, fetchFn } = recorder(() => chatCompletion(TABLE))
    expect(await llmReadImage(image(), "Image 1.", opts("custom", fetchFn))).toEqual({ text: TABLE, truncated: false, usage: { input: 1, output: 1 } })
    expect((bodies[0].messages as unknown[])[1]).toEqual({ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,AQID" } }, { type: "text", text: "Image 1." }] })
    expect((bodies[0].messages as { content: string }[])[0].content).toBe("Read it.")
  })

  it("writes the detail of OpenAI into the image, and the string image_url of Mistral", async () => {
    const openai = recorder(() => chatCompletion(TABLE))
    await llmReadImage(image({ openai: { imageDetail: "high" } }), "Image 1.", opts("openai", openai.fetchFn))
    expect(JSON.stringify(openai.bodies[0])).toContain('"image_url":{"url":"data:image/jpeg;base64,AQID","detail":"high"}')
    const mistral = recorder(() => chatCompletion(TABLE))
    await llmReadImage(image(), "Image 1.", opts("mistral", mistral.fetchFn))
    expect(JSON.stringify(mistral.bodies[0])).toContain('"image_url":"data:image/jpeg;base64,AQID"')
  })

  it("sends an image block to Anthropic and inline data to Gemini", async () => {
    const anthropic = recorder(() => anthropicMessage(TABLE))
    await llmReadImage(image(), "Image 1.", opts("anthropic", anthropic.fetchFn))
    expect(JSON.stringify(anthropic.bodies[0])).toContain('{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"AQID"}}')
    const gemini = recorder(() => jsonResponse({ candidates: [{ content: { role: "model", parts: [{ text: TABLE }] }, finishReason: "MAX_TOKENS" }], usageMetadata: { promptTokenCount: 520, candidatesTokenCount: 30, totalTokenCount: 550 } }))
    expect(await llmReadImage(image(), "Image 1.", opts("gemini", gemini.fetchFn))).toEqual({ text: TABLE, truncated: true, usage: { input: 520, output: 30 } })
    expect(JSON.stringify(gemini.bodies[0])).toContain('"inlineData":{"mimeType":"image/jpeg","data":"AQID"}')
  })

  it("rejects an empty answer", async () => {
    const { fetchFn } = recorder(() => chatCompletion("  "))
    await expect(llmReadImage(image(), "Image 1.", opts("custom", fetchFn))).rejects.toThrow(/empty/i)
  })
})

describe("the session of a content script", () => {
  it("lets an image request wait for the consent sent before it", async () => {
    const s = service({ settings: settingsWithImages((x) => (x.image.confirmEachMessage = true)) })
    s.images.open("s1", 3)
    let recorded!: () => void
    s.recordConsent.mockImplementationOnce(() => new Promise<undefined>((r) => (recorded = () => r(undefined))))
    const granted = s.images.grant("s1", ["gemini"], false)
    const allowed = s.images.grant("s1", ["openai"], true, ["api.openai.com"])
    const answer = s.ask()
    await nextTask()
    expect(s.read).not.toHaveBeenCalled()
    recorded()
    await Promise.all([granted, allowed])
    expect((await answer).status).toBe("done")
  })

  it("M3: reads the parts of the message it was opened for only, while the tab shows it, and only under the name of their address", async () => {
    let shown = 42
    const s = service({ deps: { displayed: async () => shownMessage(shown) } })
    s.images.open("s1", 3)
    shown = 43
    expect(await s.ask()).toEqual({ status: "skipped", reason: ENGLISH.t("imageUnreadable") })
    expect(s.part).not.toHaveBeenCalled()
    shown = 42
    expect(await s.ask({ source: { part: "1.2", name: "other.png" } })).toEqual({ status: "skipped", reason: ENGLISH.t("imageUnreadable") })
    expect(await s.ask({ source: { part: "1.2", name: "Chart.png" } })).toMatchObject({ status: "done" })
    expect(s.read).toHaveBeenCalledTimes(1)
  })

  it("reads an inline part that Thunderbird 128 gives no file name: the File constructor makes it \"undefined\"", async () => {
    // getAttachmentFile() of Thunderbird 128 passes the name of a part without Content-Disposition as undefined.
    const unnamed = new File([png()], undefined as unknown as string, { type: "image/png" })
    expect(unnamed.name).toBe("undefined")
    const s = service({ file: unnamed })
    expect(await s.ask({ source: { part: "1.1.6", name: "notice.png" } })).toMatchObject({ status: "done" })
    const nameless = service({ file: new File([png()], "", { type: "image/png" }) })
    expect(await nameless.ask({ source: { part: "1.1.6", name: "notice.png" } })).toMatchObject({ status: "done" })
  })

  it("M4: leaves out an image with too many pixels before it is decoded, and decodes one image at a time", async () => {
    const huge = service({ file: new File([png(6000, false, [10000, 5000])], "chart.png", { type: "image/png" }) })
    const reason = ENGLISH.t("imageTooManyPixels", [40])
    expect(await huge.ask()).toEqual({ status: "skipped", reason })
    expect(await huge.ask({ width: 9000, height: 9000 })).toEqual({ status: "skipped", reason })
    expect(huge.codec.decode).not.toHaveBeenCalled()
    let decoding = 0
    let most = 0
    const codec = fakeCodec()
    codec.decode.mockImplementation(async () => {
      most = Math.max(most, ++decoding)
      await new Promise((r) => setTimeout(r, 10))
      decoding--
      return { width: 400, height: 200, close: () => {} }
    })
    const two = service({ codec })
    await Promise.all([two.ask({ index: 1 }), two.ask({ source: { data: `data:image/png;base64,${Buffer.from(png(7000)).toString("base64")}` }, index: 2 })])
    expect([codec.decode.mock.calls.length, most]).toEqual([2, 1])
  })

  it("M5: sends the glossary to a vision service of its own only once it may receive the text of messages", async () => {
    const s = service({ settings: settingsWithImages((x) => ((x.image.provider = "gemini"), (x.providers.gemini = { enabled: true, apiKey: "g", baseURL: "", model: "" }), (x.imageConsent = ["gemini"]))) })
    expect(toPublicSettings(s.settings).image.glossary).toBe(false)
    await s.ask({ context: "mail-1" })
    expect(s.read.mock.calls[0][1]).toBe("Image 1 of the email. Target language: English.")
    expect(s.glossary).not.toHaveBeenCalled()
    // The result does not depend on the message either.
    expect((await s.ask({ action: "peek", context: "mail-2" })).status).toBe("done")
    s.settings.onlineConsent = allowed(s.settings, "gemini")
    expect(toPublicSettings(s.settings).image.glossary).toBe(true)
    await s.ask({ context: "mail-1", round: 2 })
    expect(s.read.mock.calls[1][1]).toContain("Glossary, use these translations:")
  })
})

describe("the size of an image from its header", () => {
  it("A14: reads the type, the size and the animation of a file by one sniffing of its type", () => {
    const files = [png(), gif(2), webp(0x02), new Uint8Array([0xff, 0xd8, 0x00, 0x00]), new Uint8Array([0x42, 0x4d, 0, 0])]
    expect(files.map((bytes) => [sniffImageType(bytes), imageSize(bytes) !== null, isAnimated(bytes)])).toEqual([
      ["image/png", true, false],
      ["image/gif", true, true],
      ["image/webp", false, true],
      [null, false, false],
      [null, false, false],
    ])
  })

  it("reads PNG, GIF, JPEG and the three kinds of WebP, and null for a file that ends before its size", () => {
    expect(imageSize(png(100, false, [640, 480]))).toEqual({ width: 640, height: 480 })
    expect(imageSize(gif(1))).toEqual({ width: 1, height: 1 })
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xff, 0xc2, 0, 11, 8, 0x01, 0xe0, 0x02, 0x80, 3, 0, 0])
    expect(imageSize(jpeg)).toEqual({ width: 640, height: 480 })
    const riff = (chunk: string, data: number[]) => new Uint8Array([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), ...ascii(chunk), 0, 0, 0, 0, ...data])
    expect(imageSize(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01]))).toEqual({ width: 640, height: 480 })
    // 14 bits each of width − 1 and height − 1 after the signature byte.
    const bits = 639 | (479 << 14)
    expect(imageSize(riff("VP8L", [0x2f, bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255]))).toEqual({ width: 640, height: 480 })
    expect(imageSize(riff("VP8X", [0, 0, 0, 0, 639 & 255, 639 >> 8, 0, 479 & 255, 479 >> 8, 0]))).toEqual({ width: 640, height: 480 })
    for (const truncated of [png(100).subarray(0, 20), jpeg.subarray(0, 12), riff("VP8X", [0, 0]), gif(1).subarray(0, 8), new Uint8Array([1, 2, 3])]) expect(imageSize(truncated)).toBeNull()
  })
})

describe("the Port and the other requests", () => {
  it("serves the images of a content script in its own session, opened when it connects, in the order it sent them", async () => {
    stubBrowser()
    const order: string[] = []
    const openSession = vi.fn()
    const image = vi.fn(async (session: string, tabId: number, req: ImageRequest): Promise<ImageResponse> => (order.push(`image ${session} ${tabId} ${req.index}`), { status: "ready" }))
    const forgetSession = vi.fn()
    const tabs = createTabRegistry({ ready: async () => {}, publicSettings: () => toPublicSettings(createDefaultSettings()), setContext: () => {}, translate: async () => {}, summarize: async () => ({ ok: false, error: "" }), openSession, image, forgetSession })
    const port = backgroundPort(5)
    tabs.connect(port as unknown as browser.runtime.Port)
    expect(openSession).toHaveBeenCalledWith("5:1", 5)
    port.send({ type: "image", id: 7, image: { source: { part: "1.2" }, width: 400, height: 200, index: 1, action: "translate", round: 1 } })
    await until(() => expect(port.posted.at(-1)).toEqual({ type: "imageResult", id: 7, result: { status: "ready" } }))
    expect(order).toEqual(["image 5:1 5 1"])
    // A second content script of the tab is a session of its own.
    const second = backgroundPort(5)
    tabs.connect(second as unknown as browser.runtime.Port)
    second.send({ type: "image", id: 8, image: { source: { data: "data:image/png;base64,AA==" }, width: 400, height: 200, index: 1, action: "peek", round: 1 } })
    await until(() => expect(second.posted.at(-1)).toMatchObject({ type: "imageResult", id: 8 }))
    expect(image).toHaveBeenLastCalledWith("5:2", 5, expect.objectContaining({ action: "peek" }))
    port.disconnect()
    expect(forgetSession).toHaveBeenCalledWith("5:1")
  })

  it("S1: keeps the question of a consent panel for the popup of its tab, records the answer of the popup, then tells the panel", async () => {
    stubBrowser()
    const question = { kind: "image" as const, need: { id: "openai", host: "api.openai.com" }, count: 0, each: true, glossary: false, maxLongEdge: 1568, format: "JPEG" }
    const text = { kind: "text" as const, needs: [{ id: "google-free", host: "translate.googleapis.com" }], uses: ["paragraphs" as const] }
    const grantConsent = vi.fn(async (_session: string, _question: unknown) => {})
    const consentAsked = vi.fn()
    const consentOver = vi.fn()
    const tabs = createTabRegistry({ ready: async () => {}, publicSettings: () => toPublicSettings(createDefaultSettings()), setContext: () => {}, translate: async () => {}, summarize: async () => ({ ok: false, error: "" }), grantConsent, consentAsked, consentOver })
    const port = backgroundPort(5)
    tabs.connect(port as unknown as browser.runtime.Port)
    port.send({ type: "consentAsk", question })
    port.send({ type: "consentAsk", question: text })
    expect(consentAsked).toHaveBeenCalledTimes(2)
    // Each question has an id that changes when the question is asked again.
    expect(tabs.stateOf(5).consent).toEqual([{ ...question, id: 1 }, { ...text, id: 2 }])
    expect(tabs.stateOf(6).consent).toBeUndefined()
    // An answer to a question that is not the one asked now records nothing and tells the panel nothing.
    expect(await tabs.answerConsent(5, "image", 2, true)).toBe(false)
    expect(grantConsent).not.toHaveBeenCalled()
    expect(port.posted.filter((msg) => msg.type === "consentAnswer")).toEqual([])
    expect(consentOver).not.toHaveBeenCalled()
    expect(await tabs.answerConsent(5, "image", 1, true)).toBe(true)
    expect(grantConsent).toHaveBeenCalledWith("5:1", { ...question, id: 1 })
    expect(port.posted.at(-1)).toEqual({ type: "consentAnswer", kind: "image", allowed: true })
    expect(tabs.stateOf(5).consent).toEqual([{ ...text, id: 2 }])
    // One question is left in the tab: its window stays.
    expect(consentOver).not.toHaveBeenCalled()
    // Not recorded: no consent. An answer without a question does nothing.
    grantConsent.mockRejectedValueOnce(new Error("storage"))
    await tabs.answerConsent(5, "text", 2, true)
    expect(port.posted.at(-1)).toEqual({ type: "consentAnswer", kind: "text", allowed: false })
    expect(consentOver).toHaveBeenLastCalledWith(5)
    const posted = port.posted.length
    expect(await tabs.answerConsent(5, "text", 2, true)).toBe(false)
    expect(port.posted).toHaveLength(posted)
    // Cancel answers nothing to record; a panel that went takes its question along, and so does a content script that went: the tab has none left.
    port.send({ type: "consentAsk", question: text })
    await tabs.answerConsent(5, "text", 3, false)
    expect(grantConsent).toHaveBeenCalledTimes(2)
    expect(port.posted.at(-1)).toEqual({ type: "consentAnswer", kind: "text", allowed: false })
    port.send({ type: "consentAsk", question: text })
    consentOver.mockClear()
    port.send({ type: "consentClosed", kind: "text" })
    expect(tabs.stateOf(5).consent).toBeUndefined()
    expect(consentOver).toHaveBeenCalledWith(5)
    port.send({ type: "consentAsk", question: text })
    consentOver.mockClear()
    port.disconnect()
    expect(tabs.stateOf(5).consent).toBeUndefined()
    expect(consentOver).toHaveBeenCalledWith(5)
    // A page of the extension asks nothing, and a question of an unknown kind is dropped.
    const page = backgroundPort(7, undefined, "moz-extension://test/welcome.html")
    tabs.connect(page as unknown as browser.runtime.Port)
    page.send({ type: "consentAsk", question: text })
    const script = backgroundPort(8)
    tabs.connect(script as unknown as browser.runtime.Port)
    script.send({ type: "consentAsk", question: { kind: "other" } as never })
    expect([tabs.stateOf(7).consent, tabs.stateOf(8).consent]).toEqual([undefined, undefined])
    // Without a record, nothing is allowed.
    const bare = createTabRegistry({ ready: async () => {}, publicSettings: () => toPublicSettings(createDefaultSettings()), setContext: () => {}, translate: async () => {}, summarize: async () => ({ ok: false, error: "" }) })
    const lone = backgroundPort(9)
    bare.connect(lone as unknown as browser.runtime.Port)
    lone.send({ type: "consentAsk", question: text })
    await bare.answerConsent(9, "text", 1, true)
    expect(lone.posted.at(-1)).toEqual({ type: "consentAnswer", kind: "text", allowed: false })
  })

  it("answers an image request it cannot serve with an error: a page of the extension, a failing service, no image service", async () => {
    stubBrowser()
    const failing = vi.fn(async (): Promise<ImageResponse> => Promise.reject(new Error("boom")))
    const deps = { ready: async () => {}, publicSettings: () => toPublicSettings(createDefaultSettings()), setContext: () => {}, translate: async () => {}, summarize: async () => ({ ok: false as const, error: "" }) }
    const request = { type: "image" as const, id: 1, image: { source: { part: "1.2" }, width: 1, height: 1, index: 1, action: "peek" as const, round: 1 } }
    const tabs = createTabRegistry({ ...deps, image: failing })
    const page = backgroundPort(5, undefined, "moz-extension://test/welcome.html")
    tabs.connect(page as unknown as browser.runtime.Port)
    page.send(request)
    const script = backgroundPort(6)
    tabs.connect(script as unknown as browser.runtime.Port)
    script.send(request)
    const bare = createTabRegistry(deps)
    const other = backgroundPort(7)
    bare.connect(other as unknown as browser.runtime.Port)
    other.send(request)
    const error = { type: "imageResult", id: 1, result: { status: "error", error: ENGLISH.t("errUnknown") } }
    for (const port of [page, script, other]) await until(() => expect(port.posted.at(-1)).toEqual(error))
    expect(failing).toHaveBeenCalledTimes(1)
  })

  it("runs the test image for the settings page", async () => {
    stubBrowser()
    const test = vi.fn(async () => "TEST 42")
    const deps = { tabs: { postToTab: vi.fn(), stateOf: vi.fn(), broadcast: vi.fn() }, service: { testProvider: vi.fn() }, localeMessages: vi.fn(), offlineManager: vi.fn(), offlineStatus: vi.fn(), cache: { clear: vi.fn(), size: vi.fn() } } as unknown as Parameters<typeof createHandlers>[0]
    const req = { type: "testVision" as const, providerId: "openai", config: { enabled: true, apiKey: "k", baseURL: "", model: "" }, model: "gpt-4.1" }
    expect(await createHandlers({ ...deps, images: { test } }).testVision(req)).toEqual({ ok: true, text: "TEST 42" })
    expect(test).toHaveBeenCalledWith("openai", req.config, "gpt-4.1")
    test.mockRejectedValueOnce(new Error("The answer does not contain 42"))
    expect(await createHandlers({ ...deps, images: { test } }).testVision(req)).toEqual({ ok: false, error: expect.stringContaining("does not contain 42") })
    expect(await createHandlers(deps).testVision(req)).toEqual({ ok: false, error: ENGLISH.t("errUnknown") })
  })

  it("reads the id of the displayed message and a part of it through the mail APIs", async () => {
    const file = new File(["x"], "a.png", { type: "image/png" })
    const getDisplayedMessage = vi.fn(async (tabId: number) => [null, { id: 42, headerMessageId: "a@example.com" }, { id: 7 }][tabId] ?? null)
    const getAttachmentFile = vi.fn(async () => file)
    vi.stubGlobal("browser", { messageDisplay: { getDisplayedMessage }, messages: { getAttachmentFile } })
    expect(await displayedMessage(1)).toEqual({ id: 42, headerMessageId: "a@example.com" })
    expect(await displayedMessage(2)).toEqual({ id: 7, headerMessageId: "" })
    expect(await displayedMessage(3)).toBeNull()
    expect(await messagePart(42, "1.2")).toBe(file)
    expect(getAttachmentFile).toHaveBeenCalledWith(42, "1.2")
  })

  it("forgets a cached entry, and does nothing with the cache off", async () => {
    const cache = new PersistentCache(memoryStorage(), 10, 1)
    await cache.set("a", "1")
    await cache.delete("a")
    expect(await cache.get("a")).toBeUndefined()
    cache.configure(false, 10)
    await cache.delete("a")
    expect(await cache.size()).toBe(0)
  })

  it("lends the glossary of the analysis of a registered message, and none without one", async () => {
    const settings = createDefaultSettings("en")
    settings.tiers.ai = "openai"
    settings.providers.openai = { enabled: true, apiKey: "k", baseURL: "", model: "" }
    settings.precise.enabled = true
    const analyze = vi.fn(async () => ({ summary: "S", tone: "", glossary: [{ source: "Acme", target: "アクメ" }] }))
    const { service: translation } = createService(settings, { llm: { analyze, batch: async (segments) => segments.map((s) => s.text), single: async (s) => s.text } })
    settings.batch.maxCharsPerBatch = 200
    const paragraphs = Array.from({ length: 4 }, (_, i) => `${"Paragraph text ".repeat(10)}${i}`)
    const context = createMailContext(paragraphs, [0, 1, 2, 3])
    expect(await translation.glossaryOf(context.id)).toEqual([])
    translation.setContext(context)
    expect(await translation.glossaryOf(context.id)).toEqual([])
    await translation.translateForPage({ text: paragraphs[0], sourceLang: settings.sourceLang, targetLang: settings.targetLang, tiers: ["ai"], context: { id: context.id, index: 0 } }, () => {})
    expect(await translation.glossaryOf(context.id)).toEqual([{ source: "Acme", target: "アクメ" }])
    expect(defaultImageSettings().useContext).toBe(true)
  })
})

describe("a remote image", () => {
  const URL_A = "https://cdn.example.com/offer.png"
  const URL_B = "https://mirror.example.com/offer.png"
  const pngResponse = (bytes: Uint8Array<ArrayBuffer> = png(), headers: Record<string, string> = {}) => new Response(bytes, { headers: { "content-type": "image/png", ...headers } })

  /**
   * The image service in mode `mode` ("auto" by default: a peek reads the image) with the host permissions `granted`,
   * a message whose HTML names `urls`, and the web answering `respond`.
   */
  function remote({ granted = ["https://*/*"], urls = [URL_A], respond = () => pngResponse(), deps = {}, mode = "auto" }: { granted?: string[]; urls?: string[]; respond?: (url: string) => Response; deps?: Partial<ImageDeps>; mode?: "ask" | "auto" } = {}) {
    const hasOrigin = vi.fn(async (origin: string) => granted.includes(origin) || granted.includes(`${origin.split("//")[0]}//*/*`))
    const imageUrls = vi.fn(async (_message: number) => new Set(urls))
    const remoteFetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => respond(String(url)))
    const s = service({ settings: settingsWithImages((x) => (x.image.mode = mode)), deps: { hasOrigin, imageUrls, remoteFetch: remoteFetch as unknown as typeof fetch, ...deps } })
    const askRemote = (url = URL_A, over: Partial<ImageRequest> = {}) => s.ask({ source: { url }, ...over })
    return { ...s, hasOrigin, imageUrls, remoteFetch, askRemote }
  }

  it("answers access and reads nothing while the extension may not read its host", async () => {
    const { askRemote, remoteFetch, imageUrls, read, hasOrigin } = remote({ granted: [] })
    expect(await askRemote(URL_A, { action: "peek" })).toEqual({ status: "access" })
    expect(await askRemote()).toEqual({ status: "access" })
    expect(hasOrigin).toHaveBeenCalledWith("https://cdn.example.com/*")
    expect([remoteFetch.mock.calls.length, imageUrls.mock.calls.length, read.mock.calls.length]).toEqual([0, 0, 0])
    // A permission check that fails counts as no access.
    const failing = remote({ deps: { hasOrigin: async () => Promise.reject(new Error("gone")) } })
    expect(await failing.askRemote(URL_A, { action: "peek" })).toEqual({ status: "access" })
    expect(failing.remoteFetch).not.toHaveBeenCalled()
    // Without a permission check at all, nothing is read either.
    const bare = service()
    expect(await bare.ask({ source: { url: URL_A }, action: "peek" })).toEqual({ status: "access" })
  })

  it("reads an image the message names once for the peek and its translation, and sends it as any image", async () => {
    const { askRemote, remoteFetch, imageUrls, read, codec } = remote({ granted: ["https://cdn.example.com/*", "https://api.openai.com/*"] })
    expect(await askRemote(URL_A, { action: "peek" })).toEqual({ status: "ready" })
    expect(await askRemote()).toMatchObject({ status: "done", cached: false })
    expect(imageUrls).toHaveBeenCalledWith(42)
    expect(imageUrls).toHaveBeenCalledTimes(1)
    expect(remoteFetch).toHaveBeenCalledTimes(1)
    expect(remoteFetch.mock.calls[0][1]).toMatchObject({ credentials: "omit", cache: "default", referrerPolicy: "no-referrer" })
    expect(codec.encoded).toEqual([[400, 200, "image/jpeg", 0.85]])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it("keeps the bytes of the peek for its upload only: a translation without a peek holds them from its own digest", async () => {
    const { askRemote, remoteFetch } = remote()
    expect((await askRemote()).status).toBe("done")
    expect(remoteFetch).toHaveBeenCalledTimes(1)
    // Sent: the bytes are not kept, a retranslation reads them again.
    expect((await askRemote(URL_A, { round: 2, fresh: true })).status).toBe("done")
    expect(remoteFetch).toHaveBeenCalledTimes(2)
  })

  it("C2: sends nothing when the server answers the second read with other bytes, or with a format whose size cannot be read", async () => {
    const unreadable = { status: "skipped", reason: ENGLISH.t("imageUnreadable") }
    let reads = 0
    const changing = remote({ respond: () => pngResponse(++reads === 1 ? png() : png(5000, false, [10000, 10000])) })
    expect((await changing.askRemote()).status).toBe("done")
    // The retranslation reads the image again: the server gives a huge image instead.
    expect(await changing.askRemote(URL_A, { round: 2, fresh: true })).toEqual(unreadable)
    expect([changing.remoteFetch.mock.calls.length, changing.codec.encoded.length, changing.read.mock.calls.length]).toEqual([2, 1, 1])
    // A BMP header tells no size the extension reads: never decoded.
    const bmp = new Uint8Array(6000)
    bmp.set([0x42, 0x4d])
    const odd = remote({ respond: () => new Response(bmp, { headers: { "content-type": "image/bmp" } }) })
    expect(await odd.askRemote()).toEqual(unreadable)
    expect([odd.codec.encoded.length, odd.read.mock.calls.length]).toEqual([0, 0])
  })

  it("is never read at an address the message does not name, nor once the tab shows another message", async () => {
    const unreadable = { status: "skipped", reason: ENGLISH.t("imageUnreadable") }
    const other = remote({ urls: ["https://cdn.example.com/other.png"] })
    expect(await other.askRemote(URL_A, { action: "peek" })).toEqual(unreadable)
    expect(other.remoteFetch).not.toHaveBeenCalled()
    let shown = 42
    const moved = remote({ deps: { displayed: async () => shownMessage(shown) } })
    moved.images.open("s1", 3)
    shown = 43
    expect(await moved.askRemote(URL_A, { action: "peek" })).toEqual(unreadable)
    expect([moved.remoteFetch.mock.calls.length, moved.imageUrls.mock.calls.length]).toEqual([0, 0])
    // The HTML of the message cannot be read: unreadable, and read again with the next image.
    const failing = remote({ deps: { imageUrls: vi.fn().mockRejectedValueOnce(new Error("gone")).mockResolvedValue(new Set([URL_A])) } })
    expect(await failing.askRemote(URL_A, { action: "peek" })).toEqual(unreadable)
    expect(await failing.askRemote(URL_A, { action: "peek" })).toEqual({ status: "ready" })
  })

  it("is left out when it is larger than the limit, or the server sends no image", async () => {
    const large = remote({ respond: () => pngResponse(png(), { "content-length": String(16 * 1024 * 1024) }) })
    expect(await large.askRemote(URL_A, { action: "peek" })).toEqual({ status: "skipped", reason: ENGLISH.t("imageRemoteTooLarge", [15]) })
    expect(await large.askRemote()).toEqual({ status: "skipped", reason: ENGLISH.t("imageRemoteTooLarge", [15]) })
    expect(large.read).not.toHaveBeenCalled()
    const html = remote({ respond: () => new Response("<html>", { headers: { "content-type": "text/html" } }) })
    expect(await html.askRemote()).toEqual({ status: "skipped", reason: ENGLISH.t("imageUnreadable") })
  })

  it("finds its result by its bytes: the same image at another address comes from the cache, a changed image at the same address does not", async () => {
    let bytes = png(5000)
    const { askRemote, read, images } = remote({ urls: [URL_A, URL_B], respond: () => pngResponse(bytes) })
    expect((await askRemote(URL_A)).status).toBe("done")
    expect(await askRemote(URL_B, { action: "peek" })).toMatchObject({ status: "done", cached: true })
    // A new message with the same address and other bytes.
    bytes = png(6000)
    images.open("s2", 3)
    expect(await askRemote(URL_A, { action: "peek" })).toMatchObject({ status: "done" })
    expect(await images.request("s2", 3, { source: { url: URL_A }, width: 400, height: 200, index: 1, action: "peek", round: 1 })).toEqual({ status: "ready" })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it("keeps the filters on the bytes and the limits of the message", async () => {
    const small = remote({ respond: () => pngResponse(png(3000)) })
    expect(await small.askRemote()).toEqual({ status: "skipped", reason: ENGLISH.t("imageTooFewBytes"), quiet: true })
    const animated = remote({ respond: () => pngResponse(png(6000, true)) })
    expect(await animated.askRemote(URL_A, { action: "peek" })).toEqual({ status: "skipped", reason: ENGLISH.t("imageAnimated"), quiet: true })
    const urls = Array.from({ length: 6 }, (_, i) => `https://cdn.example.com/${i}.png`)
    const many = remote({ urls, respond: (url) => pngResponse(png(5000 + Number(url.match(/(\d)\.png$/)![1]))) })
    const answers: ImageResponse[] = []
    for (const url of urls) answers.push(await many.askRemote(url))
    expect(answers.map((a) => a.status)).toEqual(["done", "done", "done", "done", "done", "skipped"])
  })

  it("A1: is never read from this computer or the local network, except the server the e2e build names", async () => {
    const { askRemote, remoteFetch, imageUrls, hasOrigin } = remote({ granted: ["http://*/*"], urls: ["http://192.168.1.1/cam.jpg"] })
    expect(await askRemote("http://192.168.1.1/cam.jpg", { action: "peek" })).toEqual({ status: "skipped", reason: ENGLISH.t("imageRemotePrivate") })
    expect(await askRemote("http://192.168.1.1/cam.jpg")).toEqual({ status: "skipped", reason: ENGLISH.t("imageRemotePrivate") })
    expect([remoteFetch.mock.calls.length, imageUrls.mock.calls.length, hasOrigin.mock.calls.length]).toEqual([0, 0, 0])
    // A redirect into the local network: unreadable, and nothing is sent.
    const redirected = remote({ respond: () => Object.defineProperty(pngResponse(), "url", { value: "http://127.0.0.1/x.png" }) })
    expect(await redirected.askRemote()).toEqual({ status: "skipped", reason: ENGLISH.t("imageUnreadable") })
    expect(redirected.read).not.toHaveBeenCalled()
    const e2e = remote({ granted: ["http://*/*", "https://*/*"], urls: ["http://127.0.0.1:8123/remote/offer.png"], deps: { localOrigin: "http://127.0.0.1:8123" } })
    expect((await e2e.askRemote("http://127.0.0.1:8123/remote/offer.png")).status).toBe("done")
  })

  it("A3: in mode ask is not requested before a click, and shows the result of the bytes translated last at its address in the message", async () => {
    let bytes = png(5000)
    const s = remote({ mode: "ask", urls: [URL_A, URL_B], respond: () => pngResponse(bytes) })
    expect(await s.askRemote(URL_A, { action: "peek" })).toEqual({ status: "ready" })
    expect(s.remoteFetch).not.toHaveBeenCalled()
    // The click.
    expect((await s.askRemote(URL_A)).status).toBe("done")
    expect(s.remoteFetch).toHaveBeenCalledTimes(1)
    // The message shown again: the result comes without a request; another address of the message has none yet.
    s.images.open("s2", 3)
    const peek = (url: string, over: Partial<ImageRequest> = {}) => s.images.request("s2", 3, { source: { url }, width: 400, height: 200, index: 1, action: "peek", round: 1, ...over })
    expect(await peek(URL_A)).toMatchObject({ status: "done", cached: true })
    expect(await peek(URL_B)).toEqual({ status: "ready" })
    // The same bytes at the other address, after its click, come from the cache and are noted for that address too.
    expect(await s.images.request("s2", 3, { source: { url: URL_B }, width: 400, height: 200, index: 2, action: "translate", round: 1 })).toMatchObject({ status: "done", cached: true })
    expect(await peek(URL_B, { round: 2 })).toMatchObject({ status: "done", cached: true })
    expect(s.remoteFetch).toHaveBeenCalledTimes(2)
    expect(s.read).toHaveBeenCalledTimes(1)
    // A retranslation forgets the result; another message with the same address has no result of its own.
    expect(await peek(URL_A, { round: 3, fresh: true })).toEqual({ status: "ready" })
    expect(await peek(URL_A, { round: 3 })).toEqual({ status: "ready" })
    bytes = png(6000)
    const other = remote({ mode: "ask", deps: { displayed: async () => shownMessage(43) } })
    expect(await other.askRemote(URL_A, { action: "peek" })).toEqual({ status: "ready" })
    // A message that is gone has no result either.
    const gone = remote({ mode: "ask", deps: { displayed: async () => null } })
    expect(await gone.askRemote(URL_A, { action: "peek" })).toEqual({ status: "ready" })
    expect([other.remoteFetch.mock.calls.length, gone.remoteFetch.mock.calls.length]).toEqual([0, 0])
  })

  it("B2: in mode ask finds the result at the address by the Message-ID, which stays when Thunderbird restarts; a message without one keeps nothing", async () => {
    let shown = shownMessage(42)
    const s = remote({ mode: "ask", deps: { displayed: async () => shown } })
    expect((await s.askRemote(URL_A)).status).toBe("done")
    // After a restart the message has another id.
    shown = shownMessage(97, shown.headerMessageId)
    s.images.open("s2", 3)
    const peek = (session: string) => s.images.request(session, 3, { source: { url: URL_A }, width: 400, height: 200, index: 1, action: "peek", round: 1 })
    expect(await peek("s2")).toMatchObject({ status: "done", cached: true })
    const bare = remote({ mode: "ask", deps: { displayed: async () => shownMessage(42, "") } })
    expect((await bare.askRemote(URL_A)).status).toBe("done")
    bare.images.open("s2", 3)
    expect(await bare.images.request("s2", 3, { source: { url: URL_A }, width: 400, height: 200, index: 1, action: "peek", round: 1 })).toEqual({ status: "ready" })
    expect(s.remoteFetch).toHaveBeenCalledTimes(1)
  })

  it("IM1: after the server answered with other bytes the next request reads the image anew; a request that failed is tried again with the bytes kept", async () => {
    const unreadable = { status: "skipped", reason: ENGLISH.t("imageUnreadable") }
    let reads = 0
    const changing = remote({ respond: () => pngResponse(png(5000 + ++reads)) })
    expect((await changing.askRemote()).status).toBe("done")
    // A retranslation reads the image again and gets other bytes: not sent.
    expect(await changing.askRemote(URL_A, { round: 2, fresh: true })).toEqual(unreadable)
    // The next request reads and filters the image anew, under its new SHA-256, and sends it.
    expect((await changing.askRemote(URL_A, { round: 3 })).status).toBe("done")
    expect([changing.remoteFetch.mock.calls.length, changing.read.mock.calls.length]).toEqual([3, 2])
    // The AI request fails (a server that gives other bytes every time): the retry uses the bytes held, so it matches.
    let served = 0
    const flaky = remote({ respond: () => pngResponse(png(5000 + ++served)) })
    flaky.read.mockRejectedValueOnce(Object.assign(new Error("Incorrect API key"), { statusCode: 401, isRetryable: false }))
    expect((await flaky.askRemote()).status).toBe("error")
    expect((await flaky.askRemote()).status).toBe("done")
    expect(flaky.remoteFetch).toHaveBeenCalledTimes(1)
  })

  it("IM2: a result shown from the cache in mode on is still found after the mode changes to ask", async () => {
    const s = remote({ urls: [URL_A, URL_B] })
    expect((await s.askRemote(URL_A)).status).toBe("done")
    // The same bytes at another address: the peek shows the cached result.
    expect(await s.askRemote(URL_B, { action: "peek" })).toMatchObject({ status: "done", cached: true })
    s.settings.image.mode = "ask"
    const fetched = s.remoteFetch.mock.calls.length
    expect(await s.askRemote(URL_B, { action: "peek" })).toMatchObject({ status: "done", cached: true })
    expect(s.remoteFetch).toHaveBeenCalledTimes(fetched)
  })

  it("IM4: lets go of the bytes of an image the filters leave out or the cache answers, and of those of a session pushed out", async () => {
    const held = new HeldImages()
    const small = remote({ respond: () => pngResponse(png(3000)), deps: { held } })
    expect((await small.askRemote(URL_A, { action: "peek" })).status).toBe("skipped")
    expect(held.bytes).toBe(0)
    const cached = remote({ urls: [URL_A, URL_B], deps: { held } })
    await cached.askRemote(URL_A)
    expect(await cached.askRemote(URL_B, { action: "peek" })).toMatchObject({ cached: true })
    expect(held.bytes).toBe(0)
    // A peek that finds nothing keeps the image for its translation; the 51st session pushes the first out.
    const keeping = remote({ deps: { held } })
    expect(await keeping.askRemote(URL_A, { action: "peek" })).toEqual({ status: "ready" })
    expect(held.bytes).toBeGreaterThan(0)
    for (let i = 2; i <= 51; i++) keeping.images.open(`s${i}`, 3)
    expect(held.bytes).toBe(0)
  })

  it("IM8: leaves out a part or a data: image above the limit of one image without reading it", async () => {
    const tooLarge = { status: "skipped", reason: ENGLISH.t("imageRemoteTooLarge", [15]) }
    const file = new File([png()], "chart.png", { type: "image/png" })
    Object.defineProperty(file, "size", { value: IMAGE_MAX_BYTES + 1 })
    const part = service({ file })
    expect(await part.ask({ action: "peek" })).toEqual(tooLarge)
    const data = service()
    const uri = `data:image/png;base64,${"A".repeat(Math.ceil(((IMAGE_MAX_BYTES + 10) * 4) / 3))}`
    expect(await data.ask({ source: { data: uri }, action: "peek" })).toEqual(tooLarge)
    expect(dataBytes(uri)).toBe("large")
    expect(dataBytes("data:image/png;base64,AAEC")).toEqual({ bytes: new Uint8Array([0, 1, 2]), type: "image/png" })
  })

  it("A9: tells for an image beyond the ones peeked at whether the access is there, and reads nothing", async () => {
    const without = remote({ granted: [] })
    expect(await without.askRemote(URL_A, { action: "access" })).toEqual({ status: "access" })
    const allowed = remote()
    expect(await allowed.askRemote(URL_A, { action: "access" })).toEqual({ status: "ready" })
    expect(await allowed.ask({ action: "access" })).toEqual({ status: "ready" })
    expect([allowed.remoteFetch.mock.calls.length, allowed.imageUrls.mock.calls.length, allowed.part.mock.calls.length]).toEqual([0, 0, 0])
  })

  it("A4: a request of a translation that a retranslation replaced while it read its image sends nothing and counts nothing", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const remoteFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === URL_A) await gate
      return pngResponse(png(String(url) === URL_A ? 5000 : 5001))
    })
    const s = remote({ urls: [URL_A, URL_B], deps: { remoteFetch: remoteFetch as unknown as typeof fetch } })
    s.settings.image.maxPerMessage = 1
    const old = s.askRemote(URL_A, { round: 1 })
    await until(() => expect(remoteFetch).toHaveBeenCalledTimes(1))
    // The retranslation arrives while the image of round 1 is being read.
    const fresh = s.askRemote(URL_B, { round: 2, fresh: true, index: 2 })
    release()
    expect(await old).toEqual({ status: "skipped", reason: ENGLISH.t("imageOff"), quiet: true })
    expect((await fresh).status).toBe("done")
    // Only the image of the new round went out, under its own ledger.
    expect(s.read).toHaveBeenCalledTimes(1)
    expect(s.codec.decode).toHaveBeenCalledTimes(1)
  })

  it("A5: a retranslation while a peek reads the image shares the reading instead of failing", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const remoteFetch = vi.fn(async () => (await gate, pngResponse()))
    const s = remote({ deps: { remoteFetch: remoteFetch as unknown as typeof fetch } })
    const first = s.askRemote(URL_A, { action: "peek", round: 1 })
    await until(() => expect(remoteFetch).toHaveBeenCalledTimes(1))
    const again = s.askRemote(URL_A, { action: "peek", round: 2, fresh: true })
    release()
    expect([await first, await again]).toEqual([{ status: "ready" }, { status: "ready" }])
    expect(remoteFetch).toHaveBeenCalledTimes(1)
  })

  it("aborts its request when the content script goes away", async () => {
    let signal: AbortSignal | undefined
    const hanging = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))
    })
    const { askRemote, images } = remote({ deps: { remoteFetch: hanging as unknown as typeof fetch } })
    const answer = askRemote(URL_A, { action: "peek" })
    await until(() => expect(hanging).toHaveBeenCalled())
    images.forget("s1")
    expect(signal?.aborted).toBe(true)
    expect(await answer).toEqual({ status: "skipped", reason: ENGLISH.t("imageUnreadable") })
  })
})

describe("the remote images of a tab", () => {
  it("counts the remote images waiting for the access for the popup, and opens it from a click in the message", async () => {
    stubBrowser()
    const remoteAccess = vi.fn()
    const tabs = createTabRegistry({ ready: async () => {}, publicSettings: () => toPublicSettings(createDefaultSettings()), setContext: () => {}, translate: async () => {}, summarize: async () => ({ ok: false, error: "" }), openSession: () => {}, remoteAccess })
    const port = backgroundPort(5)
    tabs.connect(port as unknown as browser.runtime.Port)
    expect(tabs.stateOf(5).remoteImages).toBeUndefined()
    port.send({ type: "remoteImages", count: 3 })
    expect(tabs.stateOf(5)).toMatchObject({ connected: true, remoteImages: 3 })
    port.send({ type: "remoteImages", count: -1 })
    expect(tabs.stateOf(5).remoteImages).toBeUndefined()
    port.send({ type: "remoteImages", count: 2 })
    port.send({ type: "remoteAccess" })
    expect(remoteAccess).toHaveBeenCalledWith({ id: 5 })
    // The next message of the tab starts without; a page of the extension counts nothing and asks nothing.
    tabs.connect(backgroundPort(5) as unknown as browser.runtime.Port)
    expect(tabs.stateOf(5).remoteImages).toBeUndefined()
    const page = backgroundPort(6, undefined, "moz-extension://test/welcome.html")
    tabs.connect(page as unknown as browser.runtime.Port)
    page.send({ type: "remoteImages", count: 4 })
    page.send({ type: "remoteAccess" })
    expect(tabs.stateOf(6).remoteImages).toBeUndefined()
    expect(remoteAccess).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})
