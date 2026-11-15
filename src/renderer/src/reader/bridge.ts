/**
 * The message protocol between the app window and the EPUB reader frame.
 *
 * The reader frame (proread-reader://app/reader.html) renders the book; the
 * app window owns everything else. They are different origins and share
 * nothing but these messages.
 *
 * Trust runs one way. The app is trusted by the reader. The reader is NOT
 * trusted by the app: it hosts book content, and a script that ever got to
 * run there could post anything. So every reader → app message is validated
 * against a strict per-type shape here, strings are cleaned of control
 * characters and bounded, keys are forwarded only from an allowlist, and
 * anything malformed is dropped. Nothing a book says is ever acted on as-is.
 */

import { coerceLocator, type Locator } from '../../../shared/locator'

export const READER_ORIGIN = 'proread-reader://app'
export const READER_URL = `${READER_ORIGIN}/reader.html`
export const CHANNEL = 'proread-reader'

export type Flow = 'scrolled' | 'paginated'

export interface ReaderTheme {
  dark: boolean
  background: string
  foreground: string
  link: string
  selection: string
}

export interface ReaderPrefs {
  theme: ReaderTheme
  /** Text size multiplier; 1 is the book's own size. */
  fontScale: number
  flow: Flow
}

export interface TocItem {
  label: string
  href: string
  children?: TocItem[]
}

export interface Rect { x: number; y: number; width: number; height: number }

// --- app → reader ----------------------------------------------------------

export type AppMessage =
  | { type: 'open'; bytes: ArrayBuffer; docHash: string; prefs: ReaderPrefs; locator?: Locator | null }
  | { type: 'prefs'; prefs: ReaderPrefs }
  /** `silent`: a restore (history, reopen), not a jump the reader made — it must not push history. */
  | { type: 'goTo'; locator?: Locator; href?: string; fraction?: number; flash?: boolean; silent?: boolean; requestId?: number }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'search'; query: string; requestId: number }
  | { type: 'search-clear' }
  | { type: 'dismiss' }

// --- reader → app ----------------------------------------------------------

export interface RelocateInfo {
  locator: Locator
  /** 0..1 through the whole book. */
  fraction: number
  /** Label and href of the contents entry the reader is in. */
  tocLabel: string
  tocHref: string
  sectionIndex: number
  sectionCount: number
  /** True when a jump (link, contents, citation) caused it, not scrolling. */
  jump: boolean
}

export interface SearchHit {
  /** Contents entry the match is under. */
  label: string
  pre: string
  match: string
  post: string
  locator: Locator
}

export type ReaderMessage =
  | { type: 'hello' }
  | { type: 'ready'; title: string; author: string; language: string; fixedLayout: boolean; toc: TocItem[]; sectionCount: number }
  | { type: 'relocate'; info: RelocateInfo }
  | { type: 'error'; message: string }
  | { type: 'key'; key: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }
  | { type: 'open-external'; url: string }
  | { type: 'located'; requestId: number; found: boolean }
  | { type: 'search-results'; requestId: number; items: SearchHit[]; done: boolean }

// --- cleaning --------------------------------------------------------------

// C0/C1 control characters and the Unicode line/paragraph separators.
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g')

const MAX_TEXT = 4000
const MAX_LABEL = 500
const MAX_TOC_ITEMS = 5000
const MAX_TOC_DEPTH = 12
export const MAX_SEARCH_HITS = 500

/**
 * Make book-derived text safe to show or hand on: drop control characters
 * (including newlines, so text typed into a terminal can never submit a
 * command) and bound the length.
 */
export function cleanText(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== 'string') return ''
  return value.replace(CONTROL_CHARS, ' ').slice(0, max)
}

const bool = (v: unknown): boolean => v === true
const finite = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback

export function cleanLocator(v: unknown): Locator | null {
  const l = coerceLocator(v)
  if (!l) return null
  l.docHash = cleanText(l.docHash, 64)
  l.quote.exact = cleanText(l.quote.exact)
  if (l.quote.prefix) l.quote.prefix = cleanText(l.quote.prefix, 200)
  if (l.quote.suffix) l.quote.suffix = cleanText(l.quote.suffix, 200)
  if (l.href) l.href = cleanText(l.href, 1000)
  if (l.cfi) l.cfi = cleanText(l.cfi, 1000)
  if (l.blockHint) l.blockHint = cleanText(l.blockHint, 100)
  return l
}

function cleanToc(v: unknown, depth: number, budget: { left: number }): TocItem[] {
  if (!Array.isArray(v) || depth > MAX_TOC_DEPTH) return []
  const out: TocItem[] = []
  for (const raw of v) {
    if (budget.left-- <= 0) break
    if (!raw || typeof raw !== 'object') continue
    const item: TocItem = { label: cleanText((raw as TocItem).label, MAX_LABEL), href: cleanText((raw as TocItem).href, 1000) }
    const children = cleanToc((raw as TocItem).children, depth + 1, budget)
    if (children.length) item.children = children
    out.push(item)
  }
  return out
}

/**
 * Keys the reader may forward to the app, so shortcuts keep working while
 * focus is inside the book. Anything else typed in the book stays there.
 */
const PLAIN_KEYS = new Set(['j', 'k', 'J', 'K', 'a', 'e', 'h', 'n', 's', 'c', 'Escape'])
const CHORD_KEYS = new Set(['k', 'j', 'l', 'b', 'p', 'f', 'w', 't', '=', '+', '-', '0', ',', '1', '2', 'Tab', '[', ']'])

export function isForwardableKey(key: string, meta: boolean, ctrl: boolean): boolean {
  return meta || ctrl ? CHORD_KEYS.has(key) || CHORD_KEYS.has(key.toLowerCase()) : PLAIN_KEYS.has(key)
}

/** Schemes an external link from a book may open. Everything else is dropped. */
export function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.toString() : null
  } catch {
    return null
  }
}

/**
 * Validate one reader → app message. Returns a cleaned message, or null to
 * drop it. Never throws; never passes an unknown field through.
 */
export function validateReaderMessage(data: unknown): ReaderMessage | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (d.channel !== CHANNEL || typeof d.type !== 'string') return null
  switch (d.type) {
    case 'hello':
      return { type: 'hello' }
    case 'ready':
      return {
        type: 'ready',
        title: cleanText(d.title, MAX_LABEL),
        author: cleanText(d.author, MAX_LABEL),
        language: cleanText(d.language, 35),
        fixedLayout: bool(d.fixedLayout),
        toc: cleanToc(d.toc, 0, { left: MAX_TOC_ITEMS }),
        sectionCount: finite(d.sectionCount, 0, 100000, 0),
      }
    case 'relocate': {
      const i = d.info as Record<string, unknown> | undefined
      const locator = i && cleanLocator(i.locator)
      if (!i || !locator) return null
      return {
        type: 'relocate',
        info: {
          locator,
          fraction: finite(i.fraction, 0, 1, 0),
          tocLabel: cleanText(i.tocLabel, MAX_LABEL),
          tocHref: cleanText(i.tocHref, 1000),
          sectionIndex: finite(i.sectionIndex, 0, 100000, 0),
          sectionCount: finite(i.sectionCount, 0, 100000, 0),
          jump: bool(i.jump),
        },
      }
    }
    case 'error':
      return { type: 'error', message: cleanText(d.message, MAX_LABEL) }
    case 'key': {
      const key = typeof d.key === 'string' && d.key.length <= 12 ? d.key : ''
      const meta = bool(d.meta)
      const ctrl = bool(d.ctrl)
      if (!key || !isForwardableKey(key, meta, ctrl)) return null
      return { type: 'key', key, meta, ctrl, shift: bool(d.shift), alt: bool(d.alt) }
    }
    case 'open-external': {
      const url = safeExternalUrl(d.url)
      return url ? { type: 'open-external', url } : null
    }
    case 'located':
      return { type: 'located', requestId: finite(d.requestId, 0, Number.MAX_SAFE_INTEGER, 0), found: bool(d.found) }
    case 'search-results': {
      const items: SearchHit[] = []
      for (const raw of Array.isArray(d.items) ? d.items.slice(0, MAX_SEARCH_HITS) : []) {
        if (!raw || typeof raw !== 'object') continue
        const r = raw as Record<string, unknown>
        const locator = cleanLocator(r.locator)
        if (!locator) continue
        items.push({ label: cleanText(r.label, MAX_LABEL), pre: cleanText(r.pre, 200), match: cleanText(r.match, 300), post: cleanText(r.post, 200), locator })
      }
      return { type: 'search-results', requestId: finite(d.requestId, 0, Number.MAX_SAFE_INTEGER, 0), items, done: bool(d.done) }
    }
    default:
      return null
  }
}

/** At most `max` messages per `windowMs`; returns false once over budget. */
export function rateLimiter(max = 240, windowMs = 1000): () => boolean {
  let windowStart = 0
  let count = 0
  return () => {
    const now = Date.now()
    if (now - windowStart > windowMs) { windowStart = now; count = 0 }
    return ++count <= max
  }
}

// --- theme values (app → reader, but still inserted into CSS text) ---------

const CSS_COLOR = /^[#a-zA-Z0-9(),.%\s/+-]{1,80}$/

/** A value safe to place in a stylesheet as a colour, else the fallback. */
export function cssColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && CSS_COLOR.test(value) ? value : fallback
}

export function cleanPrefs(v: unknown): ReaderPrefs {
  const p = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const t = (p.theme && typeof p.theme === 'object' ? p.theme : {}) as Record<string, unknown>
  const dark = bool(t.dark)
  return {
    theme: {
      dark,
      background: cssColor(t.background, dark ? '#1b1b1b' : '#ffffff'),
      foreground: cssColor(t.foreground, dark ? '#e6e6e6' : '#1b1b1b'),
      link: cssColor(t.link, dark ? '#8ab4f8' : '#1a56c4'),
      selection: cssColor(t.selection, 'rgba(120,160,255,0.35)'),
    },
    fontScale: finite(p.fontScale, 0.5, 3, 1),
    flow: p.flow === 'paginated' ? 'paginated' : 'scrolled',
  }
}
