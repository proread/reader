/**
 * Content-derived block IDs + reindex crosswalks.
 *
 * Block IDs used to be ordinal ("pdf-block-39" = 39th extracted block), so any
 * extraction change silently renumbered every block after the first difference
 * and old citations resolved to the WRONG passage. Content IDs make identity a
 * function of the block's text: unchanged text keeps its ID across reindexes,
 * and a citation to changed text fails loud (unresolvable → quote fallback)
 * instead of wrong.
 *
 * The normalization and collision rule below are FROZEN: changing either
 * renames every block and recreates the ordinal-era migration problem.
 *   id = "b-" + sha1(normalized text).hex[0..10]
 *   duplicates (same normalized text) get "~2", "~3", … in document order.
 *
 * Crosswalks rescue old citations without ever touching user files (notes and
 * sidecars are never bulk-transformed — fixes live on the read path). At
 * reindex time, while both the old and new block lists are in hand, we record
 * old-id → new-id in crosswalk.json beside blocks.json. The resolver chains
 * through it on a miss. Successive reindexes compose into the same flat map,
 * so a "pdf-block-39" written in 2026 keeps resolving through any number of
 * extractor upgrades.
 */
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'

interface IdBlock {
  blockId: string
  text: string
}

/** Frozen. Collapses whitespace and strips soft hyphens so cosmetic extraction diffs don't rename blocks. */
export function normalizeBlockText(text: string): string {
  return text.replace(/­/g, '').replace(/\s+/g, ' ').trim()
}

function contentHash(normalized: string): string {
  return crypto.createHash('sha1').update(normalized, 'utf-8').digest('hex').slice(0, 10)
}

/**
 * Stamp content-derived blockIds onto an extracted block list, in place.
 * Deterministic for a given sequence of texts.
 */
export function assignContentIds<T extends IdBlock>(blocks: T[]): T[] {
  const seen = new Map<string, number>()
  for (const block of blocks) {
    const h = contentHash(normalizeBlockText(block.text))
    const n = (seen.get(h) || 0) + 1
    seen.set(h, n)
    block.blockId = n === 1 ? `b-${h}` : `b-${h}~${n}`
  }
  return blocks
}

/**
 * Map old block IDs to new ones. Positional match when the text at the same
 * position is unchanged (exact and free — the pure ID-scheme bump hits this
 * path for every block); otherwise match by normalized text, consuming
 * duplicate occurrences in document order; genuinely gone blocks are omitted.
 */
export function buildCrosswalk(oldBlocks: IdBlock[], newBlocks: IdBlock[]): Record<string, string> {
  // normalized text -> queue of new ids, in document order
  const byText = new Map<string, string[]>()
  for (const b of newBlocks) {
    const key = normalizeBlockText(b.text)
    const q = byText.get(key)
    if (q) q.push(b.blockId)
    else byText.set(key, [b.blockId])
  }

  const map: Record<string, string> = {}
  for (let i = 0; i < oldBlocks.length; i++) {
    const old = oldBlocks[i]
    const key = normalizeBlockText(old.text)
    let newId: string | undefined
    const positional = newBlocks[i]
    if (positional && normalizeBlockText(positional.text) === key) {
      newId = positional.blockId
      // consume from the queue so a later text-match doesn't reuse it
      const q = byText.get(key)
      if (q) {
        const idx = q.indexOf(newId)
        if (idx !== -1) q.splice(idx, 1)
      }
    } else {
      newId = byText.get(key)?.shift()
    }
    if (newId && newId !== old.blockId) map[old.blockId] = newId
  }
  return map
}

function crosswalkPath(indexDir: string): string {
  return path.join(indexDir, 'crosswalk.json')
}

/**
 * Fold this reindex's old→new mapping into the index's crosswalk file,
 * re-pointing existing entries whose target just got renamed, so the file
 * stays a flat one-hop map no matter how many reindexes have happened.
 * Call BEFORE overwriting blocks.json. A missing/absent oldBlocks (first
 * index of a document) is a no-op.
 */
export function updateCrosswalk(indexDir: string, oldBlocks: IdBlock[] | null, newBlocks: IdBlock[]): void {
  if (!oldBlocks || oldBlocks.length === 0) return
  try {
    const fresh = buildCrosswalk(oldBlocks, newBlocks)
    let existing: Record<string, string> = {}
    try {
      const parsed = JSON.parse(fs.readFileSync(crosswalkPath(indexDir), 'utf-8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed
    } catch {}
    for (const [from, to] of Object.entries(existing)) {
      if (fresh[to]) existing[from] = fresh[to]
    }
    Object.assign(existing, fresh)
    if (Object.keys(existing).length === 0) return
    fs.mkdirSync(indexDir, { recursive: true })
    fs.writeFileSync(crosswalkPath(indexDir), JSON.stringify(existing, null, 2), 'utf-8')
  } catch (err) {
    // A failed crosswalk means older citations degrade to quote-fallback —
    // benign — and must never abort the reindex itself.
    console.warn('[block-id] crosswalk update failed:', err)
  }
}

/** Read the previous blocks.json before a reindex overwrites it. */
export function readOldBlocks(indexDir: string): IdBlock[] | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(indexDir, 'blocks.json'), 'utf-8'))
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Resolve a stale block ID through the crosswalk; null when unmapped. */
export function crosswalkLookup(indexDir: string, blockId: string): string | null {
  try {
    const map = JSON.parse(fs.readFileSync(crosswalkPath(indexDir), 'utf-8'))
    const to = map?.[blockId]
    return typeof to === 'string' ? to : null
  } catch {
    return null
  }
}
