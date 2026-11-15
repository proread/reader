/**
 * Locator: the one way anything points into a document.
 *
 * Highlights, citations, reading position, history entries and search hits
 * all resolve through this shape. The quote is the authority: a position is
 * wherever `quote.exact` is found (disambiguated by prefix/suffix, searched
 * in `href` first). Everything else is a hint that makes finding it cheaper —
 * a stored CFI is a cached position accepted only while the text there still
 * matches, and an indexer block id is only a way to fetch the quote text.
 * That is what lets anchors survive re-indexing and a change of renderer.
 */

import type { SidecarLocator } from '../../resources/sidecar-core.mjs'

export interface LocatorQuote {
  /** The passage itself. */
  exact: string
  /** Text just before / after it, to tell repeated phrases apart. */
  prefix?: string
  suffix?: string
}

export interface Locator {
  /** Content hash of the document (the HASH in `[cite:HASH:BLOCK]`). */
  docHash: string
  quote: LocatorQuote
  /** In-book resource the passage lives in (EPUB spine item href). */
  href?: string
  /** Cached EPUB CFI; trusted only while its text still matches `quote.exact`. */
  cfi?: string
  /** Indexer block id the quote came from; a hint, never an address. */
  blockHint?: string
  /** 0..1 progress through the book, for display and coarse fallback. */
  progression?: number
}

/** How much surrounding text to keep as prefix / suffix. */
export const CONTEXT_CHARS = 32

const KEY_ORDER = ['docHash', 'quote', 'href', 'cfi', 'blockHint', 'progression'] as const

/**
 * Serialize with a fixed key order and no empty fields, so the same locator
 * always produces the same string (stable diffs, usable as a map key).
 */
export function serializeLocator(l: Locator): string {
  const out: Record<string, unknown> = {}
  for (const k of KEY_ORDER) {
    const v = l[k]
    if (v === undefined || v === null || v === '') continue
    if (k === 'quote') {
      const q: Record<string, string> = { exact: l.quote.exact }
      if (l.quote.prefix) q.prefix = l.quote.prefix
      if (l.quote.suffix) q.suffix = l.quote.suffix
      out.quote = q
    } else out[k] = v
  }
  return JSON.stringify(out)
}

/** Parse a serialized locator; null when it isn't one (never throws). */
export function parseLocator(text: string | null | undefined): Locator | null {
  if (!text) return null
  let v: unknown
  try { v = JSON.parse(text) } catch { return null }
  return coerceLocator(v)
}

/** Validate an untrusted value as a Locator, dropping anything unexpected. */
export function coerceLocator(v: unknown): Locator | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const q = o.quote as Record<string, unknown> | undefined
  if (typeof o.docHash !== 'string' || !q || typeof q.exact !== 'string') return null
  const out: Locator = { docHash: o.docHash, quote: { exact: q.exact } }
  if (typeof q.prefix === 'string' && q.prefix) out.quote.prefix = q.prefix
  if (typeof q.suffix === 'string' && q.suffix) out.quote.suffix = q.suffix
  if (typeof o.href === 'string' && o.href) out.href = o.href
  if (typeof o.cfi === 'string' && o.cfi) out.cfi = o.cfi
  if (typeof o.blockHint === 'string' && o.blockHint) out.blockHint = o.blockHint
  if (typeof o.progression === 'number' && Number.isFinite(o.progression)) out.progression = Math.min(1, Math.max(0, o.progression))
  return out
}

/** The part of a locator a sidecar stores beside the quote (which is the blockquote itself). */
export function toSidecarLocator(l: Locator): SidecarLocator | undefined {
  const out: SidecarLocator = {}
  if (l.href) out.href = l.href
  if (l.cfi) out.cfi = l.cfi
  if (l.quote.prefix) out.prefix = l.quote.prefix
  if (l.quote.suffix) out.suffix = l.quote.suffix
  return Object.keys(out).length ? out : undefined
}

/** Rebuild a locator from a sidecar annotation (its quote + stored context). */
export function fromAnnotation(
  docHash: string,
  a: { quote: string; cite?: { blockId: string } | null; locator?: SidecarLocator }
): Locator {
  const l: Locator = { docHash, quote: { exact: a.quote } }
  if (a.locator?.prefix) l.quote.prefix = a.locator.prefix
  if (a.locator?.suffix) l.quote.suffix = a.locator.suffix
  if (a.locator?.href) l.href = a.locator.href
  if (a.locator?.cfi) l.cfi = a.locator.cfi
  if (a.cite?.blockId) l.blockHint = a.cite.blockId
  return l
}

/** A locator for an indexer block: its text is the quote, its id the hint. */
export function fromBlock(docHash: string, block: { blockId?: string; text: string }, href?: string): Locator {
  const l: Locator = { docHash, quote: { exact: block.text } }
  if (block.blockId) l.blockHint = block.blockId
  if (href) l.href = href
  return l
}

// --- text normalization ----------------------------------------------------

/**
 * Typographic normalization shared by every quote comparison: Unicode
 * compatibility forms, curly quotes, the dash family, ellipsis, soft hyphens,
 * and all whitespace removed. Two renderings of the same sentence compare
 * equal; different sentences do not.
 */
export function normalizeForMatch(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'") // curly single quotes / prime
    .replace(/[“”„‟″]/g, '"') // curly double quotes
    .replace(/[‐-―−]/g, '-') // hyphen/en/em dashes, minus
    .replace(/…/g, '...') // ellipsis
    .replace(/­/g, '') // soft hyphen
    .replace(/\s+/g, '')
}

const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/u

/**
 * Letters and digits only, with a map back to the source string.
 *
 * Index text and rendered book text disagree about everything except the
 * words: whitespace between blocks, bullets, quote marks, footnote markers.
 * Matching on letters and digits alone is what makes a quote taken from one
 * findable in the other. `map[i]` is the offset in `s` of key character i,
 * so a match in the key converts back to a range in the original text.
 */
export function matchKey(s: string): { key: string; map: number[] } {
  let key = ''
  const map: number[] = []
  let offset = 0
  for (const ch of s) {
    // NFKC can expand one character into several (ligatures); every
    // resulting key character maps back to the same source offset.
    for (const c of ch.normalize('NFKC')) {
      if (!NOT_LETTER_OR_DIGIT.test(c)) {
        key += c
        map.push(offset)
      }
    }
    offset += ch.length
  }
  return { key, map }
}

/** matchKey without the map, for cheap equality / inclusion checks. */
export function matchKeyOnly(s: string): string {
  return matchKey(s).key
}

/**
 * Find `quote` in `text`, comparing letters and digits only. Returns source
 * offsets [start, end) in `text`, or null. With several occurrences, the one
 * whose surroundings agree best with `prefix` / `suffix` wins; ties go to the
 * earliest.
 */
export function findQuote(text: string, quote: LocatorQuote, from?: { key: string; map: number[] }): { start: number; end: number } | null {
  const hay = from ?? matchKey(text)
  const needle = matchKeyOnly(quote.exact)
  if (!needle) return null
  const prefix = quote.prefix ? matchKeyOnly(quote.prefix) : ''
  const suffix = quote.suffix ? matchKeyOnly(quote.suffix) : ''

  let best: { at: number; score: number } | null = null
  for (let at = hay.key.indexOf(needle); at !== -1; at = hay.key.indexOf(needle, at + 1)) {
    let score = 0
    if (prefix) score += commonSuffixLength(hay.key.slice(Math.max(0, at - prefix.length), at), prefix)
    if (suffix) score += commonPrefixLength(hay.key.slice(at + needle.length, at + needle.length + suffix.length), suffix)
    if (!best || score > best.score) best = { at, score }
    if (!prefix && !suffix) break // nothing to disambiguate with: earliest wins
  }
  if (!best) return null
  const start = hay.map[best.at]
  const lastChar = hay.map[best.at + needle.length - 1]
  // End just past the last matched character (it may be a surrogate pair).
  const cp = text.codePointAt(lastChar)
  const end = lastChar + (cp !== undefined && cp > 0xffff ? 2 : 1)
  return { start, end }
}

function commonPrefixLength(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

function commonSuffixLength(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++
  return i
}

/** Take prefix / suffix context around [start, end) in `text`. */
export function contextAround(text: string, start: number, end: number): { prefix: string; suffix: string } {
  return {
    prefix: text.slice(Math.max(0, start - CONTEXT_CHARS), start),
    suffix: text.slice(end, end + CONTEXT_CHARS),
  }
}
