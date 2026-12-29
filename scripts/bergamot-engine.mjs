// The Bergamot translation engine (WebAssembly, zstd-compressed) that the extension ships: the file is in
// vendor/bergamot/, whose README.md names its source, and must have the hashes pinned here. It is the engine Firefox and
// Thunderbird use with bergamot-translator.js v0.6.0+eea6e5a8, from the Mozilla Remote Settings collection
// main/translations-wasm-v2. It stays compressed in the xpi; the worker decompresses it with fzstd at run time.
import { createHash } from "node:crypto"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { decompress } from "fzstd"

/** Remote Settings record main/translations-wasm-v2/ce71828c-5e7a-4024-8f18-03064bf0b9f0. */
export const BERGAMOT_WASM = {
  name: "bergamot-translator",
  release: "v0.6.0",
  version: "4.0",
  revision: "1de4a085d3a7afb625c51a60aabb5ad298e4059f",
  location: "main-workspace/translations-wasm-v2/a76f9efe-b185-4a7f-9c3b-5f5d216d12e6.zst",
  size: 1211955,
  /** sha256 of the zstd file. */
  hash: "327fcfc7b7e9d95f6fa0844ebf899cfc05469872ef02d3aef5783182839a6255",
  decompressedSize: 4960506,
  /** sha256 of the decompressed .wasm. */
  decompressedHash: "f38ef807636a7c994afedaab7ff8ffe0d590d21897f05139f747b80fd7bbe926",
}

/** File name inside the extension. */
export const BERGAMOT_WASM_FILE = "bergamot-translator.wasm.zst"

/** The copy in the repository. */
export const VENDOR_WASM = join(dirname(fileURLToPath(import.meta.url)), "..", "vendor", "bergamot", BERGAMOT_WASM_FILE)

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

/** Throws unless `bytes` is the pinned engine (compressed and decompressed hashes). */
export function verifyBergamotWasm(bytes) {
  const hash = sha256(bytes)
  if (hash !== BERGAMOT_WASM.hash) throw new Error(`bergamot wasm: sha256 ${hash}, expected ${BERGAMOT_WASM.hash}`)
  const wasm = decompress(bytes)
  const inner = sha256(wasm)
  if (wasm.length !== BERGAMOT_WASM.decompressedSize || inner !== BERGAMOT_WASM.decompressedHash) {
    throw new Error(`bergamot wasm: decompressed sha256 ${inner} (${wasm.length} bytes), expected ${BERGAMOT_WASM.decompressedHash}`)
  }
}
