// End-to-end test in a real Thunderbird: npm run e2e
//
// Starts the mock server (e2e/mock-server.mjs) and builds the test xpi against it (scripts/build.mjs --e2e: the hooks of
// src/e2e/hooks/ take the place of src/hooks/). Each run then starts a headless Thunderbird on a temporary profile with
// the xpi preinstalled and the message of the run opened. The probe inside the extension goes through the scenario and
// reports what it saw; e2e/checks.mjs checks the report together with the requests the mock server received.
// docs/development.md ("End-to-end tests") describes every run and the environment variables. Exit code 1 on any failure.
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { KINDS } from "./checks.mjs"
import { startMockServer } from "./mock-server.mjs"
import { createProfile, findThunderbird, launch, removeProfile, stop, thunderbirdVersion } from "./thunderbird.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const fixtures = join(root, "e2e", "fixtures")
const work = join(root, ".cache", "e2e")
const STEP_TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS) || 180_000

/**
 * The runs in their order: the message Thunderbird opens (none: it opens the setup guide), the paragraphs the extension
 * must find in it, and the kind (checks.mjs) where it is not the name. The scenario of a run is its name, "message" for
 * the kind "message".
 */
const RUNS = [
  // 2 paragraphs, 2 list items, 2 table cells, 1 quote; the code block and the Chinese paragraph are skipped.
  { name: "html", kind: "message", eml: "html.eml", paragraphs: 7 },
  // 4 paragraphs and 1 quote; the Chinese paragraph is skipped.
  { name: "plain", kind: "message", eml: "plain.eml", paragraphs: 5 },
  { name: "auto", eml: "html.eml", paragraphs: 7 },
  // Simplified Chinese except for one English line, which a started translation would request.
  { name: "auto-skip", eml: "zh.eml" },
  { name: "auto-read", eml: "html.eml" },
  { name: "missing", eml: "html.eml", paragraphs: 7 },
  { name: "consent", eml: "html.eml", paragraphs: 7 },
  { name: "refine", eml: "html.eml", paragraphs: 7 },
  ...["deepl", "baidu", "youdao", "caiyun"].map((service) => ({ name: `machine-${service}`, kind: "machine", eml: "html.eml", paragraphs: 7, service })),
  { name: "limit", eml: "html.eml", paragraphs: 7 },
  { name: "summary", eml: "html.eml" },
  // One message in two starts of Thunderbird: translated with its summary open, then shown again by itself.
  { name: "left-open", eml: "again.eml", generated: true, paragraphs: 7 },
  { name: "again", eml: "again.eml", generated: true, paragraphs: 7 },
  ...["ask", "auto", "off", "switch"].map((mode) => ({ name: `image-${mode}`, eml: "image.eml" })),
  { name: "image-remote", eml: "remote.eml", generated: true },
  { name: "welcome" },
  { name: "welcome-auto", kind: "welcome" },
]

/** The message of the "image-remote" run, with remote images on the mock server at `server`. */
function remoteEml(server) {
  return `From: Offers <news@example.com>
To: Bob Stone <bob@example.com>
Subject: This week's offers
Date: Tue, 13 Oct 2026 09:00:00 +0000
Message-ID: <tt-e2e-remote@example.com>
MIME-Version: 1.0
Content-Type: text/html; charset=UTF-8
Content-Transfer-Encoding: 8bit

<html>
<head><meta charset="utf-8"></head>
<body>
<p>Dear reader, the offers of this week are in the picture below; they end on Sunday evening.</p>
<p><img src="${server}/remote/offer.png" alt="Offers" width="400" height="200"></p>
<p>Thank you for reading our newsletter, and see you next week with new offers.</p>
<p><img src="${server}/remote/pixel.png" alt="" width="1" height="1"></p>
<p><img src="${server}/remote/missing.png" alt="Coupon" width="300" height="300"></p>
</body>
</html>
`
}

function tail(file, lines = 60) {
  try {
    return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-lines).join("\n")
  } catch {
    return "(no output)"
  }
}

async function main() {
  const bin = findThunderbird()
  console.log(`Thunderbird: ${bin} (${thunderbirdVersion(bin)})`)
  mkdirSync(work, { recursive: true })
  const extensionLog = []
  // Screenshots of the message window, taken by the test build.
  const screenshots = join(work, "screenshots")
  const server = await startMockServer({ fixtures, screenshots, log: (m) => extensionLog.push(m) })
  console.log(`mock server: ${server.url}`)
  writeFileSync(join(work, "remote.eml"), remoteEml(server.url))
  // The HTML message under a Message-ID of its own: no earlier run left anything open in it.
  writeFileSync(join(work, "again.eml"), readFileSync(join(fixtures, "html.eml"), "utf8").replace("<tt-e2e-html@", "<tt-e2e-again@"))

  // The test build, against the mock server.
  execFileSync(process.execPath, [join(root, "scripts", "build.mjs"), "--e2e", server.url], { cwd: root, stdio: ["ignore", "ignore", "inherit"] })
  const manifest = JSON.parse(readFileSync(join(work, "dist", "manifest.json"), "utf8"))
  const xpi = readFileSync(join(work, `thunderbird-translate-${manifest.version}-e2e.xpi`))
  // The runs share a profile.
  const profile = createProfile(xpi, manifest.browser_specific_settings.gecko.id)
  console.log(`profile: ${profile}`)

  // E2E_ONLY=name,name runs some of the runs only.
  const runs = RUNS.filter((c) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(",").includes(c.name))
  let failed = 0
  try {
    for (const c of runs) {
      const { check, line } = KINDS[c.kind ?? c.name]
      const scenario = c.kind === "message" ? "message" : c.name
      const failures = []
      const expect = (ok, message, detail) => {
        if (!ok) failures.push(detail === undefined ? message : `${message}: ${JSON.stringify(detail)}`)
      }
      server.reset()
      server.setScenario(scenario)
      extensionLog.length = 0
      const logFile = join(work, `thunderbird-${c.name}.log`)
      const started = Date.now()
      const tb = launch(bin, profile, c.eml && join(c.generated ? work : fixtures, c.eml), logFile)
      try {
        // A Thunderbird that fails to start (missing libraries, crash) ends the wait early.
        const crashed = tb.exited.then((code) => (code ? Promise.reject(new Error(`Thunderbird exited with code ${code}`)) : new Promise(() => {})))
        const ready = await Promise.race([server.next("/ready", STEP_TIMEOUT_MS), crashed])
        // A failed set-up sends no report: say why at once.
        if (ready.error) throw new Error(`setup of the run failed: ${ready.error}`)
        const report = await Promise.race([server.next("/report", STEP_TIMEOUT_MS), crashed])
        const run = { expect, c, ready, report, calls: server.calls }
        expect(ready.scenario === scenario && report.scenario === scenario, `the set-up or the probe followed another scenario than ${scenario}`, [ready.scenario, report.scenario])
        if (report.error) failures.push(`${c.eml ? "content script" : "setup guide"}: ${report.error}`)
        else check(run)
        console.log(`  ${c.name}: ${line(run)}; getPreferredSystemLanguages: ${ready.systemLanguagesApi ? "present" : "missing"}`)
        if (failures.length > 0) {
          failures.push(`set-up: ${JSON.stringify(ready)}`)
          failures.push(c.kind === "message" ? `message body as displayed:\n${report.originalHtml}` : `report of the probe:\n${JSON.stringify(report, null, 2)}`)
        }
      } catch (error) {
        failures.push(String(error.message ?? error))
      } finally {
        await stop(tb, profile)
      }
      const seconds = ((Date.now() - started) / 1000).toFixed(1)
      if (failures.length === 0) {
        console.log(`PASS ${c.name} (${seconds} s)`)
      } else {
        failed++
        console.log(`FAIL ${c.name} (${seconds} s)`)
        for (const f of failures) console.log(`  - ${f}`)
        console.log(`  requests seen by the mock server: ${JSON.stringify(server.calls)}`)
        console.log(`  extension log:\n${extensionLog.join("\n").replace(/^/gm, "    ")}`)
        console.log(`  last lines of ${logFile}:\n${tail(logFile).replace(/^/gm, "    ")}`)
      }
    }
  } finally {
    removeProfile(profile)
    console.log(`screenshots in ${screenshots}`)
    await server.close()
  }
  console.log(failed === 0 ? `e2e: all ${runs.length} runs passed` : `e2e: ${failed} of ${runs.length} runs failed`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
