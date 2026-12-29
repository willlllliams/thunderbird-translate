// The animations of the README: node tools/readme-gif/record.mjs [tiers] [images] [summary] [modes] [usage] [en] [zh-CN] [zh-TW]
//
// stage.html shows the real popup and the real content script of dist/ (run npm run build first) on a made-up message
// (samples.js), over a stand-in for Thunderbird's WebExtension API (stub.js), and holds the timeline of each scene.
// This script steps through it frame by frame in headless Chrome (tools/lib/stage.mjs), waits until the page shows the
// state of each frame, and takes a screenshot. ffmpeg then encodes docs/media/<scene>-<variant>.gif in two passes: a
// palette of the frames, then the frames with that palette. Without arguments it records every scene in every variant;
// scenes and variants as arguments narrow that down. Without FFMPEG_BIN, ffmpeg is looked up on the PATH.
import { spawnSync } from "node:child_process"
import { mkdirSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { root, withStage } from "../lib/stage.mjs"

const out = join(root, "docs", "media")
const work = join(root, ".cache", "readme-gif")
const WIDTH = 900
const HEIGHT = 716
const FPS = 12
const VARIANTS = ["en", "zh-CN", "zh-TW"]
const SCENES = ["tiers", "images", "summary", "modes", "usage"]
/** Largest file the README should carry. */
const MAX_BYTES = 2.5 * 1024 * 1024
const FFMPEG = process.env.FFMPEG_BIN ?? "ffmpeg"

/** Two animation frames of the stage and of its frames, so that what changed is drawn. */
const PAINTED = "new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(true))))"

async function record(open, scene, variant) {
  const name = `${scene}-${variant}`
  const frames = join(work, `frames-${name}`)
  rmSync(frames, { recursive: true, force: true })
  mkdirSync(frames, { recursive: true })
  const page = await open(`/__gif/stage.html?variant=${variant}&scene=${scene}`, { width: WIDTH, height: HEIGHT })
  await page.until("window.stage && stage.ready()", `${name}: the pages to load`, "window.stage?.why()")
  await page.evaluate("document.fonts.ready.then(() => true)")
  const count = Math.round((await page.evaluate("stage.duration")) * FPS)
  for (let i = 0; i < count; i++) {
    const s = i / FPS
    await page.evaluate(`stage.at(${s})`)
    await page.until(`stage.settled(${s})`, `${name}: the state at ${s.toFixed(2)} s`, "stage.why()")
    await page.evaluate(PAINTED)
    await page.screenshot(join(frames, `${String(i).padStart(4, "0")}.png`))
  }
  const problem = await page.evaluate("stage.check()")
  page.close()
  if (problem) throw new Error(`${name}: ${problem}`)
  return { name, frames, count }
}

function ffmpeg(args) {
  const run = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" })
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${args.join(" ")}`)
}

/** Two passes: one palette for all frames, weighted towards what changes between them, then the frames with it. */
function encode({ name, frames, count }) {
  const input = ["-framerate", String(FPS), "-i", join(frames, "%04d.png")]
  const palette = join(work, `palette-${name}.png`)
  ffmpeg([...input, "-vf", "palettegen=max_colors=256:stats_mode=full", palette])
  const gif = join(out, `${name}.gif`)
  ffmpeg([...input, "-i", palette, "-lavfi", "paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle", "-loop", "0", gif])
  const bytes = statSync(gif).size
  console.log(`docs/media/${name}.gif: ${WIDTH}×${HEIGHT}, ${count} frames at ${FPS} fps (${(count / FPS).toFixed(1)} s), ${(bytes / 1024).toFixed(0)} KiB`)
  if (bytes > MAX_BYTES) throw new Error(`${name}.gif is larger than ${MAX_BYTES} bytes`)
}

const args = process.argv.slice(2)
for (const a of args) if (!VARIANTS.includes(a) && !SCENES.includes(a)) throw new Error(`unknown argument ${a}; scenes ${SCENES.join(", ")}, variants ${VARIANTS.join(", ")}`)
/** Those of `all` among the arguments; all of them without one. */
const chosen = (all) => (all.some((a) => args.includes(a)) ? all.filter((a) => args.includes(a)) : all)
mkdirSync(out, { recursive: true })
const stage = { port: 9349, folders: { "/__gif/": join(root, "tools", "readme-gif") }, scripts: ["/__gif/samples.js", "/__gif/stub.js"], profile: join(work, "profile") }
await withStage(stage, async (open) => {
  for (const scene of chosen(SCENES)) for (const variant of chosen(VARIANTS)) encode(await record(open, scene, variant))
})
