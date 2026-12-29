// What the store screenshots (tools/store-screenshots/) and the README animations (tools/readme-gif/) share: a server on
// 127.0.0.1 for dist/ (run npm run build first) with a stand-in for Thunderbird's WebExtension API in front of the
// scripts of the pages, and headless Chrome over its DevTools protocol. CHROME_BIN selects the browser; STAGE_DEBUG=1
// prints the exceptions and console output of the pages.
import { spawn } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, extname, join, normalize, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
const dist = join(root, "dist")
const CHROME =
  process.env.CHROME_BIN ??
  ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p))
const DEBUG = Boolean(process.env.STAGE_DEBUG)
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".zst": "application/octet-stream" }

/** dist/ with `scripts` in front of those of its pages, and each folder of `folders` under its prefix. */
function serve(port, folders, scripts) {
  const tags = scripts.map((src) => `\n<script src="${src}"></script>`).join("")
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname)
    const prefix = Object.keys(folders).find((p) => path.startsWith(p))
    const file = normalize(prefix ? join(folders[prefix], path.slice(prefix.length)) : join(dist, path))
    if (!existsSync(file)) return res.writeHead(404).end()
    let body = readFileSync(file)
    if (!prefix && extname(file) === ".html") body = body.toString("utf8").replace("<head>", `<head>${tags}`)
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body)
  })
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)))
}

/** The address of a new tab of the Chrome with the debugging port `port`, once it answers. */
async function newTab(port) {
  for (let i = 0; i < 50; i++) {
    try {
      return (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json()).webSocketDebuggerUrl
    } catch {
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  throw new Error("Chrome did not open its debugging port")
}

/** A page of `width` × `height` with the light colour scheme, or `scheme`, at `url`. */
async function openPage(debugPort, url, { width, height, scheme = "light" }) {
  const ws = new WebSocket(await newTab(debugPort))
  await new Promise((ok, fail) => {
    ws.onopen = ok
    ws.onerror = fail
  })
  let id = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.method === "Runtime.exceptionThrown") console.log("EXC", JSON.stringify(msg.params.exceptionDetails).slice(0, 800))
    if (msg.method === "Runtime.consoleAPICalled") console.log("CON", JSON.stringify(msg.params.args).slice(0, 400))
    const waiting = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) waiting?.fail(new Error(JSON.stringify(msg.error)))
    else waiting?.ok(msg.result)
  }
  const send = (method, params = {}) =>
    new Promise((ok, fail) => {
      pending.set(++id, { ok, fail })
      ws.send(JSON.stringify({ id, method, params }))
    })
  /** The value of an expression in the page, run as after a click of the user (showPicker() asks for one); an exception in the page is thrown here. */
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
    return result.value
  }
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false })
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] })
  await send("Page.enable")
  if (DEBUG) await send("Runtime.enable")
  await send("Page.navigate", { url })
  return {
    evaluate,
    /** Waits until `expression` is true, for 20 seconds at most; the error then names `what` and tells the value of `why`. */
    async until(expression, what, why = expression) {
      const deadline = Date.now() + 20_000
      while (!(await evaluate(`(() => { try { return Boolean(${expression}) } catch { return false } })()`))) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what} (${await evaluate(`(() => { try { return String(${why}) } catch (e) { return String(e.stack ?? e) } })()`)})`)
        await new Promise((r) => setTimeout(r, 50))
      }
    },
    async screenshot(file) {
      const { data } = await send("Page.captureScreenshot", { format: "png" })
      writeFileSync(file, Buffer.from(data, "base64"))
    },
    close: () => ws.close(),
  }
}

/**
 * Runs `work` with a function that opens a page by its path: `open(path, { width, height })`. The server listens on
 * `port` and Chrome on the next one, with a new profile in `profile`; `folders` and `scripts` as in serve().
 */
export async function withStage({ port, folders, scripts, profile }, work) {
  if (!existsSync(join(dist, "manifest.json"))) throw new Error("dist/ is missing: run npm run build first")
  if (!CHROME) throw new Error("no Chrome or Edge found; set CHROME_BIN")
  const server = await serve(port, { "/__locales/": join(root, "locales"), ...folders }, scripts)
  rmSync(profile, { recursive: true, force: true })
  const chrome = spawn(CHROME, ["--headless", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, `--remote-debugging-port=${port + 1}`, "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" })
  try {
    await work((path, size) => openPage(port + 1, `http://127.0.0.1:${port}${path}`, size))
  } finally {
    chrome.kill()
    server.close()
  }
}
