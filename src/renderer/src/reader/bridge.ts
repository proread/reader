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
  | { type: 'next-chapter' }
  | { type: 'prev-chapter' }
  | { type: 'search'; query: string; requestId: number }
  | { type: 'search-clear' }
  | { type: 'dismiss' }
  | { type: 'paint'; annotations: PaintItem[] }
  | { type: 'clear-selection' }
  /** Keyboard reading: move the block cursor, drop it, or hide its tint (for a snip). */
  | { type: 'cursor'; op: 'move'; delta: number; extend: boolean }
  | { type: 'cursor'; op: 'clear' | 'hide' | 'show' }
  /** Read-aloud: ask for a passage to speak (answered by `speech-passage`), or stop. */
  | { type: 'speech'; op: 'start' | 'next' | 'prev' | 'current'; requestId: number }
  | { type: 'speech'; op: 'stop' }
  /** The word being spoken, as offsets into the current passage's text. */
  | { type: 'speech-word'; start: number; end: number }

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

/** A highlight to draw: where it is (by Locator) and in which colour. */
export interface PaintItem {
  id: string
  color: string
  locator: Locator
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
  | { type: 'ready'; title: string; author: string; language: string; fixedLayout: boolean; rtl: boolean; toc: TocItem[]; sectionCount: number }
  | { type: 'relocate'; info: RelocateInfo }
  | { type: 'error'; message: string }
  | { type: 'key'; key: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }
  | { type: 'open-external'; url: string }
  | { type: 'located'; requestId: number; found: boolean }
  | { type: 'search-results'; requestId: number; items: SearchHit[]; done: boolean }
  /** The reader selected text. `rect` is in reader-page coordinates. */
  | { type: 'selection'; locator: Locator; rect: Rect }
  | { type: 'selection-cleared' }
  /** A press inside the book: the app closes its own popovers, as for any outside click. */
  | { type: 'pointer-down' }
  | { type: 'annotation-click'; id: string; rect: Rect }
  /**
   * The keyboard cursor's window: how many blocks, their text, a Locator for
   * the whole window and where it is on screen (absent when scrolled away).
   */
  | { type: 'cursor'; active: boolean; count: number; blocks: string[]; locator?: Locator; rect?: Rect }
  /** A passage for read-aloud; `end` when there is nothing further to read. */
  | { type: 'speech-passage'; requestId: number; end: boolean; text: string; nextText: string; index: number; total: number }
  /** Which highlights found their passage in the book, and which did not. */
  | { type: 'placement'; placed: string[]; unplaced: string[] }

// --- cleaning --------------------------------------------------------------

// C0/C1 control characters and the Unicode line/paragraph separators.
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g')

const MAX_TEXT = 4000
const MAX_LABEL = 500
const MAX_TOC_ITEMS = 5000
const MAX_TOC_DEPTH = 12
export const MAX_SEARCH_HITS = 500
export const MAX_ANNOTATIONS = 5000
/** Keyboard cursor window: at most this many blocks / characters reach the app. */
export const MAX_CURSOR_BLOCKS = 40
export const MAX_CURSOR_TEXT = 12000
/** One read-aloud passage (a paragraph). */
export const MAX_PASSAGE = 20000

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
const CHORD_KEYS = new Set(['k', 'j', 'l', 'b', 'p', 'f', 'w', 't', '=', '+', '-', '0', ',', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'Tab', '[', ']'])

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
        rtl: bool(d.rtl),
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
    case 'selection': {
      const locator = cleanLocator(d.locator)
      const rect = cleanRect(d.rect)
      // A selection with no letters or digits can't anchor anything.
      if (!locator || !rect || !/[\p{L}\p{N}]/u.test(locator.quote.exact)) return null
      return { type: 'selection', locator, rect }
    }
    case 'selection-cleared':
      return { type: 'selection-cleared' }
    case 'pointer-down':
      return { type: 'pointer-down' }
    case 'annotation-click': {
      const rect = cleanRect(d.rect)
      const id = cleanId(d.id)
      return rect && id ? { type: 'annotation-click', id, rect } : null
    }
    case 'placement':
      return { type: 'placement', placed: cleanIds(d.placed), unplaced: cleanIds(d.unplaced) }
    case 'cursor': {
      if (!bool(d.active)) return { type: 'cursor', active: false, count: 0, blocks: [] }
      // Bounded in blocks and in total size: this text goes to the terminal.
      const blocks: string[] = []
      let size = 0
      for (const raw of Array.isArray(d.blocks) ? d.blocks.slice(0, MAX_CURSOR_BLOCKS) : []) {
        const text = cleanText(raw)
        if (!text.trim()) continue
        if (size + text.length > MAX_CURSOR_TEXT) break
        size += text.length
        blocks.push(text)
      }
      if (!blocks.length) return null
      const out: Extract<ReaderMessage, { type: 'cursor' }> = { type: 'cursor', active: true, count: blocks.length, blocks }
      const locator = cleanLocator(d.locator)
      if (locator) out.locator = locator
      const rect = cleanRect(d.rect)
      if (rect) out.rect = rect
      return out
    }
    case 'speech-passage': {
      const requestId = finite(d.requestId, 0, Number.MAX_SAFE_INTEGER, 0)
      if (!requestId) return null
      // Control characters are replaced one for one, so word offsets still line up.
      const text = cleanText(d.text, MAX_PASSAGE)
      const end = bool(d.end) || !text.trim()
      return {
        type: 'speech-passage', requestId, end,
        text: end ? '' : text,
        nextText: end ? '' : cleanText(d.nextText, MAX_PASSAGE),
        index: finite(d.index, 0, 1e6, 0),
        total: finite(d.total, 0, 1e6, 0),
      }
    }
    default:
      return null
  }
}

function cleanRect(v: unknown): Rect | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const n = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? Math.min(1e5, Math.max(-1e5, x)) : null)
  const x = n(r.x), y = n(r.y), width = n(r.width), height = n(r.height)
  return x === null || y === null || width === null || height === null ? null : { x, y, width, height }
}

const ID = /^[A-Za-z0-9_-]{1,40}$/
const cleanId = (v: unknown): string => (typeof v === 'string' && ID.test(v) ? v : '')
const cleanIds = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, MAX_ANNOTATIONS).map(cleanId).filter(Boolean) : [])

/** Validate the highlights the app asks the reader to draw. */
export function cleanPaintItems(v: unknown): PaintItem[] {
  const out: PaintItem[] = []
  for (const raw of Array.isArray(v) ? v.slice(0, MAX_ANNOTATIONS) : []) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const id = cleanId(r.id)
    const locator = cleanLocator(r.locator)
    if (!id || !locator) continue
    out.push({ id, color: cssColor(r.color, 'rgba(255, 213, 0, 0.38)'), locator })
  }
  return out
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
