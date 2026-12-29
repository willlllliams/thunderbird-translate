/**
 * IndexedDB database "tt-bergamot": installed direction pairs, their
 * compressed model files and the cached model list.
 *
 * Object stores:
 * - pairs: StoredPair, key "src>tgt".
 * - files: StoredFile, key = sha256 of the compressed file. A pair lists the
 *   hashes it uses; removing a pair deletes files no other pair lists.
 * - meta:  { key, value } entries, e.g. the model list from Remote Settings.
 *
 * A failed read or write of pairs and files fails with the localized error bergamotStorageFailed and the cause as its detail.
 */

import { idbCommit, idbRequest, lazyDatabase } from "../../shared/idb"
import { failingWith } from "../stored"
import type { ModelFileType } from "./records"

export const DB_NAME = "tt-bergamot"
const DB_VERSION = 1

const stored = failingWith("bergamotStorageFailed")

export interface StoredFileInfo {
  fileType: ModelFileType
  name: string
  /** sha256 of the compressed file; key in the files store. */
  hash: string
  decompressedHash: string
  size: number
  decompressedSize: number
}

export interface StoredPair {
  key: string
  src: string
  tgt: string
  version: string
  architecture: string
  files: StoredFileInfo[]
  bytes: number
  rawBytes: number
  installedAt: number
}

export interface StoredFile {
  hash: string
  /** zstd-compressed bytes as downloaded. */
  bytes: ArrayBuffer
}

/** Deletes the files of `pair` that none of the pairs `left` lists. */
function deleteUnused(files: IDBObjectStore, pair: StoredPair, left: StoredPair[]): void {
  const used = new Set(left.flatMap((p) => p.files.map((f) => f.hash)))
  for (const f of pair.files) if (!used.has(f.hash)) files.delete(f.hash)
}

export class BergamotStore {
  private readonly open: () => Promise<IDBDatabase>

  constructor(factory: IDBFactory, name = DB_NAME) {
    this.open = lazyDatabase(() => factory, name, DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains("pairs")) db.createObjectStore("pairs", { keyPath: "key" })
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "hash" })
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" })
    })
  }

  listPairs(): Promise<StoredPair[]> {
    return stored(async () => {
      const db = await this.open()
      return idbRequest(db.transaction("pairs").objectStore("pairs").getAll() as IDBRequest<StoredPair[]>)
    })
  }

  getPair(key: string): Promise<StoredPair | undefined> {
    return stored(async () => {
      const db = await this.open()
      return idbRequest(db.transaction("pairs").objectStore("pairs").get(key) as IDBRequest<StoredPair | undefined>)
    })
  }

  /** Compressed bytes of every file of `pair`, in the pair's file order. */
  readFiles(pair: StoredPair): Promise<Array<StoredFileInfo & { bytes: ArrayBuffer }>> {
    return stored(async () => {
      const db = await this.open()
      const store = db.transaction("files").objectStore("files")
      const rows = await Promise.all(pair.files.map((f) => idbRequest(store.get(f.hash) as IDBRequest<StoredFile | undefined>)))
      return pair.files.map((f, i) => {
        const row = rows[i]
        if (!row) throw new Error(`model file ${f.name} of ${pair.key} is missing from storage`)
        return { ...f, bytes: row.bytes }
      })
    })
  }

  /**
   * Save a pair and its files in one transaction, replacing an older
   * installation of the same pair; files only the old installation used are
   * deleted.
   */
  putPair(pair: StoredPair, files: StoredFile[]): Promise<void> {
    return stored(async () => {
      const db = await this.open()
      const tx = db.transaction(["pairs", "files"], "readwrite")
      const pairs = tx.objectStore("pairs")
      const fileStore = tx.objectStore("files")
      // Requests are issued from promise continuations of earlier requests, so the transaction stays active.
      const all = await idbRequest(pairs.getAll() as IDBRequest<StoredPair[]>)
      const previous = all.find((p) => p.key === pair.key)
      for (const f of files) fileStore.put(f)
      pairs.put(pair)
      if (previous) deleteUnused(fileStore, previous, [...all.filter((p) => p !== previous), pair])
      await idbCommit(tx)
    })
  }

  /** Delete a pair and the files no other pair uses. Returns false when it was not installed. */
  deletePair(key: string): Promise<boolean> {
    return stored(async () => {
      const db = await this.open()
      const tx = db.transaction(["pairs", "files"], "readwrite")
      const pairs = tx.objectStore("pairs")
      const fileStore = tx.objectStore("files")
      const all = await idbRequest(pairs.getAll() as IDBRequest<StoredPair[]>)
      const target = all.find((p) => p.key === key)
      if (!target) {
        await idbCommit(tx)
        return false
      }
      pairs.delete(key)
      deleteUnused(fileStore, target, all.filter((p) => p !== target))
      await idbCommit(tx)
      return true
    })
  }

  /** Hashes in the files store (for tests and diagnostics). */
  async fileHashes(): Promise<string[]> {
    const db = await this.open()
    return (await idbRequest(db.transaction("files").objectStore("files").getAllKeys())).map(String)
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    const db = await this.open()
    const row = await idbRequest(db.transaction("meta").objectStore("meta").get(key) as IDBRequest<{ key: string; value: T } | undefined>)
    return row?.value
  }

  async setMeta<T>(key: string, value: T): Promise<void> {
    const db = await this.open()
    const tx = db.transaction("meta", "readwrite")
    tx.objectStore("meta").put({ key, value })
    await idbCommit(tx)
  }
}
