// Path-keyed index state cache.
//
// Stores `relativePath -> { hash, mtimeMs, size }` per root folder so that
// "is this file already indexed?" becomes one fs.stat instead of an
// open + 64KB read + sha256. On first load for an existing library, we
// migrate from the per-hash metadata.json files (which store filePath +
// fileMtime), so users don't pay the freeze cost on the migration open.

import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as path from 'path'

export interface CacheEntry {
  hash: string
  mtimeMs: number
  size: number
  // When true, the file is structurally broken (corrupt, encrypted, empty)
  // and we should NOT keep retrying on every folder open. Cleared if the
  // file's mtime/size changes (user replaced the broken file).
  failed?: true
  failureReason?: string
  // Which extractor wrote this index. An index built by an older one is not
  // interchangeable with a current one — different text, different block ids —
  // so it has to be rebuilt. Kept here rather than read from each
  // metadata.json so the startup sweep stays stat-only on a large library.
  extractor?: number
}

interface IndexState {
  version: number
  files: Record<string, CacheEntry>
}

const STATE_VERSION = 1
const FILENAME = 'index_state.json'
const FLUSH_DEBOUNCE_MS = 1000

const stateMemo = new Map<string, IndexState>()
const dirtyRoots = new Set<string>()
let writeTimer: NodeJS.Timeout | null = null

function statePath(rootDir: string): string {
  return path.join(rootDir, '.proread', FILENAME)
}

function relativize(rootDir: string, filePath: string): string {
  return path.relative(rootDir, filePath)
}

export async function loadIndexState(rootDir: string): Promise<void> {
  if (stateMemo.has(rootDir)) return

  // Pre-populate with empty so that even if loading throws, callers can still
  // call recordIndexed/getCachedStatus without us crashing.
  stateMemo.set(rootDir, { version: STATE_VERSION, files: {} })

  try {
    let state: IndexState | null = null
    try {
      const raw = await fs.readFile(statePath(rootDir), 'utf-8')
      const parsed = JSON.parse(raw)
      if (parsed && parsed.version === STATE_VERSION && parsed.files) {
        state = parsed as IndexState
      }
    } catch {}

    if (!state) {
      state = { version: STATE_VERSION, files: {} }
      await migrateFromMetadata(rootDir, state)
      dirtyRoots.add(rootDir)
      scheduleFlush()
    }

    stateMemo.set(rootDir, state)
    console.log(`[index_state] Loaded for ${rootDir}: ${Object.keys(state.files).length} cached files`)
  } catch (err: any) {
    console.error(`[index_state] loadIndexState failed for ${rootDir}:`, err && err.message)
    // Leave the empty state in place; lazy population will happen on demand.
  }
}

// Caps so a corrupt/oversized .proread can't OOM the app.
const MAX_MIGRATION_ENTRIES = 100_000
const MAX_METADATA_BYTES = 10 * 1024 * 1024 // 10 MB; legitimate metadata is < 1MB

async function migrateFromMetadata(rootDir: string, state: IndexState): Promise<void> {
  const indexBase = path.join(rootDir, '.proread', 'indexes')
  let hashes: string[]
  try {
    hashes = await fs.readdir(indexBase)
  } catch {
    return
  }

  if (hashes.length > MAX_MIGRATION_ENTRIES) {
    console.warn(`[index_state] ${hashes.length} index entries exceeds cap (${MAX_MIGRATION_ENTRIES}); skipping migration, will populate lazily`)
    return
  }

  let migrated = 0
  let skippedTooLarge = 0
  let skippedParseErr = 0
  for (const hash of hashes) {
    const metaPath = path.join(indexBase, hash, 'metadata.json')
    try {
      // Bail on suspiciously large metadata before parsing.
      const stat = await fs.stat(metaPath).catch(() => null)
      if (!stat) continue
      if (stat.size > MAX_METADATA_BYTES) {
        skippedTooLarge++
        continue
      }

      const raw = await fs.readFile(metaPath, 'utf-8')
      let meta: any
      try {
        meta = JSON.parse(raw)
      } catch {
        skippedParseErr++
        continue
      }
      const filePath: string | undefined = meta.filePath
      if (!filePath) continue // URL-indexed (.weblink) — not on-disk

      const rel = relativize(rootDir, filePath)
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue // outside this rootDir

      const rawMtime = meta.fileMtime ?? 0
      const metaMtimeMs = rawMtime < 1e12 ? rawMtime * 1000 : rawMtime

      let fileStat: fsSync.Stats
      try {
        fileStat = await fs.stat(filePath)
      } catch {
        continue
      }
      if (Math.abs(fileStat.mtimeMs - metaMtimeMs) >= 1000) continue

      state.files[rel] = {
        hash: meta.fileHash || hash,
        mtimeMs: fileStat.mtimeMs,
        size: fileStat.size,
      }
      migrated++
    } catch (err: any) {
      console.warn(`[index_state] migration error for ${hash}:`, err && err.message)
    }
  }

  if (migrated > 0 || skippedTooLarge > 0 || skippedParseErr > 0) {
    console.log(`[index_state] Migration done for ${rootDir}: ${migrated} entries, ${skippedTooLarge} too-large, ${skippedParseErr} unparseable`)
  }
}

/**
 * Fast cached status check. Returns 'indexed' or 'failed' iff a cache hit AND
 * the file's current size+mtime match. Returns null on any miss/mismatch (caller
 * should fall back to slow path or re-index).
 */
/** Which extractor wrote the cached index, if the cache knows. */
export function getCachedExtractor(rootDir: string, filePath: string): number | undefined {
  const state = stateMemo.get(rootDir)
  if (!state) return undefined
  return state.files[relativize(rootDir, filePath)]?.extractor
}

export function getCachedStatus(rootDir: string, filePath: string): 'indexed' | 'failed' | null {
  const state = stateMemo.get(rootDir)
  if (!state) return null
  const rel = relativize(rootDir, filePath)
  const entry = state.files[rel]
  if (!entry) return null

  let stat: fsSync.Stats
  try {
    stat = fsSync.statSync(filePath)
  } catch {
    return null
  }
  if (stat.size !== entry.size) return null
  if (Math.abs(stat.mtimeMs - entry.mtimeMs) >= 1000) return null
  return entry.failed ? 'failed' : 'indexed'
}

function ensureState(rootDir: string): IndexState {
  let state = stateMemo.get(rootDir)
  if (!state) {
    state = { version: STATE_VERSION, files: {} }
    stateMemo.set(rootDir, state)
  }
  return state
}

export function recordIndexed(
  rootDir: string,
  filePath: string,
  hash: string,
  extractor?: number
): void {
  const state = ensureState(rootDir)
  let stat: fsSync.Stats
  try {
    stat = fsSync.statSync(filePath)
  } catch {
    return
  }
  const rel = relativize(rootDir, filePath)
  state.files[rel] = { hash, mtimeMs: stat.mtimeMs, size: stat.size, extractor }
  dirtyRoots.add(rootDir)
  scheduleFlush()
}

/**
 * Record that a file is permanently unindexable (corrupt, empty, encrypted,
 * etc.). Cached against the file's current size+mtime so we skip retrying
 * until the file changes on disk. Cleared automatically if mtime/size differ.
 */
export function recordFailed(rootDir: string, filePath: string, reason: string): void {
  const state = ensureState(rootDir)
  let stat: fsSync.Stats
  try {
    stat = fsSync.statSync(filePath)
  } catch {
    return
  }
  const rel = relativize(rootDir, filePath)
  state.files[rel] = {
    hash: '',
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    failed: true,
    failureReason: reason.slice(0, 500),
  }
  dirtyRoots.add(rootDir)
  scheduleFlush()
}

function scheduleFlush() {
  if (writeTimer) return
  writeTimer = setTimeout(flushAll, FLUSH_DEBOUNCE_MS)
}

async function flushAll() {
  writeTimer = null
  const roots = Array.from(dirtyRoots)
  dirtyRoots.clear()
  for (const root of roots) {
    const state = stateMemo.get(root)
    if (!state) continue
    try {
      const sp = statePath(root)
      await fs.mkdir(path.dirname(sp), { recursive: true })
      const tmp = sp + '.tmp'
      await fs.writeFile(tmp, JSON.stringify(state))
      await fs.rename(tmp, sp)
    } catch (err: any) {
      console.error('[index_state] write failed for', root, err.message)
    }
  }
}
